import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { replyToComment } from "../../server/src/review-comments";
import {
  codeEditor,
  createMarkdownProject,
  installCloseWindowRecorder,
  openMarkdownFile,
  readProjectFile,
  removeMarkdownProject,
  rewriteInCodeEditor,
  richTextEditor,
  selectRichText,
  writeProjectFile,
} from "./helpers";

interface WatchPayload {
  timedOut?: boolean;
  events: Array<{
    type: string;
    comments?: Array<{ text: string; kind: string }>;
  }>;
}

test.describe("tab window, change highlighting and live comments", () => {
  let projectDir: string;
  let pendingWatch: Promise<unknown> | null = null;

  test.beforeEach(() => {
    projectDir = createMarkdownProject("tabs-and-changes");
    pendingWatch = null;
  });

  test.afterEach(async () => {
    await pendingWatch?.catch(() => undefined);
    removeMarkdownProject(projectDir);
  });

  test("reviews two documents as tabs and finishes the first with I'm done @smoke", async ({
    page,
    request,
  }) => {
    const firstPath = writeProjectFile(
      projectDir,
      "first-doc.md",
      ["# First Doc", "", "Review the first document.", ""].join("\n"),
    );
    const secondPath = writeProjectFile(
      projectDir,
      "second-doc.md",
      ["# Second Doc", "", "Review the second document.", ""].join("\n"),
    );

    const opened = await request.post("/api/tabs/open", {
      data: {
        tabs: [{ path: firstPath }, { path: secondPath }],
        now: true,
        // Its own window, whatever other tests have open on this server.
        windowId: crypto.randomUUID(),
      },
    });
    expect(opened.ok()).toBe(true);
    const { url } = (await opened.json()) as { url?: string };
    expect(url).toContain("/tabs");

    // Keeps «I'm done» visible for the first document, like the agent's
    // blocking `roughdraft open` does.
    pendingWatch = request.post("/api/review-events/watch", {
      data: {
        projectPath: projectDir,
        path: "first-doc.md",
        timeoutSeconds: 20,
      },
    });

    await installCloseWindowRecorder(page);
    await page.goto(url as string);

    const firstTab = page.getByTestId(`tab-window-tab-${firstPath}`);
    const secondTab = page.getByTestId(`tab-window-tab-${secondPath}`);
    await expect(firstTab).toContainText("First Doc");
    await expect(secondTab).toContainText("Second Doc");
    await expect(firstTab).toHaveAttribute("data-active", "true");

    // Only the active tab has a page; the other one is built on first click.
    await expect(
      page.getByTestId(`tab-window-frame-${firstPath}`),
    ).toBeVisible();
    await expect(
      page.getByTestId(`tab-window-frame-${secondPath}`),
    ).toHaveCount(0);

    const firstFrame = page
      .getByTestId(`tab-window-frame-${firstPath}`)
      .contentFrame();
    const handoff = firstFrame.getByTestId("review-handoff-button");
    await expect(handoff).toBeVisible();
    await handoff.click();

    await expect(
      page.getByTestId(`tab-window-done-${firstPath}`),
    ).toBeVisible();
    await expect(firstTab).toHaveCount(0);
    await expect(secondTab).toHaveAttribute("data-active", "true");
    await expect(
      page.getByTestId(`tab-window-frame-${secondPath}`),
    ).toBeVisible();
    await expect(page.getByTestId("tab-window-progress")).toHaveCount(0);

    const payload = (await (
      (await pendingWatch) as { json: () => Promise<WatchPayload> }
    ).json()) as WatchPayload;
    expect(payload.events).toHaveLength(1);
    expect(payload.events[0]).toMatchObject({
      type: "review.completed",
      relativePath: "first-doc.md",
    });
  });

  test("lists every open document in a side panel that hides and stays hidden @smoke", async ({
    page,
    request,
  }) => {
    const paths = Array.from({ length: 10 }, (_, index) =>
      writeProjectFile(
        projectDir,
        `revisiones/doc-${index + 1}.md`,
        index === 3
          ? "# Blocking: pick a date\n"
          : `# Document number ${index + 1}\n`,
      ),
    );
    const opened = await request.post("/api/tabs/open", {
      data: {
        tabs: paths.map((tabPath) => ({ path: tabPath })),
        now: true,
        windowId: crypto.randomUUID(),
      },
    });
    const { url } = (await opened.json()) as { url?: string };
    await page.goto(url as string);

    const panel = page.getByTestId("tab-window-panel");
    const item = (index: number) =>
      page.getByTestId(`tab-window-tab-${paths[index]}`);
    await expect(panel).toBeVisible();
    await expect(page.getByTestId("tab-window-strip")).toHaveCount(0);
    await expect(item(9)).toContainText("Document number 10");
    await expect(item(9)).toContainText(path.basename(projectDir));
    await expect(
      page.getByTestId(`tab-window-blocking-${paths[3]}`),
    ).toBeVisible();

    await item(6).click();
    await expect(item(6)).toHaveAttribute("data-active", "true");
    await expect(
      page.getByTestId(`tab-window-frame-${paths[6]}`),
    ).toBeVisible();

    await page.getByTestId("tab-window-panel-toggle").click();
    await expect(panel).toHaveCount(0);
    await expect(page.getByTestId("tab-window-strip")).toBeVisible();

    await page.reload();
    await expect(page.getByTestId("tab-window-strip")).toBeVisible();
    await expect(panel).toHaveCount(0);

    // The shortcut also works with the keyboard inside the document.
    await richTextEditor(
      page.getByTestId(`tab-window-frame-${paths[6]}`).contentFrame(),
    ).click();
    // The browser profile's platform decides the modifier, not this machine's.
    const apple = await page.evaluate(() => /mac/i.test(navigator.platform));
    await page.keyboard.press(apple ? "Meta+Shift+E" : "Control+Shift+E");
    await expect(panel).toBeVisible();
  });

  test("highlights what changed since the last review and leaves no trace in the file", async ({
    page,
    request,
  }) => {
    const relativePath = "changes.md";
    const filePath = writeProjectFile(
      projectDir,
      relativePath,
      [
        "# Changes",
        "",
        "The first paragraph never changes.",
        "",
        "The second paragraph has an old claim in it.",
        "",
        "The third paragraph never changes either.",
        "",
      ].join("\n"),
    );

    await openMarkdownFile(page, filePath);
    await expect(richTextEditor(page)).toContainText("second paragraph");
    await expect(page.getByTestId("change-highlight-controls")).toHaveCount(0);

    // A delivered review starts a new round: its snapshot is the baseline.
    const delivered = await request.post("/api/review-events", {
      data: { projectPath: projectDir, path: relativePath },
    });
    expect(delivered.status()).toBe(201);

    fs.writeFileSync(
      filePath,
      [
        "# Changes",
        "",
        "The first paragraph never changes.",
        "",
        "The second paragraph has a corrected claim in it.",
        "",
        "The third paragraph never changes either.",
        "",
        "A brand new fourth paragraph was added by the agent.",
        "",
      ].join("\n"),
    );

    // Outside changes show only after a reload, never by themselves.
    await expect(
      page.getByTestId("document-changed-outside-notice"),
    ).toBeVisible();
    await expect(richTextEditor(page)).not.toContainText("corrected claim");
    await page.reload();

    await expect(page.getByTestId("change-highlight-count")).toHaveText(
      "2 changes",
    );
    const blocks = richTextEditor(page).getByTestId("change-block");
    await expect(blocks).toHaveCount(2);
    await expect(blocks.nth(0)).toContainText("corrected claim");
    await expect(blocks.nth(0)).toHaveAttribute("data-change-kind", "changed");
    await expect(blocks.nth(1)).toContainText("brand new fourth paragraph");
    await expect(blocks.nth(1)).toHaveAttribute("data-change-kind", "added");

    const toggle = page.getByTestId("change-highlight-toggle");
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await expect(blocks).toHaveCount(0);
    await toggle.click();
    await expect(blocks).toHaveCount(2);

    // A further edit and save: the highlight is a view, never file content.
    await richTextEditor(page).getByText("never changes either.").click();
    await page.keyboard.press("End");
    await page.keyboard.type(" Edited by the reviewer.");
    await expect
      .poll(() => readProjectFile(projectDir, relativePath))
      .toContain("Edited by the reviewer.");
    const saved = readProjectFile(projectDir, relativePath);
    expect(saved).not.toMatch(/change-block|change-word|rd-change|data-change/);
    // The reviewer's own edit is the only review mark: one suggestion, and
    // no comment or highlight for the agent's changes.
    expect(saved.match(/\{\+\+/g)).toHaveLength(1);
    expect(saved).not.toMatch(/\{(?:==|--|~~|>>)/);
    expect(saved).toContain("A brand new fourth paragraph was added");
  });

  test("delivers a live comment to the watch and shows the agent reply at once @smoke", async ({
    page,
    request,
  }) => {
    const relativePath = "live-comment.md";
    const filePath = writeProjectFile(
      projectDir,
      relativePath,
      [
        "# Live Comment",
        "",
        "This paragraph has target text to review.",
        "",
      ].join("\n"),
    );
    const commentText = "Clarify this phrase.";

    pendingWatch = request.post("/api/review-events/watch", {
      data: {
        projectPath: projectDir,
        path: relativePath,
        timeoutSeconds: 20,
        batchWindowSeconds: 1,
        includeComments: true,
      },
    });

    await openMarkdownFile(page, filePath);
    await selectRichText(page, "target text");
    await page.getByTestId("selection-menu-action-comment").click();
    await page.getByTestId("comment-rail-c1-editor").fill(commentText);
    await page.getByTestId("comment-rail-c1-action-save").click();

    const payload = (await (
      (await pendingWatch) as { json: () => Promise<WatchPayload> }
    ).json()) as WatchPayload;
    pendingWatch = null;
    expect(payload.events).toHaveLength(1);
    expect(payload.events[0]?.type).toBe("comment.added");
    expect(payload.events[0]?.comments?.[0]).toMatchObject({
      kind: "comment",
      text: commentText,
    });

    // The agent answers with the same write `roughdraft reply` does.
    const reply = replyToComment(filePath, {
      parentId: "c1",
      message: "Reworded it in the next paragraph.",
    });
    expect(reply.parentId).toBe("c1");

    // The reply shows by itself, and a reply alone leaves nothing to reload.
    const rail = page.getByTestId("document-review-rail");
    await expect(rail).toContainText("Reworded it in the next paragraph.");
    await expect(rail).toContainText(commentText);
    await expect(
      page.getByTestId("document-changed-outside-notice"),
    ).toHaveCount(0);
  });

  test("shows a reply live while a text edit from outside waits for Cmd+R", async ({
    page,
  }) => {
    const relativePath = "reply-and-edit.md";
    const filePath = writeProjectFile(
      projectDir,
      relativePath,
      [
        "# Reply And Edit",
        "",
        "First paragraph with target text to review.",
        "",
        "Second paragraph the agent will fix.",
        "",
      ].join("\n"),
    );

    await openMarkdownFile(page, filePath);
    await selectRichText(page, "target text");
    await page.getByTestId("selection-menu-action-comment").click();
    await page.getByTestId("comment-rail-c1-editor").fill("Fix the second.");
    await page.getByTestId("comment-rail-c1-action-save").click();
    await expect
      .poll(() => readProjectFile(projectDir, relativePath))
      .toContain("Fix the second.");

    // The agent edits the text and then answers in the thread.
    fs.writeFileSync(
      filePath,
      readProjectFile(projectDir, relativePath).replace(
        "Second paragraph the agent will fix.",
        "Second paragraph, fixed by the agent.",
      ),
    );
    replyToComment(filePath, { parentId: "c1", message: "Fixed it." });

    const rail = page.getByTestId("document-review-rail");
    await expect(rail).toContainText("Fixed it.");
    await expect(
      page.getByTestId("document-changed-outside-notice"),
    ).toBeVisible();
    await expect(richTextEditor(page)).toContainText(
      "Second paragraph the agent will fix.",
    );

    await page.reload();
    await expect(richTextEditor(page)).toContainText(
      "Second paragraph, fixed by the agent.",
    );
    await expect(page.getByTestId("document-review-rail")).toContainText(
      "Fixed it.",
    );
  });

  const commentedDoc = [
    "# Thread",
    "",
    "Intro paragraph.{>>Is this right?<<}{#c1}",
    "",
    "Last paragraph.",
    "",
    "---",
    "comments:",
    "  c1:",
    "    by: user",
    '    at: "2026-11-30T10:00:00.000Z"',
    "",
  ].join("\n");

  test("does not bring back a reply the reviewer deleted in code view", async ({
    page,
  }) => {
    const filePath = writeProjectFile(projectDir, "drop.md", commentedDoc);
    await openMarkdownFile(page, filePath);
    const rail = page.getByTestId("document-review-rail");
    await expect(rail).toContainText("Is this right?");
    replyToComment(filePath, { parentId: "c1", message: "Yes, it is." });
    await expect(rail).toContainText("Yes, it is.");

    await page.getByLabel("Switch to code view").click();
    await expect(codeEditor(page)).toContainText("Yes, it is.");
    await rewriteInCodeEditor(page, commentedDoc);

    await expect
      .poll(() => readProjectFile(projectDir, "drop.md"))
      .toBe(commentedDoc);
    await expect(codeEditor(page)).not.toContainText("Yes, it is.");
  });

  test("shows a reply written during code view once rich text is back", async ({
    page,
  }) => {
    const filePath = writeProjectFile(projectDir, "later.md", commentedDoc);
    await openMarkdownFile(page, filePath);
    const rail = page.getByTestId("document-review-rail");
    await expect(rail).toContainText("Is this right?");
    await page.getByLabel("Switch to code view").click();
    await expect(codeEditor(page)).toContainText("Intro paragraph.");

    replyToComment(filePath, { parentId: "c1", message: "Yes, it is." });
    const notice = page.getByTestId("document-changed-outside-notice");
    await expect(notice).toBeVisible();

    await page.getByLabel("Switch to rich text view").click();
    await expect(rail).toContainText("Yes, it is.");
    await expect(notice).toHaveCount(0);
    // It stays once the editor has settled, and the file keeps it once.
    await richTextEditor(page).focus();
    await page.keyboard.press("End");
    await page.keyboard.type(" More.");
    await expect
      .poll(() => readProjectFile(projectDir, "later.md"))
      .toContain("More.");
    await expect(rail).toContainText("Yes, it is.");
    expect(
      readProjectFile(projectDir, "later.md").match(/Yes, it is\./g),
    ).toHaveLength(1);
  });

  test("keeps a shown reply through undo on an inline-attribute document", async ({
    page,
  }) => {
    const inline = [
      "# Inline",
      "",
      'Intro paragraph.{>>Is this right?<<}{id="c1" by="user" at="2026-11-30T10:00:00.000Z"}',
      "",
      "Last paragraph.",
      "",
    ].join("\n");
    const filePath = writeProjectFile(projectDir, "inline.md", inline);
    await openMarkdownFile(page, filePath);
    const rail = page.getByTestId("document-review-rail");
    await expect(rail).toContainText("Is this right?");
    await richTextEditor(page).getByText("Last paragraph.").click();
    await page.keyboard.press("End");
    await page.keyboard.type(" Typed.");
    await expect
      .poll(() => readProjectFile(projectDir, "inline.md"))
      .toContain("Typed.");

    replyToComment(filePath, { parentId: "c1", message: "Yes, it is." });
    await expect(rail).toContainText("Yes, it is.");

    // Undo takes back the typing, never the reply.
    await page.keyboard.press(
      process.platform === "darwin" ? "Meta+Z" : "Control+Z",
    );
    await expect(richTextEditor(page)).not.toContainText("Typed.");
    await expect
      .poll(() => readProjectFile(projectDir, "inline.md"))
      .not.toContain("Typed.");
    expect(readProjectFile(projectDir, "inline.md")).toContain("Yes, it is.");
    await expect(rail).toContainText("Yes, it is.");
  });

  test("keeps the editing mode across a reload @smoke", async ({ page }) => {
    const filePath = writeProjectFile(projectDir, "mode.md", "# Mode\n");
    const other = writeProjectFile(projectDir, "other-mode.md", "# Other\n");

    await openMarkdownFile(page, filePath);
    const trigger = page.getByTestId("document-mode-trigger");
    await expect(trigger).toContainText("Suggesting");
    await trigger.click();
    await page.getByTestId("document-mode-option-editing").click();
    await expect(trigger).toContainText("Editing");

    await page.reload();
    await expect(trigger).toContainText("Editing");

    // Each document keeps its own.
    await openMarkdownFile(page, other);
    await expect(trigger).toContainText("Suggesting");
  });

  test("an agent write while the user types leaves the text and the draft alone, and the save keeps both", async ({
    page,
  }) => {
    const relativePath = "typing.md";
    const filePath = writeProjectFile(
      projectDir,
      relativePath,
      [
        "# Typing",
        "",
        "First paragraph with target text to review.",
        "",
        "Second paragraph the agent will fix.",
        "",
        "Third paragraph with other words in it.",
        "",
      ].join("\n"),
    );

    await openMarkdownFile(page, filePath);
    await selectRichText(page, "target text");
    await page.getByTestId("selection-menu-action-comment").click();
    await page.getByTestId("comment-rail-c1-editor").fill("Is this right?");
    await page.getByTestId("comment-rail-c1-action-save").click();
    await expect
      .poll(() => readProjectFile(projectDir, relativePath))
      .toContain("Is this right?");

    // The user starts a second comment and is typing it...
    await selectRichText(page, "other words");
    await page.getByTestId("selection-menu-action-comment").click();
    const draft = page.getByTestId("comment-rail-c2-editor");
    await draft.click();
    await page.keyboard.type("My second");

    // ...when the agent replies (taking the same next id, c2) and rewrites
    // a paragraph, as `roughdraft reply` and an agent's edit do.
    const reply = replyToComment(filePath, {
      parentId: "c1",
      message: "Yes, it is right.",
    });
    expect(reply.id).toBe("c2");
    const rail = page.getByTestId("document-review-rail");
    fs.writeFileSync(
      filePath,
      readProjectFile(projectDir, relativePath).replace(
        "Second paragraph the agent will fix.",
        "Second paragraph, fixed by the agent.",
      ),
    );

    await expect(
      page.getByTestId("document-changed-outside-notice"),
    ).toBeVisible();
    await expect(rail).toContainText("Yes, it is right.");
    await page.keyboard.type(" thought.");
    await expect(draft).toHaveValue("My second thought.");
    await expect(richTextEditor(page)).toContainText(
      "Second paragraph the agent will fix.",
    );
    await page.getByTestId("comment-rail-c2-action-save").click();

    // The save keeps the agent's reply and edit and the user's comment.
    await expect
      .poll(() => readProjectFile(projectDir, relativePath))
      .toContain("My second thought.");
    const saved = readProjectFile(projectDir, relativePath);
    expect(saved.match(/Yes, it is right\./g)).toHaveLength(1);
    expect(saved).toContain("Second paragraph, fixed by the agent.");
    await expect(rail).toContainText("Yes, it is right.");
    await expect(richTextEditor(page)).not.toContainText("fixed by the agent");

    // Cmd+R shows everything together.
    await page.reload();
    await expect(richTextEditor(page)).toContainText(
      "Second paragraph, fixed by the agent.",
    );
    await expect(page.getByTestId("document-review-rail")).toContainText(
      "Yes, it is right.",
    );
    await expect(page.getByTestId("document-review-rail")).toContainText(
      "My second thought.",
    );
    await expect(page.getByTestId("document-review-rail")).toContainText(
      "Is this right?",
    );
  });
});

import fs from "node:fs";
import path from "node:path";
import {
  type APIRequestContext,
  expect,
  type Page,
  test,
} from "@playwright/test";
import {
  codeEditor,
  createMarkdownProject,
  openMarkdownFile,
  readProjectFile,
  removeMarkdownProject,
  richTextEditor,
  writeProjectFile,
} from "./helpers";

const doc = (...paragraphs: string[]) =>
  `# Review\n\n${paragraphs.join("\n\n")}\n`;

/** Playwright's browser says it is automated; a reader's does not. */
async function asReader(page: Page) {
  await page.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, "webdriver", {
      get: () => false,
    });
  });
}

test.describe("what was new on one reload is plain on the next", () => {
  const name = "review.md";
  let projectDir: string;
  let filePath: string;

  test.beforeEach(() => {
    projectDir = createMarkdownProject("seen-baseline");
    filePath = writeProjectFile(projectDir, name, doc("First.", "Second."));
  });

  test.afterEach(() => {
    removeMarkdownProject(projectDir);
  });

  const seenText = async (request: APIRequestContext) => {
    const response = await request.get("/api/document-seen", {
      params: { projectPath: projectDir, path: name },
    });
    return ((await response.json()) as { content: string }).content;
  };
  const expectSeen = (request: APIRequestContext, text: string) =>
    expect.poll(() => seenText(request)).toContain(text);
  const blocks = (page: Page) =>
    richTextEditor(page).getByTestId("change-block");
  const expectPlain = async (page: Page, text: string) => {
    await expect(richTextEditor(page)).toContainText(text);
    // Colors come a moment after the text: give them time to be wrong.
    await page.waitForTimeout(1_500);
    await expect(blocks(page)).toHaveCount(0);
    await expect(page.getByTestId("change-highlight-controls")).toHaveCount(0);
  };

  test("colors only what changed since the load before @smoke", async ({
    page,
    request,
  }) => {
    await asReader(page);
    await openMarkdownFile(page, filePath);
    await expectPlain(page, "Second.");

    fs.writeFileSync(filePath, doc("First.", "Second.", "Third, new."));
    await page.reload();
    await expect(blocks(page)).toHaveText(["Third, new."]);
    await expectSeen(request, "Third, new.");

    // An edit that arrives now is the only new thing on the next load.
    fs.writeFileSync(
      filePath,
      doc("First.", "Second.", "Third, new.", "Fourth, newer."),
    );
    await expect(
      page.getByTestId("document-changed-outside-notice"),
    ).toBeVisible();
    await page.reload();
    await expect(blocks(page)).toHaveText(["Fourth, newer."]);
    await expectSeen(request, "Fourth, newer.");

    await page.reload();
    await expectPlain(page, "Fourth, newer.");
  });

  test("a load nobody saw leaves the colors for the first one that is seen @smoke", async ({
    page,
    browser,
    request,
  }) => {
    await asReader(page);
    await openMarkdownFile(page, filePath);
    await expectPlain(page, "Second.");
    fs.writeFileSync(filePath, doc("First.", "Second.", "Third, new."));

    // An agent's browser reads it.
    const agent = await browser.newPage();
    await openMarkdownFile(agent, filePath);
    await expect(blocks(agent)).toHaveText(["Third, new."]);
    await richTextEditor(agent).getByText("First.").click();
    await agent.keyboard.press("End");
    await agent.keyboard.type(" By an agent.");
    await expect
      .poll(() => readProjectFile(projectDir, name))
      .toContain("By an agent.");
    await agent.waitForTimeout(2_000);
    await agent.close();

    expect(await seenText(request)).not.toContain("By an agent.");

    // A hidden page of the reader's loads it, then one that says it is
    // visible while the window is not in front, as Orca's background tabs do.
    const context = await browser.newContext();
    const hidden = await context.newPage();
    await asReader(hidden);
    await hidden.addInitScript(() => {
      Object.defineProperty(Document.prototype, "visibilityState", {
        get: () => "hidden",
      });
    });
    const behind = await context.newPage();
    await asReader(behind);
    await behind.addInitScript(() => {
      Document.prototype.hasFocus = () => false;
    });
    for (const unseen of [hidden, behind]) {
      await openMarkdownFile(unseen, filePath);
      await expect(blocks(unseen)).toHaveText([/By an agent/, "Third, new."]);
      await unseen.waitForTimeout(2_000);
    }
    await context.close();
    expect(await seenText(request)).not.toContain("Third, new.");

    await page.reload();
    await expect(blocks(page)).toHaveText([/By an agent/, "Third, new."]);
    await expectSeen(request, "Third, new.");
    await page.reload();
    await expectPlain(page, "Third, new.");
  });

  test("an automatic reload keeps the colors on screen", async ({
    page,
    request,
  }) => {
    await asReader(page);
    await openMarkdownFile(page, filePath);
    await expectPlain(page, "Second.");
    fs.writeFileSync(filePath, doc("First.", "Second.", "Third, new."));
    await page.reload();
    await expectSeen(request, "Third, new.");

    // What scripts/install-fork.sh evaluates before it reloads a tab.
    const script = fs.readFileSync(
      path.resolve("scripts/install-fork.sh"),
      "utf8",
    );
    const mark = /mark="(sessionStorage[^"]+)"/.exec(script)?.[1] ?? "";
    await page.evaluate(mark);
    await page.reload();
    await expect(blocks(page)).toHaveText(["Third, new."]);
    await page.waitForTimeout(1_500);

    await page.reload();
    await expectPlain(page, "Third, new.");
  });

  test("what the reader types is not new to them, next to an edit that is", async ({
    page,
    request,
  }) => {
    await request.put("/api/document-mode", {
      params: { projectPath: projectDir, path: name },
      data: { mode: "editing" },
    });
    await asReader(page);
    await openMarkdownFile(page, filePath);
    await expectSeen(request, "Second.");

    await richTextEditor(page).getByText("First.").click();
    await page.keyboard.press("End");
    await page.keyboard.type(" Typed by the reader.");
    await expect
      .poll(() => readProjectFile(projectDir, name))
      .toContain("Typed by the reader.");
    await expectPlain(page, "Typed by the reader.");

    // The agent edits, the reader types again before loading it.
    fs.writeFileSync(
      filePath,
      readProjectFile(projectDir, name).replace("Second.", "Second, fixed."),
    );
    await expect(
      page.getByTestId("document-changed-outside-notice"),
    ).toBeVisible();
    await page.keyboard.type(" And more.");
    await expect
      .poll(() => readProjectFile(projectDir, name))
      .toContain("And more.");
    expect(readProjectFile(projectDir, name)).toContain("Second, fixed.");

    await page.reload();
    await expect(richTextEditor(page)).toContainText("And more.");
    await expect(blocks(page)).toHaveText(["Second, fixed."]);
  });

  test("typing in code view, which shows no colors, does not use them up", async ({
    page,
  }) => {
    await asReader(page);
    await openMarkdownFile(page, filePath);
    await expectPlain(page, "Second.");
    fs.writeFileSync(filePath, doc("First.", "Second, fixed."));

    await openMarkdownFile(page, filePath, "code");
    await codeEditor(page).getByText("First.").click();
    await page.keyboard.press("End");
    await page.keyboard.type(" Typed in code.");
    await expect
      .poll(() => readProjectFile(projectDir, name))
      .toContain("Typed in code.");
    await page.waitForTimeout(1_500);

    await openMarkdownFile(page, filePath);
    await expect(richTextEditor(page)).toContainText("Typed in code.");
    await expect(blocks(page)).toHaveText(["Second, fixed."]);
  });

  test("discarding still goes back to the start of the round", async ({
    page,
    request,
  }) => {
    const original = readProjectFile(projectDir, name);
    await asReader(page);
    await openMarkdownFile(page, filePath);
    await expectPlain(page, "Second.");
    fs.writeFileSync(filePath, doc("First.", "Second.", "Third, new."));
    await page.reload();
    await expectSeen(request, "Third, new.");
    await page.reload();
    await expectPlain(page, "Third, new.");

    await page.getByTestId("document-file-menu-trigger").click();
    const discard = page.getByTestId("document-file-menu-discard-changes");
    await discard.click();
    await discard.click();
    await expect.poll(() => readProjectFile(projectDir, name)).toBe(original);
    await expect(richTextEditor(page)).not.toContainText("Third, new.");
    await page.reload();
    await expectPlain(page, "Second.");
  });
});

import fs from "node:fs";
import { expect, test } from "@playwright/test";
import { scanUnanswered } from "../../server/src/unanswered";
import {
  appendInCodeEditor,
  codeEditor,
  createMarkdownProject,
  documentSaveStatus,
  logE2eEvent,
  openMarkdownFile,
  readProjectFile,
  removeMarkdownProject,
  richTextEditor,
  selectRichText,
  writeProjectFile,
} from "./helpers";

test.describe("markdown round-trips", () => {
  let projectDir: string;

  test.beforeEach(() => {
    projectDir = createMarkdownProject("roundtrip");
  });

  test.afterEach(() => {
    removeMarkdownProject(projectDir);
  });

  test("toggles rich text and code mode without rewriting literal CriticMarkup @smoke", async ({
    page,
  }) => {
    const original = [
      "---",
      "title: Literal CriticMarkup",
      "---",
      "",
      "# Round Trip",
      "",
      "Inline code stays literal: `{==not a comment==}`.",
      "",
      "```md",
      "{>>not review feedback<<}",
      "{++not a suggestion++}",
      "```",
      "",
    ].join("\n");
    const filePath = writeProjectFile(projectDir, "roundtrip.md", original);

    await openMarkdownFile(page, filePath);
    await expect(page.getByTestId("rich-text-editor")).toContainText(
      "Round Trip",
    );

    await page.getByTestId("document-editor-view-toggle").click();
    await expect(codeEditor(page)).toContainText("{>>not review feedback<<}");

    await page.getByTestId("document-editor-view-toggle").click();
    await expect(page.getByTestId("rich-text-editor")).toContainText(
      "Round Trip",
    );
    expect(readProjectFile(projectDir, "roundtrip.md")).toBe(original);

    logE2eEvent("markdown-roundtrip.toggle-preserved", {
      file: "roundtrip.md",
    });
  });

  test("saves code-mode edits to disk while preserving fenced CriticMarkup examples @smoke", async ({
    page,
  }) => {
    const initial = [
      "# Code Save",
      "",
      "```md",
      "{==literal==}{>>example<<}",
      "```",
      "",
    ].join("\n");
    const filePath = writeProjectFile(projectDir, "code-save.md", initial);

    await openMarkdownFile(page, filePath, "code");
    await appendInCodeEditor(page, "\nSaved from Playwright.\n");

    await expect
      .poll(() => readProjectFile(projectDir, "code-save.md"))
      .toContain("Saved from Playwright.");
    expect(readProjectFile(projectDir, "code-save.md")).toContain(
      "{==literal==}{>>example<<}",
    );

    logE2eEvent("markdown-roundtrip.code-save", {
      size: fs.statSync(filePath).size,
    });
  });

  test("editing one paragraph leaves every untouched block byte-identical @smoke", async ({
    page,
  }) => {
    const original = [
      "# Campaign review",
      "",
      'Intro with a {==claim==}{>>Is this right?<<}{id="c1" by="user" at="2026-10-01T10:00:00.000Z"}.',
      "",
      "* Star bullet",
      "* Another one",
      "",
      "<details>",
      "<summary>Full diff</summary>",
      "",
      "````diff",
      " ```bash",
      " # comment line",
      "",
      " echo hi",
      " ```",
      "+</details>",
      "````",
      "",
      "</details>",
      "",
      "```bash",
      "# first comment",
      "",
      "",
      "echo two",
      "```",
      "",
      "Closing paragraph.",
      "",
      "---",
      "comments:",
      "  c2:",
      "    body: Yes, I checked the source.",
      "    by: AI",
      '    at: "2026-10-01T11:00:00.000Z"',
      "    re: c1",
      "",
    ].join("\n");
    const filePath = writeProjectFile(projectDir, "untouched.md", original);

    await openMarkdownFile(page, filePath, "rich-text");
    await expect(page.getByTestId("comment-thread-c1")).toContainText(
      "Yes, I checked the source.",
    );
    await selectRichText(page, "Closing paragraph");
    await page.keyboard.press("End");
    await page.keyboard.type(" Edited");

    await expect
      .poll(() => readProjectFile(projectDir, "untouched.md"))
      .toContain("Edited");
    // Typing in Suggesting mode adds a suggestion entry to the endmatter;
    // everything else, body and existing endmatter, stays byte-identical.
    const saved = readProjectFile(projectDir, "untouched.md");
    const [savedBody, savedEndmatter] = saved.split("\n---\n");
    const [originalBody, originalEndmatter] = original.split("\n---\n");
    const savedLines = savedBody?.split("\n") ?? [];
    const originalLines = originalBody?.split("\n") ?? [];
    expect(savedLines).toHaveLength(originalLines.length);
    savedLines.forEach((line, index) => {
      if (originalLines[index] === "Closing paragraph.") {
        expect(line).toContain("Edited");
      } else {
        expect(line).toBe(originalLines[index]);
      }
    });
    expect(savedEndmatter?.startsWith(originalEndmatter ?? "")).toBe(true);
  });

  test("saves a rich-text edit without flattening a fence that holds a comment @smoke", async ({
    page,
  }) => {
    const fence = [
      "```text",
      "first line",
      '{==anchor==}{>>Note<<}{id="c1" by="user" at="2026-01-01T00:00:00.000Z"}',
      "",
      "last line",
      "```",
    ].join("\n");
    const initial = [
      "# Fenced Comment",
      "",
      fence,
      "",
      "Tail paragraph.",
      "",
    ].join("\n");
    const filePath = writeProjectFile(projectDir, "fenced-comment.md", initial);

    await openMarkdownFile(page, filePath, "rich-text");
    const editor = richTextEditor(page);
    await expect(editor).toBeVisible();
    await editor.click();
    await page.keyboard.press(
      process.platform === "darwin" ? "Meta+End" : "Control+End",
    );
    await page.keyboard.type(" Edited.");
    await page.keyboard.press(
      process.platform === "darwin" ? "Meta+S" : "Control+S",
    );

    await expect
      .poll(() => readProjectFile(projectDir, "fenced-comment.md"))
      .toContain("Edited.");
    expect(readProjectFile(projectDir, "fenced-comment.md")).toContain(fence);

    logE2eEvent("markdown-roundtrip.fenced-comment-save", {
      file: "fenced-comment.md",
    });
  });

  test("initial open shows persistent saved status", async ({ page }) => {
    const filePath = writeProjectFile(
      projectDir,
      "initial-saved.md",
      "# Initial Saved\n\nBody.\n",
    );

    await openMarkdownFile(page, filePath);

    await expect(documentSaveStatus(page)).toHaveAttribute(
      "aria-label",
      "Saved",
    );

    logE2eEvent("markdown-roundtrip.initial-saved", {
      file: "initial-saved.md",
    });
  });

  test("manual save shortcut flushes code-mode edits to disk @smoke", async ({
    page,
  }) => {
    const initial = ["# Manual Save", "", "Initial body.", ""].join("\n");
    const filePath = writeProjectFile(projectDir, "manual-save.md", initial);

    await openMarkdownFile(page, filePath, "code");
    await appendInCodeEditor(page, "\nSaved by shortcut.\n");

    await page.keyboard.press(
      process.platform === "darwin" ? "Meta+S" : "Control+S",
    );

    await expect
      .poll(() => readProjectFile(projectDir, "manual-save.md"))
      .toContain("Saved by shortcut.");
    await expect(documentSaveStatus(page)).toHaveAttribute(
      "aria-label",
      "Saved",
    );

    logE2eEvent("markdown-roundtrip.manual-save-shortcut", {
      file: "manual-save.md",
      size: fs.statSync(filePath).size,
    });
  });

  test("manual save shortcut flushes rich-text edits to disk", async ({
    page,
  }) => {
    const initial = ["# Rich Save", "", "Initial body.", ""].join("\n");
    const filePath = writeProjectFile(projectDir, "rich-save.md", initial);

    await openMarkdownFile(page, filePath, "rich-text");
    const editor = richTextEditor(page);
    await expect(editor).toBeVisible();
    await editor.click();
    await page.keyboard.press(
      process.platform === "darwin" ? "Meta+End" : "Control+End",
    );
    await page.keyboard.type(" Saved by shortcut.");
    await page.keyboard.press(
      process.platform === "darwin" ? "Meta+S" : "Control+S",
    );

    await expect
      .poll(() => readProjectFile(projectDir, "rich-save.md"))
      .toContain("Saved by shortcut.");
    await expect(documentSaveStatus(page)).toHaveAttribute(
      "aria-label",
      "Saved",
    );

    logE2eEvent("markdown-roundtrip.rich-manual-save", {
      file: "rich-save.md",
      size: fs.statSync(filePath).size,
    });
  });

  test("save shortcut prevents browser default in rich-text and code modes", async ({
    page,
  }) => {
    const filePath = writeProjectFile(
      projectDir,
      "prevent-default.md",
      "# Prevent Default\n\nBody.\n",
    );

    for (const editorMode of ["rich-text", "code"] as const) {
      await openMarkdownFile(page, filePath, editorMode);

      if (editorMode === "code") {
        await codeEditor(page).click();
      } else {
        await richTextEditor(page).click();
      }

      const events = await page.evaluate(() =>
        [
          { metaKey: true, ctrlKey: false },
          { metaKey: false, ctrlKey: true },
        ].map((init) => {
          const event = new KeyboardEvent("keydown", {
            key: "s",
            ...init,
            bubbles: true,
            cancelable: true,
          });
          window.dispatchEvent(event);
          return {
            defaultPrevented: event.defaultPrevented,
            metaKey: event.metaKey,
            ctrlKey: event.ctrlKey,
          };
        }),
      );

      expect(events).toEqual([
        { defaultPrevented: true, metaKey: true, ctrlKey: false },
        { defaultPrevented: true, metaKey: false, ctrlKey: true },
      ]);
      await expect(documentSaveStatus(page)).toHaveAttribute(
        "aria-label",
        "Saved",
      );
    }

    logE2eEvent("markdown-roundtrip.save-default-prevented", {
      file: "prevent-default.md",
    });
  });

  test("ticks a numbered checkbox item without splitting it, and the server reads the tick", async ({
    page,
  }) => {
    const original = [
      "# Numbered boxes",
      "",
      "- [ ] 1. First card",
      "- [ ] 2. Second card",
      "",
      "  - [ ] 3. Nested card",
      "- [ ] **4.** Bold card",
      "",
    ].join("\n");
    const filePath = writeProjectFile(projectDir, "boxes.md", original);

    await openMarkdownFile(page, filePath, "rich-text");
    const boxes = richTextEditor(page).locator('input[type="checkbox"]');
    await expect(boxes).toHaveCount(4);
    await boxes.nth(1).click();
    await boxes.nth(2).click();

    await expect
      .poll(() => readProjectFile(projectDir, "boxes.md"))
      .toBe(original.replace("[ ] 2.", "[x] 2.").replace("[ ] 3.", "[x] 3."));
    const { comments } = scanUnanswered([filePath]);
    expect(comments).toMatchObject([
      { kind: "tick", anchor: "2. Second card" },
      { kind: "tick", anchor: "3. Nested card" },
    ]);
  });
});

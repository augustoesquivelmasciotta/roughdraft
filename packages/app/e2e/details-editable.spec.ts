import { expect, type Locator, type Page, test } from "@playwright/test";
import {
  createMarkdownProject,
  documentSaveStatus,
  openMarkdownFile,
  readProjectFile,
  removeMarkdownProject,
  richTextEditor,
  selectRichText,
  writeProjectFile,
} from "./helpers";

const markdown = [
  "# Tasks",
  "",
  "- [x] Runs alone",
  "- [ ] Ask me first",
  "",
  "<details><summary>Ver las 3</summary>",
  "",
  "- Fix the note",
  "- Keep the timer",
  "- Close the board",
  "",
  "### Checks",
  "",
  "- [ ] Tests pass",
  "- [x] Docs updated",
  "",
  "</details>",
  "",
  "<details>",
  "<summary>Ver las 2</summary>",
  "",
  "* star one",
  "* star two",
  "",
  "</details>",
  "",
  "Closing paragraph.",
  "",
].join("\n");

function firstBlock(page: Page) {
  return richTextEditor(page).getByTestId("details-block").first();
}

async function chooseEditing(page: Page) {
  await page.getByTestId("document-mode-trigger").click();
  await page.getByTestId("document-mode-option-editing").click();
  await expect(page.getByTestId("document-mode-trigger")).toContainText(
    "Editing",
  );
}

test.describe("a details block in rich text", () => {
  let projectDir: string;

  test.beforeEach(() => {
    projectDir = createMarkdownProject("details-editable");
  });

  test.afterEach(() => {
    removeMarkdownProject(projectDir);
  });

  const saved = () => readProjectFile(projectDir, "tasks.md");

  test("takes comments, replies, typing and ticks like the rest of the document @smoke", async ({
    page,
  }) => {
    const filePath = writeProjectFile(projectDir, "tasks.md", markdown);
    await openMarkdownFile(page, filePath, "rich-text");
    await chooseEditing(page);
    const block = firstBlock(page);
    const body = block.getByTestId("details-content");
    const summary = block.getByTestId("details-summary");
    const rail = page.getByTestId("document-review-rail");

    await expect(body).toBeHidden();
    await summary.click();
    await expect(body).toBeVisible();

    // Comment on an item, and reply to it.
    await selectRichText(page, "Keep the timer");
    await page.getByTestId("selection-menu-action-comment").click();
    await page.getByTestId("comment-rail-c1-editor").fill("Which timer?");
    await page.getByTestId("comment-rail-c1-action-save").click();
    await expect
      .poll(saved)
      .toContain("- {==Keep the timer==}{>>Which timer?<<}");
    await page.getByTestId("comment-rail-c1-action-reply").click();
    await page.getByTestId("comment-rail-c2-editor").fill("The work one.");
    await page.getByTestId("comment-rail-c2-action-save").click();
    await expect.poll(saved).toContain("The work one.");

    // Type in another item and tick a box.
    await body.getByText("Fix the note").click();
    await page.keyboard.press("End");
    await page.keyboard.type(" today");
    await body.locator('input[type="checkbox"]').first().click();
    await expect.poll(saved).toContain("- [x] Tests pass");
    await expect.poll(saved).toContain("- Fix the note today");

    // Every other line is as it was: the HTML, the lists, the other block.
    const savedLines = saved().split("\n");
    const expected = markdown.split("\n").map((line) => {
      if (line === "- Fix the note") return "- Fix the note today";
      if (line === "- [ ] Tests pass") return "- [x] Tests pass";
      return line;
    });
    expected.forEach((line, index) => {
      if (line === "- Keep the timer") {
        expect(savedLines[index]).toContain("{==Keep the timer==}");
      } else {
        expect(savedLines[index]).toBe(line);
      }
    });

    // Closing and opening is not an edit.
    const beforeToggle = saved();
    await block.getByTestId("details-toggle").click();
    await expect(body).toBeHidden();
    await expect(documentSaveStatus(page)).not.toContainText(/unsaved/i);

    await page.reload();
    await expect(body).toBeHidden();
    await expect(rail).toContainText("Which timer?");
    await expect(rail).toContainText("The work one.");

    // The thread of a closed block sits beside its summary; picking it opens
    // the block.
    const thread = rail.getByTestId("comment-thread-c1");
    const anchor = body.locator(".comment-anchor[data-comment-ids]");
    const threadOffsetFrom = async (target: Locator) => {
      const [threadBox, targetBox] = await Promise.all([
        thread.boundingBox(),
        target.boundingBox(),
      ]);
      return Math.round((threadBox?.y ?? 0) - (targetBox?.y ?? 0));
    };
    const closedOffset = await threadOffsetFrom(summary);
    await thread.click();
    await expect(body).toBeVisible();
    await expect(body).toContainText("Fix the note today");
    await expect(anchor).toContainText("Keep the timer");
    await expect
      .poll(async () =>
        Math.abs((await threadOffsetFrom(anchor)) - closedOffset),
      )
      .toBeLessThan(5);
    expect(saved()).toBe(beforeToggle);
  });

  test("keeps the summary editable and Backspace inside its bounds @smoke", async ({
    page,
  }) => {
    const filePath = writeProjectFile(projectDir, "tasks.md", markdown);
    await openMarkdownFile(page, filePath, "rich-text");
    await chooseEditing(page);
    const block = firstBlock(page);

    await block.getByTestId("details-summary").click();
    await page.keyboard.press("End");
    await page.keyboard.type(" tareas");
    await page.keyboard.press("Enter");
    await page.keyboard.type("New ");
    for (let index = 0; index < "New ".length; index += 1) {
      await page.keyboard.press("ArrowLeft");
    }
    await page.keyboard.press("Backspace");

    await expect
      .poll(saved)
      .toContain("<details><summary>Ver las 3 tareas</summary>\n\n");
    // Backspace took the item out of its list, and stopped at the summary.
    await expect
      .poll(saved)
      .toContain("New Fix the note\n\n- Keep the timer\n- Close the board\n");
    expect(saved()).toContain(
      "\n\n</details>\n\n<details>\n<summary>Ver las 2</summary>\n\n* star one\n* star two\n\n</details>\n\nClosing paragraph.\n",
    );
  });

  test("suggests and undoes inside the block, and viewing mode only reads it @smoke", async ({
    page,
  }) => {
    const filePath = writeProjectFile(projectDir, "tasks.md", markdown);
    await openMarkdownFile(page, filePath, "rich-text");
    await page.getByTestId("document-mode-trigger").click();
    await page.getByTestId("document-mode-option-suggesting").click();
    const block = firstBlock(page);
    const body = block.getByTestId("details-content");

    await block.getByTestId("details-toggle").click();
    await body.getByText("Fix the note").click();
    await page.keyboard.press("End");
    await page.keyboard.type(" soon");
    // Ctrl: Desktop Chrome emulates Windows. Before the autosave, since a redo
    // right after one can be lost, in any text.
    await page.keyboard.press("Control+z");
    await expect(body).not.toContainText("soon");
    await page.keyboard.press("Control+Shift+z");
    await expect(body).toContainText("Fix the note soon");
    await expect.poll(saved).toMatch(/- Fix the note ?\{\+\+ ?soon\+\+\}/);

    const beforeViewing = saved();
    await page.getByTestId("document-mode-trigger").click();
    await page.getByTestId("document-mode-option-viewing").click();
    await block.getByTestId("details-summary").click();
    await expect(body).toBeHidden();
    await block.getByTestId("details-summary").click();
    await expect(body).toBeVisible();
    await body.getByText("Keep the timer").click();
    await page.keyboard.type("nope");
    await page.keyboard.press("Backspace");
    await expect(body).not.toContainText("nope");
    await expect(documentSaveStatus(page)).not.toContainText(/unsaved/i);
    expect(saved()).toBe(beforeViewing);
  });
});

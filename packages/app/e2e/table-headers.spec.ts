import { expect, type Locator, type Page, test } from "@playwright/test";
import {
  createMarkdownProject,
  openMarkdownFile,
  readProjectFile,
  removeMarkdownProject,
  richTextEditor,
  writeProjectFile,
} from "./helpers";

const prose =
  "Chickpeas in a creamy tomato sauce with sautéed red onion and garlic, served over rice with a side salad and lemon, cooked in one batch for the week. ".repeat(
    3,
  );

const markdown = [
  "| Id | Recipe | Source | Replaces one portion of | Ingredients of the week it uses | Per portion |",
  "|---|---|---|---|---|---|",
  `| C-1 | ${prose} | A long name of the source site | the chickpea bowl | chickpeas, zucchini, onion and tofu | 620 kcal |`,
  "",
].join("\n");

/** How many lines of text each header cell takes. */
function headerLines(table: Locator) {
  const cells = table.locator("th"); // selector-check-ignore: rendered markdown
  return cells.evaluateAll((elements) =>
    elements.map((cell) => {
      // Text rects only: an element's own box would count as another line.
      const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
      const tops = new Set<number>();
      for (let text = walker.nextNode(); text; text = walker.nextNode()) {
        const range = document.createRange();
        range.selectNodeContents(text);
        for (const rect of range.getClientRects()) {
          tops.add(Math.round(rect.top));
        }
      }
      return tops.size;
    }),
  );
}

function wrapperOverflow(page: Page) {
  return richTextEditor(page)
    .locator(".tableWrapper") // selector-check-ignore: rendered markdown
    .evaluate((wrapper) => wrapper.scrollWidth - wrapper.clientWidth);
}

test.describe("table header rows", () => {
  let projectDir: string;

  test.beforeEach(() => {
    projectDir = createMarkdownProject("table-headers");
  });

  test.afterEach(() => {
    removeMarkdownProject(projectDir);
  });

  test("stay one line, fit the page and leave the file alone @smoke", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1470, height: 900 });
    const filePath = writeProjectFile(projectDir, "menu.md", markdown);
    await openMarkdownFile(page, filePath, "rich-text");
    const table = richTextEditor(page).locator("table"); // selector-check-ignore: rendered markdown
    await expect(table).toBeVisible();

    expect(await headerLines(table)).toEqual([1, 1, 1, 1, 1, 1]);
    expect(await wrapperOverflow(page)).toBe(0);
    // Body text still wraps.
    const bodyHeight = await table
      .locator("td") // selector-check-ignore: rendered markdown
      .nth(1)
      .evaluate((cell) => cell.getBoundingClientRect().height);
    expect(bodyHeight).toBeGreaterThan(80);
    // Past the autosave delay, the file is byte for byte what it was.
    await page.waitForTimeout(1500);
    expect(readProjectFile(projectDir, "menu.md")).toBe(markdown);
  });

  test("scroll sideways, still one line, when they cannot all fit", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 600, height: 900 });
    const filePath = writeProjectFile(projectDir, "menu.md", markdown);
    await openMarkdownFile(page, filePath, "rich-text");
    const table = richTextEditor(page).locator("table"); // selector-check-ignore: rendered markdown
    await expect(table).toBeVisible();

    expect(await headerLines(table)).toEqual([1, 1, 1, 1, 1, 1]);
    expect(await wrapperOverflow(page)).toBeGreaterThan(0);
    const pageOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(pageOverflow).toBeLessThanOrEqual(0);
  });

  test("wrap in columns that were all resized by hand", async ({ page }) => {
    await page.setViewportSize({ width: 1400, height: 900 });
    const filePath = writeProjectFile(
      projectDir,
      "two.md",
      `| Short | Replaces one portion of the week |\n|---|---|\n| 1 | ${prose} |\n`,
    );
    await openMarkdownFile(page, filePath, "rich-text");
    await page.getByTestId("document-mode-trigger").click();
    await page.getByTestId("document-mode-option-editing").click();
    const table = richTextEditor(page).locator("table"); // selector-check-ignore: rendered markdown
    const headers = table.locator("th"); // selector-check-ignore: rendered markdown

    const dragEdge = async (column: number, offset: number) => {
      const box = await headers.nth(column).boundingBox();
      if (!box) throw new Error("no header cell");
      const x = box.x + box.width - 2;
      const y = box.y + box.height / 2;
      await page.mouse.move(x, y);
      await expect(table.locator(".column-resize-handle")).not.toHaveCount(0); // selector-check-ignore: rendered markdown
      await page.mouse.down();
      await page.mouse.move(x + offset, y, { steps: 8 });
      await page.mouse.up();
    };

    // One column resized: the others still follow their headers.
    await dragEdge(0, 700);
    await expect.poll(() => headerLines(table)).toEqual([1, 1]);
    // Both resized, the second far narrower than its header.
    await dragEdge(
      1,
      -(((await headers.nth(1).boundingBox())?.width ?? 0) - 90),
    );
    await expect
      .poll(async () => (await headerLines(table))[1])
      .toBeGreaterThan(1);
    const spill = await headers
      .nth(1)
      .evaluate((cell) => cell.scrollWidth - cell.clientWidth);
    expect(spill).toBeLessThanOrEqual(2);
  });

  test("one line in a read-only preview too, which scrolls by itself", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 600, height: 900 });
    // An escaped pipe keeps the table as a raw block, without a .tableWrapper.
    const filePath = writeProjectFile(
      projectDir,
      "raw.md",
      `| A \\| B header that is quite long indeed | Replaces one portion of the week |\n|---|---|\n| 1 | ${prose} |\n`,
    );
    await openMarkdownFile(page, filePath, "rich-text");
    const preview = richTextEditor(page).getByTestId("raw-markdown-block");
    const table = preview.locator("table"); // selector-check-ignore: rendered markdown
    await expect(table).toBeVisible();

    expect(await headerLines(table)).toEqual([1, 1]);
    await expect(preview).toHaveCSS("overflow-x", "auto");
  });
});

import { expect, type Page, test } from "@playwright/test";
import {
  createMarkdownProject,
  openMarkdownFile,
  readProjectFile,
  removeMarkdownProject,
  richTextEditor,
  writeProjectFile,
} from "./helpers";
import { makePng } from "./png-fixtures";

/**
 * Images in a review document are readable (they break out of the text column,
 * never past their own size) and open full screen on a click.
 */
test.describe("images: readable layout and lightbox", () => {
  let projectDir: string;
  let source: string;

  test.use({ viewport: { width: 1512, height: 900 } });

  test.beforeEach(async ({ page }) => {
    projectDir = createMarkdownProject("image-lightbox");
    writeProjectFile(projectDir, "img/planner.png", makePng(2471, 917));
    writeProjectFile(projectDir, "img/small.png", makePng(120, 80));
    writeProjectFile(projectDir, "img/tall.png", makePng(600, 2400));
    source = [
      "# Images",
      "",
      "A paragraph of text that stays in its reading column. ".repeat(4),
      "",
      "![Planner view](img/planner.png)",
      "",
      "![Small icon](img/small.png)",
      "",
      "![Tall page](img/tall.png)",
      "",
      "Closing text.",
      "",
    ].join("\n");
    const filePath = writeProjectFile(projectDir, "images.md", source);
    // The failure mode being guarded: the host's Fullscreen API never settles.
    await page.addInitScript(() => {
      Element.prototype.requestFullscreen = () => new Promise<void>(() => {});
    });
    await openMarkdownFile(page, filePath);
    await expect(richTextEditor(page).getByRole("img")).toHaveCount(3);
    await page.waitForFunction(() =>
      Array.from(
        document.querySelectorAll("[data-testid=rich-text-editor] img"),
      ).every((img) => (img as HTMLImageElement).complete),
    );
  });

  test.afterEach(() => {
    removeMarkdownProject(projectDir);
  });

  const docImage = (page: Page, alt: string) =>
    richTextEditor(page).getByRole("img", { name: alt, exact: true });
  const lightbox = (page: Page) => page.getByTestId("image-lightbox");
  const scaleOf = async (page: Page) =>
    Number(await lightbox(page).getAttribute("data-scale"));

  test("a wide image breaks out of the text column, never past its size @smoke", async ({
    page,
  }) => {
    const planner = await docImage(page, "Planner view").boundingBox();
    const paragraph = await richTextEditor(page)
      .getByRole("paragraph")
      .first()
      .boundingBox();
    expect(planner).not.toBeNull();
    expect(paragraph).not.toBeNull();
    // 2471x917 must be readable: at least 1200px wide at a 1512px viewport.
    expect(planner?.width ?? 0).toBeGreaterThanOrEqual(1200);
    expect(planner?.width ?? 0).toBeLessThanOrEqual(2471);
    expect(planner?.width ?? 0).toBeGreaterThan((paragraph?.width ?? 0) * 1.5);
    // The same aspect ratio: it is scaled, not stretched.
    expect((planner?.width ?? 0) / (planner?.height ?? 1)).toBeCloseTo(
      2471 / 917,
      1,
    );
    // Centered in the document column, inside the window.
    expect(planner?.x ?? -1).toBeGreaterThanOrEqual(0);
    expect((planner?.x ?? 0) + (planner?.width ?? 0)).toBeLessThanOrEqual(1512);
  });

  test("a small image keeps its size and a tall one is capped to the screen", async ({
    page,
  }) => {
    const small = await docImage(page, "Small icon").boundingBox();
    expect(small?.width).toBeCloseTo(120, 0);
    expect(small?.height).toBeCloseTo(80, 0);

    const tall = await docImage(page, "Tall page").boundingBox();
    expect(tall?.height ?? 0).toBeLessThanOrEqual(900);
    expect(tall?.width ?? 0).toBeLessThan(600);
    expect((tall?.width ?? 0) / (tall?.height ?? 1)).toBeCloseTo(600 / 2400, 1);
  });

  test("text keeps its column while images use the width", async ({ page }) => {
    const paragraph = await richTextEditor(page)
      .getByRole("paragraph")
      .first()
      .boundingBox();
    expect(paragraph?.width ?? 0).toBeLessThanOrEqual(744 + 1);
  });

  test("a click opens the lightbox full screen, Esc closes it @smoke", async ({
    page,
  }) => {
    await docImage(page, "Planner view").click();
    await expect(lightbox(page)).toBeVisible();
    const viewport = page.viewportSize();
    const box = await lightbox(page).boundingBox();
    expect(box?.x).toBeCloseTo(0, 0);
    expect(box?.y).toBeCloseTo(0, 0);
    expect(box?.width).toBeCloseTo(viewport?.width ?? 0, 0);
    expect(box?.height).toBeCloseTo(viewport?.height ?? 0, 0);
    await expect(page.getByTestId("image-lightbox-caption")).toHaveText(
      "Planner view",
    );
    await expect(page.getByTestId("image-lightbox-counter")).toHaveText("1/3");

    // The whole image is shown, within the window.
    const shown = await page.getByTestId("image-lightbox-image").boundingBox();
    expect(shown?.x ?? -1).toBeGreaterThanOrEqual(0);
    expect((shown?.x ?? 0) + (shown?.width ?? 0)).toBeLessThanOrEqual(1513);

    await page.keyboard.press("Escape");
    await expect(lightbox(page)).toHaveCount(0);
  });

  test("the close button and the backdrop close it", async ({ page }) => {
    await docImage(page, "Small icon").click();
    await expect(lightbox(page)).toBeVisible();
    await page.getByTestId("image-lightbox-close").click();
    await expect(lightbox(page)).toHaveCount(0);

    await docImage(page, "Small icon").click();
    await expect(lightbox(page)).toBeVisible();
    await page.mouse.click(300, 300);
    await expect(lightbox(page)).toHaveCount(0);
  });

  test("the arrows go between the document's images", async ({ page }) => {
    await docImage(page, "Planner view").click();
    const counter = page.getByTestId("image-lightbox-counter");
    const caption = page.getByTestId("image-lightbox-caption");
    await page.keyboard.press("ArrowRight");
    await expect(counter).toHaveText("2/3");
    await expect(caption).toHaveText("Small icon");
    await page.keyboard.press("ArrowRight");
    await expect(counter).toHaveText("3/3");
    await page.keyboard.press("ArrowRight");
    await expect(counter).toHaveText("1/3");
    await page.keyboard.press("ArrowLeft");
    await expect(counter).toHaveText("3/3");
    await page.getByTestId("image-lightbox-prev").click();
    await expect(counter).toHaveText("2/3");
  });

  test("zoom, pan and the fit / 100% toggle", async ({ page }) => {
    await docImage(page, "Planner view").click();
    await expect(lightbox(page)).toHaveAttribute("data-state", "ready");
    const fit = await scaleOf(page);
    expect(fit).toBeLessThan(1);
    await expect(lightbox(page)).toHaveAttribute("data-fit", "true");

    await page.keyboard.press("+");
    expect(await scaleOf(page)).toBeGreaterThan(fit);

    await page.getByTestId("image-lightbox-zoom-out").click();
    expect(await scaleOf(page)).toBeCloseTo(fit, 3);

    // The wheel zooms around the cursor.
    await page.mouse.move(756, 450);
    await page.mouse.wheel(0, -300);
    await expect.poll(() => scaleOf(page)).toBeGreaterThan(fit);

    // A double click goes to native pixels, and back to fit.
    const image = page.getByTestId("image-lightbox-image");
    await image.dblclick();
    expect(await scaleOf(page)).toBeCloseTo(1, 3);
    const native = await image.boundingBox();
    expect(native?.width).toBeCloseTo(2471, 0);
    await image.dblclick();
    expect(await scaleOf(page)).toBeCloseTo(fit, 3);

    // Drag pans a zoomed image.
    await page.keyboard.press("1");
    const before = await image.boundingBox();
    await page.mouse.move(700, 400);
    await page.mouse.down();
    await page.mouse.move(600, 340, { steps: 4 });
    await page.mouse.up();
    const after = await image.boundingBox();
    expect(Math.round((before?.x ?? 0) - (after?.x ?? 0))).toBe(100);
    expect(Math.round((before?.y ?? 0) - (after?.y ?? 0))).toBe(60);
    await expect(lightbox(page)).toBeVisible();
  });

  test("a click with a modifier does not open it, and the file is unchanged", async ({
    page,
  }) => {
    await docImage(page, "Small icon").click({ modifiers: ["Shift"] });
    await expect(lightbox(page)).toHaveCount(0);
    await docImage(page, "Small icon").click();
    await page.keyboard.press("Escape");
    expect(readProjectFile(projectDir, "images.md")).toBe(source);
  });
});

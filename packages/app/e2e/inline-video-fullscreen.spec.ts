import { expect, type Locator, type Page, test } from "@playwright/test";
import {
  createMarkdownProject,
  openMarkdownFile,
  readProjectFile,
  removeMarkdownProject,
  richTextEditor,
  writeProjectFile,
} from "./helpers";
import { makeWebm } from "./video-fixtures";

/**
 * Regression guard: an inline video can always be taken full screen. In some
 * hosts (an embedded Chromium tab) `requestFullscreen()` never settles, so the
 * native button did nothing. The expand button, a double click and `f` show a
 * full-window overlay whatever the Fullscreen API does.
 */
test.describe("inline video full screen (regression guard)", () => {
  let projectDir: string;
  let filePath: string;
  let source: string;

  const clip = makeWebm({ width: 320, height: 180, seconds: 8 });

  test.beforeEach(async ({ page }) => {
    projectDir = createMarkdownProject("inline-video-fullscreen");
    if (clip) writeProjectFile(projectDir, "clips/demo.webm", clip);
    source = [
      "# Full screen",
      "",
      "![Demo](clips/demo.webm)",
      "",
      "Some text after the video.",
      "",
    ].join("\n");
    filePath = writeProjectFile(projectDir, "play.md", source);

    // The failure mode being guarded: the host's Fullscreen API never settles.
    await page.addInitScript(() => {
      Element.prototype.requestFullscreen = () => new Promise<void>(() => {});
    });
    await openMarkdownFile(page, filePath);
  });

  test.afterEach(() => {
    removeMarkdownProject(projectDir);
  });

  const media = (page: Page) => page.getByTestId("video-player-media");
  const overlay = (page: Page) => page.getByTestId("video-fullscreen-overlay");
  const toggle = (page: Page) => page.getByTestId("video-fullscreen-toggle");
  const time = (video: Locator) =>
    video.evaluate((el) => (el as HTMLVideoElement).currentTime);

  async function startPlaying(page: Page) {
    await expect(page.getByTestId("video-player")).toHaveAttribute(
      "data-state",
      "ready",
    );
    await media(page).evaluate(async (el) => {
      const video = el as HTMLVideoElement;
      video.muted = true;
      await video.play();
    });
    await expect.poll(() => time(media(page))).toBeGreaterThan(0.2);
  }

  async function expectCoversViewport(page: Page) {
    const viewport = page.viewportSize();
    expect(viewport).not.toBeNull();
    for (const target of [overlay(page), media(page)]) {
      const box = await target.boundingBox();
      expect(box?.x).toBeCloseTo(0, 0);
      expect(box?.y).toBeCloseTo(0, 0);
      expect(box?.width).toBeCloseTo(viewport?.width ?? 0, 0);
      expect(box?.height).toBeCloseTo(viewport?.height ?? 0, 0);
    }
  }

  async function expectKeepsPlayingAndLeavesFile(page: Page) {
    const before = await time(media(page));
    await expect.poll(() => time(media(page))).toBeGreaterThan(before + 0.2);
    expect(
      await media(page).evaluate((el) => (el as HTMLVideoElement).paused),
    ).toBe(false);
  }

  test("the native fullscreen control is hidden, ours is there @smoke", async ({
    page,
  }) => {
    test.skip(!clip, "ffmpeg with libvpx is not installed");
    await startPlaying(page);
    expect(
      await media(page).evaluate((el) =>
        (el as HTMLVideoElement).controlsList.contains("nofullscreen"),
      ),
    ).toBe(true);
    await expect(toggle(page)).toHaveAttribute("aria-label", "Full screen");
    // The native icon is removed, not just greyed out. Chrome does not report
    // its pseudo-element through getComputedStyle, so compare what is drawn:
    // the control bar with our rule, and with the rule overridden (the icon
    // comes back), must differ.
    await media(page).evaluate((el) => (el as HTMLVideoElement).pause());
    const controlBar = async () => {
      await media(page).hover();
      const box = await media(page).boundingBox();
      if (!box) throw new Error("video has no box");
      const clip = {
        x: box.x,
        y: box.y + box.height - 50,
        width: box.width,
        height: 50,
      };
      // The bar fades in on hover: wait until two shots in a row agree.
      let previous = await page.screenshot({ clip });
      for (let attempt = 0; attempt < 20; attempt += 1) {
        await page.waitForTimeout(150);
        const next = await page.screenshot({ clip });
        if (next.equals(previous)) return next;
        previous = next;
      }
      throw new Error("the control bar never settled");
    };
    const hidden = await controlBar();
    const style = await page.addStyleTag({
      content:
        "video::-webkit-media-controls-fullscreen-button { display: block !important; }",
    });
    const shown = await controlBar();
    expect(hidden.equals(shown)).toBe(false);
    await style.evaluate((el) => el.remove());
  });

  test("the button covers the viewport, keeps playing, and Esc closes it @smoke", async ({
    page,
  }) => {
    test.skip(!clip, "ffmpeg with libvpx is not installed");
    await startPlaying(page);
    await media(page).hover();

    await toggle(page).click();
    await expect(overlay(page)).toBeVisible();
    await expectCoversViewport(page);
    await expect(toggle(page)).toHaveAttribute(
      "aria-label",
      "Exit full screen",
    );
    await expectKeepsPlayingAndLeavesFile(page);

    await page.keyboard.press("Escape");
    await expect(overlay(page)).toHaveCount(0);
    await expect(
      page.locator(
        '[data-testid="video-player"] [data-testid="video-player-media"]',
      ),
    ).toHaveCount(1);
    await expect(toggle(page)).toBeFocused();
    await expectKeepsPlayingAndLeavesFile(page);
    expect(readProjectFile(projectDir, "play.md")).toBe(source);
  });

  test("a double click opens it and a double click closes it", async ({
    page,
  }) => {
    test.skip(!clip, "ffmpeg with libvpx is not installed");
    await startPlaying(page);

    await media(page).dblclick({ position: { x: 100, y: 40 } });
    await expect(overlay(page)).toBeVisible();
    await expectCoversViewport(page);
    await expectKeepsPlayingAndLeavesFile(page);

    await media(page).dblclick({ position: { x: 300, y: 200 } });
    await expect(overlay(page)).toHaveCount(0);
    await expect(
      page.locator(
        '[data-testid="video-player"] [data-testid="video-player-media"]',
      ),
    ).toHaveCount(1);
    expect(readProjectFile(projectDir, "play.md")).toBe(source);
  });

  test("f toggles it, the button closes it, and time carries over", async ({
    page,
  }) => {
    test.skip(!clip, "ffmpeg with libvpx is not installed");
    await startPlaying(page);
    await media(page).evaluate((el) => {
      (el as HTMLVideoElement).pause();
      (el as HTMLVideoElement).currentTime = 4;
    });
    await media(page).focus();

    await page.keyboard.press("f");
    await expect(overlay(page)).toBeVisible();
    expect(await time(media(page))).toBeGreaterThanOrEqual(3.9);
    expect(
      await media(page).evaluate((el) => (el as HTMLVideoElement).paused),
    ).toBe(true);

    await toggle(page).click();
    await expect(overlay(page)).toHaveCount(0);
    expect(await time(media(page))).toBeGreaterThanOrEqual(3.9);
    expect(
      await media(page).evaluate((el) => (el as HTMLVideoElement).paused),
    ).toBe(true);
    expect(readProjectFile(projectDir, "play.md")).toBe(source);
  });

  test("typing while expanded does not reach the document", async ({
    page,
  }) => {
    test.skip(!clip, "ffmpeg with libvpx is not installed");
    await startPlaying(page);
    await toggle(page).click();
    await expect(overlay(page)).toBeVisible();

    await page.keyboard.type("hello");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Escape");
    await expect(overlay(page)).toHaveCount(0);
    await expect(richTextEditor(page)).not.toContainText("hello");
    // Give the autosave time to run before reading the file.
    await page.waitForTimeout(1500);
    expect(readProjectFile(projectDir, "play.md")).toBe(source);
  });
  test("a player inside a details block goes full screen too", async ({
    page,
  }) => {
    test.skip(!clip, "ffmpeg with libvpx is not installed");
    const detailsSource = [
      "# Details",
      "",
      "<details>",
      "<summary>Recordings</summary>",
      "",
      "![In details](clips/demo.webm)",
      "",
      "</details>",
      "",
    ].join("\n");
    const detailsPath = writeProjectFile(
      projectDir,
      "details.md",
      detailsSource,
    );
    await openMarkdownFile(page, detailsPath);
    const block = page.getByTestId("raw-markdown-block");
    await block.locator("summary").click(); // selector-check-ignore
    await expect(block.getByTestId("video-player")).toHaveAttribute(
      "data-state",
      "ready",
    );

    await block.getByTestId("video-fullscreen-toggle").click();
    await expect(overlay(page)).toBeVisible();
    await expectCoversViewport(page);

    await page.keyboard.press("Escape");
    await expect(overlay(page)).toHaveCount(0);
    await expect(block.getByTestId("video-player-media")).toHaveCount(1);
    expect(readProjectFile(projectDir, "details.md")).toBe(detailsSource);
  });
});

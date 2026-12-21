import fs from "node:fs";
import { expect, test } from "@playwright/test";
import {
  createMarkdownProject,
  openMarkdownFile,
  removeMarkdownProject,
  writeProjectFile,
} from "./helpers";
import { chromeIsInstalled, makeH264Mp4 } from "./video-fixtures";
import { expectRealPlayback } from "./video-playback";

// Playwright's bundled Chromium has no H.264, so MP4 is played in Google
// Chrome. The tests skip when Chrome or ffmpeg's libx264 is not installed.
// Chrome runs headless like every other spec (new headless mode plays H.264);
// set ROUGHDRAFT_E2E_HEADED=1 only to watch it locally.
test.use({
  channel: "chrome",
  headless: process.env.ROUGHDRAFT_E2E_HEADED !== "1",
});

const realExample =
  "/Users/augus/Documents/Áreas/super-productivity-fork/revisiones/section-drag-nesting/demo.mp4";

test.describe("inline video playback (Google Chrome, H.264 MP4)", () => {
  let projectDir: string;

  test.beforeEach(() => {
    test.skip(!chromeIsInstalled(), "Google Chrome is not installed");
    projectDir = createMarkdownProject("inline-video-h264");
  });
  test.afterEach(() => {
    if (projectDir) removeMarkdownProject(projectDir);
  });

  test("an ffmpeg H.264 MP4 plays, seeks with Range and goes fullscreen", async ({
    page,
  }) => {
    const clip = makeH264Mp4({ width: 320, height: 180, seconds: 6 });
    test.skip(!clip, "ffmpeg with libx264 is not installed");
    writeProjectFile(projectDir, "clips/demo.mp4", clip ?? Buffer.alloc(0));
    const filePath = writeProjectFile(
      projectDir,
      "h264.md",
      "# H.264\n\n![Demo](clips/demo.mp4)\n\nAnd [the link form](clips/demo.mp4).\n",
    );

    await openMarkdownFile(page, filePath);
    await expect(page.getByTestId("video-player-media")).toHaveCount(2);
    await expectRealPlayback(page, 0);
  });

  test("the real example demo.mp4 plays", async ({ page }) => {
    test.skip(!fs.existsSync(realExample), "the example recording is missing");
    writeProjectFile(
      projectDir,
      "section-drag-nesting/demo.mp4",
      fs.readFileSync(realExample),
    );
    const filePath = writeProjectFile(
      projectDir,
      "section-drag-nesting.md",
      "# Section drag nesting\n\n![Demo](section-drag-nesting/demo.mp4)\n",
    );

    await openMarkdownFile(page, filePath);
    await expectRealPlayback(page);
  });
});

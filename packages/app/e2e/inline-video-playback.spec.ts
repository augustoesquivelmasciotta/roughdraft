import { test } from "@playwright/test";
import {
  createMarkdownProject,
  openMarkdownFile,
  removeMarkdownProject,
  writeProjectFile,
} from "./helpers";
import { makeWebm } from "./video-fixtures";
import { expectRealPlayback } from "./video-playback";

test.describe("inline video playback (bundled Chromium, WebM)", () => {
  let projectDir: string;

  test.beforeEach(() => {
    projectDir = createMarkdownProject("inline-video-playback");
  });
  test.afterEach(() => {
    removeMarkdownProject(projectDir);
  });

  test("plays, seeks with Range and goes fullscreen @smoke", async ({
    page,
  }) => {
    const clip = makeWebm({ width: 320, height: 180, seconds: 6 });
    test.skip(!clip, "ffmpeg with libvpx is not installed");
    writeProjectFile(projectDir, "clips/demo.webm", clip ?? Buffer.alloc(0));
    const filePath = writeProjectFile(
      projectDir,
      "play.md",
      "# Play\n\n![Demo](clips/demo.webm)\n",
    );

    await openMarkdownFile(page, filePath);
    await expectRealPlayback(page);
  });
});

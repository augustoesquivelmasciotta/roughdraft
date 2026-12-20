import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import {
  createMarkdownProject,
  openMarkdownFile,
  readProjectFile,
  removeMarkdownProject,
  richTextEditor,
  selectRichText,
  writeProjectFile,
} from "./helpers";

/** A real two-frame WebM, or `null` when ffmpeg is not installed. */
function makeWebm(): Buffer | null {
  const out = path.join(
    fs.mkdtempSync(path.join(os.tmpdir(), "roughdraft-webm-")),
    "clip.webm",
  );
  try {
    execFileSync(
      "ffmpeg",
      [
        ...[
          "-loglevel",
          "error",
          "-f",
          "lavfi",
          "-i",
          "color=c=blue:s=64x64:d=1",
        ],
        ...["-c:v", "libvpx", "-b:v", "50k", out],
      ],
      { stdio: "ignore" },
    );
    return fs.readFileSync(out);
  } catch {
    return null;
  }
}

test.describe("inline video", () => {
  let projectDir: string;
  const webm = makeWebm();
  const videoBytes = webm ?? Buffer.alloc(2048, 1);

  test.beforeEach(() => {
    projectDir = createMarkdownProject("inline-video");
  });

  test.afterEach(() => {
    removeMarkdownProject(projectDir);
  });

  test("plays both forms inline from a relative path and keeps the markdown @smoke", async ({
    page,
  }) => {
    const source = [
      "# Videos",
      "",
      "![Embedded demo](clips/demo.webm)",
      "",
      "Linked: [demo clip](clips/demo.webm) and [notes](notes.md).",
      "",
      "A [second one](./clips/other.webm) too.",
      "",
    ].join("\n");
    writeProjectFile(projectDir, "clips/demo.webm", videoBytes);
    writeProjectFile(projectDir, "clips/other.webm", videoBytes);
    const filePath = writeProjectFile(projectDir, "review.md", source);

    await openMarkdownFile(page, filePath);
    const editor = richTextEditor(page);
    const players = editor.locator('[data-testid="video-player-media"]');
    await expect(players).toHaveCount(3);
    await expect(players.first()).toHaveAttribute("controls", "");
    // The hidden image of the embed form is not on screen.
    await expect(
      editor.locator('[data-testid="video-embed-source"]'),
    ).toBeHidden();
    // Links to other files are still plain links.
    await expect(
      editor.locator('a[data-markdown-src="notes.md"]'),
    ).toBeVisible();

    // Every player loads its file, and the server lets it seek.
    for (let index = 0; index < 3; index += 1) {
      const src = await players.nth(index).getAttribute("src");
      expect(src).toContain("/api/files?");
      const whole = await page.request.get(src ?? "");
      expect(whole.status()).toBe(200);
      expect(whole.headers()["content-type"]).toBe("video/webm");
      const part = await page.request.get(src ?? "", {
        headers: { Range: "bytes=0-9" },
      });
      expect(part.status()).toBe(206);
      expect(part.headers()["content-range"]).toMatch(/^bytes 0-9\//);
    }

    if (webm) {
      await expect
        .poll(() =>
          players
            .first()
            .evaluate((video) => (video as HTMLVideoElement).readyState),
        )
        .toBeGreaterThanOrEqual(1);
      const duration = await players
        .first()
        .evaluate((video) => (video as HTMLVideoElement).duration);
      expect(duration).toBeGreaterThan(0);
    }

    // Edit elsewhere and save: the file keeps the original video text.
    await selectRichText(page, "Videos");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.type(" edited");
    await expect
      .poll(() => readProjectFile(projectDir, "review.md"))
      .toContain("edited");
    const saved = readProjectFile(projectDir, "review.md");
    expect(saved).toContain("![Embedded demo](clips/demo.webm)");
    expect(saved).toContain("[demo clip](clips/demo.webm)");
    expect(saved).toContain("[second one](./clips/other.webm)");
  });

  test("a comment on a video link is created, saved and shown", async ({
    page,
  }) => {
    writeProjectFile(projectDir, "clips/demo.webm", videoBytes);
    const filePath = writeProjectFile(
      projectDir,
      "comment.md",
      "# Comment\n\nWatch [demo clip](clips/demo.webm) please.\n",
    );

    await openMarkdownFile(page, filePath);
    await expect(
      page.locator('[data-testid="video-player-media"]'),
    ).toHaveCount(1);
    await selectRichText(page, "demo clip");
    await page.getByTestId("selection-menu-action-comment").click();
    await page
      .getByTestId("comment-rail-c1-editor")
      .fill("Second scene is off.");
    await page.getByTestId("comment-rail-c1-action-save").click();

    await expect
      .poll(() => readProjectFile(projectDir, "comment.md"))
      .toMatch(
        /\{==\[demo clip\]\((\.\/)?clips\/demo\.webm\)==\}\{>>Second scene is off\.<<\}/,
      );
    await expect(page.getByTestId("document-review-rail")).toContainText(
      "Second scene is off.",
    );
    await expect(
      page.locator('[data-testid="video-player-media"]'),
    ).toHaveCount(1);
  });

  test("a missing video leaves the link readable and does not crash", async ({
    page,
  }) => {
    const filePath = writeProjectFile(
      projectDir,
      "missing.md",
      "# Missing\n\nSee [gone](clips/gone.mp4) here.\n",
    );

    await openMarkdownFile(page, filePath);
    const editor = richTextEditor(page);
    await expect(
      editor.locator('a[data-markdown-src="clips/gone.mp4"]'),
    ).toBeVisible();
    await expect(editor).toContainText("See gone here.");
  });
});

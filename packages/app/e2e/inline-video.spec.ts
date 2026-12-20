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
import { makeHevcMov, makeWebm } from "./video-fixtures";

test.describe("inline video", () => {
  let projectDir: string;
  const webm = makeWebm({ width: 160, height: 90, seconds: 2 });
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
    // The embed form is its caption (text, no broken image).
    await expect(editor.locator("img")).toHaveCount(0); // selector-check-ignore
    await expect(
      editor.getByTestId("video-embed-caption").filter({
        hasText: "Embedded demo",
      }),
    ).toBeVisible();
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

  test("a comment on the embed form is created, survives a reload, takes a reply and resolves @smoke", async ({
    page,
  }) => {
    const original = [
      "# Embed comment",
      "",
      "![Embedded demo](clips/demo.webm)",
      "",
      "Tail paragraph.",
      "",
    ].join("\n");
    writeProjectFile(projectDir, "clips/demo.webm", videoBytes);
    const filePath = writeProjectFile(projectDir, "embed.md", original);

    await openMarkdownFile(page, filePath);
    const players = page.locator('[data-testid="video-player-media"]');
    await expect(players).toHaveCount(1);
    // Opening and viewing never rewrite the file.
    expect(readProjectFile(projectDir, "embed.md")).toBe(original);

    await selectRichText(page, "Embedded demo");
    await page.getByTestId("selection-menu-action-comment").click();
    await page.getByTestId("comment-rail-c1-editor").fill("Cut the intro.");
    await page.getByTestId("comment-rail-c1-action-save").click();

    await expect
      .poll(() => readProjectFile(projectDir, "embed.md"))
      .toMatch(
        /\{==!\[Embedded demo\]\((\.\/)?clips\/demo\.webm\)==\}\{>>Cut the intro\.<<\}/,
      );
    const commented = readProjectFile(projectDir, "embed.md");
    expect(commented).toContain("# Embed comment");
    expect(commented).toContain("Tail paragraph.");

    // Reload: the comment is still anchored on the caption, and the video
    // still plays inline.
    await page.reload();
    await expect(page.getByTestId("document-review-rail")).toContainText(
      "Cut the intro.",
    );
    await expect(
      richTextEditor(page).locator(".comment-anchor[data-comment-ids]", {
        hasText: "Embedded demo",
      }),
    ).toBeVisible();
    await expect(players).toHaveCount(1);
    expect(readProjectFile(projectDir, "embed.md")).toBe(commented);

    // Reply and resolve work on it like on any comment.
    await page
      .getByTestId("comment-rail-c1-action-reply")
      .evaluate((element) => (element as HTMLButtonElement).click());
    await page.getByTestId("comment-rail-c2-editor").fill("Done, trimmed.");
    await page
      .getByTestId("comment-rail-c2-action-save")
      .evaluate((element) => (element as HTMLButtonElement).click());
    await expect
      .poll(() => readProjectFile(projectDir, "embed.md"))
      .toContain("Done, trimmed.");
    await page.getByTestId("comment-rail-c1-action-resolve").click();
    await expect
      .poll(() => readProjectFile(projectDir, "embed.md"))
      .toContain('status="resolved"');
    await expect(
      page.getByTestId("comment-rail-c1-resolved-badge"),
    ).toBeVisible();

    await page.reload();
    await expect(
      page.getByTestId("comment-rail-c1-resolved-badge"),
    ).toBeVisible();
    await expect(players).toHaveCount(1);
    // Still exactly one embed in the file, written as it was.
    const saved = readProjectFile(projectDir, "embed.md");
    expect(saved.match(/!\[/g)).toHaveLength(1);
    expect(saved).toContain("Tail paragraph.");
  });

  test("a comment on part of an embed's caption keeps one embed after a reload", async ({
    page,
  }) => {
    writeProjectFile(projectDir, "clips/demo.webm", videoBytes);
    const filePath = writeProjectFile(
      projectDir,
      "partial.md",
      "# Partial\n\n![Second scene of the demo](clips/demo.webm)\n",
    );

    await openMarkdownFile(page, filePath);
    await selectRichText(page, "scene");
    await page.getByTestId("selection-menu-action-comment").click();
    await page.getByTestId("comment-rail-c1-editor").fill("Too dark.");
    await page.getByTestId("comment-rail-c1-action-save").click();

    await expect
      .poll(() => readProjectFile(projectDir, "partial.md"))
      .toMatch(
        /!\[Second \{==scene==\}\{>>Too dark\.<<\}\{[^}]*\} of the demo\]\((\.\/)?clips\/demo\.webm\)/,
      );
    await page.reload();
    await expect(
      page.locator('[data-testid="video-player-media"]'),
    ).toHaveCount(1);
    await expect(
      richTextEditor(page).locator(".comment-anchor[data-comment-ids]", {
        hasText: "scene",
      }),
    ).toBeVisible();
    await expect(page.getByTestId("document-review-rail")).toContainText(
      "Too dark.",
    );
  });

  test("videos inside a details block play, and viewing never rewrites the file @smoke", async ({
    page,
  }) => {
    const source = [
      "# Details",
      "",
      "<details>",
      "<summary>Recordings</summary>",
      "",
      "![Embedded in details](clips/demo.webm)",
      "",
      "A [linked one](clips/other.webm) here.",
      "",
      "</details>",
      "",
      "After.",
      "",
    ].join("\n");
    writeProjectFile(projectDir, "clips/demo.webm", videoBytes);
    writeProjectFile(projectDir, "clips/other.webm", videoBytes);
    const filePath = writeProjectFile(projectDir, "details.md", source);

    await openMarkdownFile(page, filePath);
    const block = page.getByTestId("raw-markdown-block");
    await block.locator("summary").click(); // selector-check-ignore
    const players = block.locator('[data-testid="video-player-media"]');
    await expect(players).toHaveCount(2);
    for (let index = 0; index < 2; index += 1) {
      const src = await players.nth(index).getAttribute("src");
      expect(src).toContain("/api/files?");
      const response = await page.request.get(src ?? "", {
        headers: { Range: "bytes=0-9" },
      });
      expect(response.status()).toBe(206);
    }
    if (webm) {
      await expect
        .poll(() =>
          players
            .first()
            .evaluate((video) => (video as HTMLVideoElement).readyState),
        )
        .toBeGreaterThanOrEqual(1);
    }

    // Edit elsewhere and save: the details block is written back as it was.
    await selectRichText(page, "After.");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.type(" edited");
    await expect
      .poll(() => readProjectFile(projectDir, "details.md"))
      .toContain("edited");
    // Everything before the edited paragraph, the details block included, is
    // byte for byte what was on disk.
    expect(readProjectFile(projectDir, "details.md")).toContain(
      source.slice(0, source.indexOf("After.")),
    );
  });

  test("shows several videos, in lists, tables and quotes, each with its own player", async ({
    page,
  }) => {
    writeProjectFile(projectDir, "a.webm", videoBytes);
    const source = [
      "# Many",
      "",
      "![One](a.webm)",
      "",
      "- item [two](a.webm)",
      "- ![three](a.webm)",
      "",
      "> quoted [four](a.webm)",
      "",
      "| name | clip |",
      "| --- | --- |",
      "| row | [five](a.webm) |",
      "",
      "Plain [six](a.webm) and [seven](a.webm).",
      "",
    ].join("\n");
    const filePath = writeProjectFile(projectDir, "many.md", source);

    await openMarkdownFile(page, filePath);
    const editor = richTextEditor(page);
    await expect(
      editor.locator('[data-testid="video-player-media"]'),
    ).toHaveCount(7);
    await expect(editor.locator('li [data-testid="video-player"]')).toHaveCount(
      2,
    );
    await expect(
      editor.locator('blockquote [data-testid="video-player"]'),
    ).toHaveCount(1);
    await expect(editor.locator('td [data-testid="video-player"]')).toHaveCount(
      1,
    );
    expect(readProjectFile(projectDir, "many.md")).toBe(source);
  });

  test("a missing file says so with a link, and a file the browser cannot play says that", async ({
    page,
  }) => {
    writeProjectFile(projectDir, "junk.mp4", Buffer.alloc(4096, 7));
    const hevc = makeHevcMov({ width: 64, height: 64, seconds: 1 });
    if (hevc) writeProjectFile(projectDir, "clips/hevc.mov", hevc);
    const filePath = writeProjectFile(
      projectDir,
      "broken.md",
      [
        "# Broken",
        "",
        "![Gone](clips/gone.mp4)",
        "",
        "See [junk](junk.mp4) and [hevc](clips/hevc.mov).",
        "",
      ].join("\n"),
    );

    await openMarkdownFile(page, filePath);
    const messages = richTextEditor(page).getByTestId("video-player-message");
    await expect(messages.first()).toContainText(
      "Video not found: clips/gone.mp4",
    );
    await expect(
      messages.first().getByTestId("video-player-message-link"),
    ).toHaveAttribute("href", /\/api\/files\?/);
    await expect(messages.nth(1)).toContainText(
      "This browser can't play this video",
    );
    await expect(
      messages.nth(1).getByTestId("video-player-message-link"),
    ).toHaveText("junk.mp4");
    if (hevc) {
      // Playwright's Chromium has no HEVC: a message, not a black box.
      await expect(messages.nth(2)).toContainText(
        "This browser can't play this video",
      );
      await expect(
        messages.nth(2).getByTestId("video-player-message-link"),
      ).toHaveText("clips/hevc.mov");
    }
    await expect(
      richTextEditor(page).locator('[data-testid="video-player-media"]'),
    ).toHaveCount(0);
  });

  test("the player keeps to the column, reserves 16:9 while loading, and keeps its ratio", async ({
    page,
  }) => {
    const wide = makeWebm({ width: 1600, height: 400, seconds: 1 });
    test.skip(!wide, "ffmpeg with libvpx is not installed");
    writeProjectFile(projectDir, "wide.webm", wide ?? Buffer.alloc(0));
    const filePath = writeProjectFile(
      projectDir,
      "size.md",
      "# Size\n\n![Wide](wide.webm)\n\nTail.\n",
    );
    // Hold the file back so the loading box can be measured.
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/api/files?*", async (route) => {
      await held;
      await route.continue();
    });

    await openMarkdownFile(page, filePath);
    const player = page.getByTestId("video-player");
    await expect(player).toHaveAttribute("data-state", "loading");
    const loading = await player.boundingBox();
    const column = await richTextEditor(page).boundingBox();
    expect(loading).not.toBeNull();
    expect(loading?.width ?? 0).toBeLessThanOrEqual(column?.width ?? 0);
    expect((loading?.width ?? 0) / (loading?.height ?? 1)).toBeCloseTo(
      16 / 9,
      1,
    );

    release();
    await expect(player).toHaveAttribute("data-state", "ready");
    const ready = await page.getByTestId("video-player-media").boundingBox();
    expect(ready?.width ?? 0).toBeLessThanOrEqual(column?.width ?? 0);
    expect((ready?.width ?? 0) / (ready?.height ?? 1)).toBeCloseTo(4, 0);
  });

  test("the first frame is shown without playing, and the player is reachable with Tab", async ({
    page,
  }) => {
    const clip = makeWebm({ width: 160, height: 90, seconds: 2 });
    test.skip(!clip, "ffmpeg with libvpx is not installed");
    writeProjectFile(projectDir, "clips/demo.webm", clip ?? Buffer.alloc(0));
    const filePath = writeProjectFile(
      projectDir,
      "keys.md",
      "# Keys\n\nBefore [demo](clips/demo.webm) after.\n",
    );

    await openMarkdownFile(page, filePath);
    const video = page.getByTestId("video-player-media");
    await expect
      .poll(() => video.evaluate((el) => (el as HTMLVideoElement).readyState))
      .toBeGreaterThanOrEqual(2);
    expect(await video.evaluate((el) => (el as HTMLVideoElement).paused)).toBe(
      true,
    );

    await selectRichText(page, "after.");
    await page.keyboard.press("ArrowRight");
    // The fold button of the heading comes first; the player is the next stop.
    for (let tabs = 0; tabs < 4; tabs += 1) {
      await page.keyboard.press("Tab");
      if (await video.evaluate((el) => el === document.activeElement)) break;
    }
    await expect(video).toBeFocused();
    await page.keyboard.press("Space");
    await expect
      .poll(() => video.evaluate((el) => (el as HTMLVideoElement).paused))
      .toBe(false);
  });

  test("editing the text around a playing video does not restart it", async ({
    page,
  }) => {
    const clip = makeWebm({ width: 160, height: 90, seconds: 8 });
    test.skip(!clip, "ffmpeg with libvpx is not installed");
    writeProjectFile(projectDir, "clips/demo.webm", clip ?? Buffer.alloc(0));
    const filePath = writeProjectFile(
      projectDir,
      "restart.md",
      "# Restart\n\n![Demo](clips/demo.webm)\n\nTail paragraph.\n",
    );

    await openMarkdownFile(page, filePath);
    const video = page.getByTestId("video-player-media");
    await expect
      .poll(() => video.evaluate((el) => (el as HTMLVideoElement).readyState))
      .toBeGreaterThanOrEqual(2);
    await video.evaluate(async (el) => {
      const media = el as HTMLVideoElement & { __same?: boolean };
      media.__same = true;
      media.muted = true;
      await media.play();
    });
    await expect
      .poll(() => video.evaluate((el) => (el as HTMLVideoElement).currentTime))
      .toBeGreaterThan(0.3);

    await selectRichText(page, "Tail paragraph.");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.type(" More text, typed while it plays.");
    await selectRichText(page, "Restart");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.type(" and a longer title");
    await expect
      .poll(() => readProjectFile(projectDir, "restart.md"))
      .toContain("typed while it plays");

    const state = await video.evaluate((el) => {
      const media = el as HTMLVideoElement & { __same?: boolean };
      return {
        same: media.__same === true,
        paused: media.paused,
        time: media.currentTime,
      };
    });
    expect(state.same).toBe(true);
    expect(state.paused).toBe(false);
    expect(state.time).toBeGreaterThan(0.3);
  });
});

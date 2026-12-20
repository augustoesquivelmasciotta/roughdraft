import { expect, type Page, test } from "@playwright/test";

/**
 * Real playback in a real browser: play() resolves and time advances, seeking
 * to the middle works (it needs the server's Range support), and fullscreen
 * is allowed. Nothing here is mocked.
 */
export async function expectRealPlayback(page: Page, index = 0) {
  const video = page.getByTestId("video-player-media").nth(index);
  await expect(page.getByTestId("video-player").nth(index)).toHaveAttribute(
    "data-state",
    "ready",
  );
  await expect(page.getByTestId("video-player-message")).toHaveCount(0);

  // play() resolves and the clock advances (muted, so no gesture is needed).
  const duration = await video.evaluate(async (el) => {
    const media = el as HTMLVideoElement;
    media.muted = true;
    await media.play();
    return media.duration;
  });
  expect(duration).toBeGreaterThan(1);
  await expect
    .poll(() => video.evaluate((el) => (el as HTMLVideoElement).currentTime))
    .toBeGreaterThan(0.2);

  // Seek to the middle: the browser asks the server for a byte range there.
  const rangeRequests: string[] = [];
  page.on("request", (request) => {
    const range = request.headers().range;
    if (range && request.url().includes("/api/files")) {
      rangeRequests.push(range);
    }
  });
  const middle = duration / 2;
  await video.evaluate((el, time) => {
    (el as HTMLVideoElement).currentTime = time;
  }, middle);
  await expect
    .poll(() => video.evaluate((el) => (el as HTMLVideoElement).currentTime))
    .toBeGreaterThanOrEqual(middle - 0.1);
  expect(
    await video.evaluate((el) => (el as HTMLVideoElement).error),
  ).toBeNull();

  // Fullscreen is not blocked by the page: nothing in its policy (no
  // sandboxing frame, no Permissions-Policy) forbids it, and the browser grants
  // it after a user gesture. The native button is hidden on purpose (our own
  // expand button replaces it, see inline-video-fullscreen.spec.ts), but the
  // API on the element still works.
  expect(await video.getAttribute("controlslist")).toBe("nofullscreen");
  expect(await page.evaluate(() => document.fullscreenEnabled)).toBe(true);
  await video.evaluate((el) => (el as HTMLVideoElement).pause());
  await video.click({ position: { x: 20, y: 20 } });
  const fullscreen = await video.evaluate(async (el) => {
    try {
      await (el as HTMLVideoElement).requestFullscreen();
      return "granted";
    } catch (error) {
      return String(error);
    }
  });
  if (fullscreen === "granted") {
    await expect
      .poll(() => page.evaluate(() => document.fullscreenElement?.tagName))
      .toBe("VIDEO");
    await page.evaluate(() => document.exitFullscreen());
  } else {
    // Some browsers refuse fullscreen to a driven window for every element
    // (Google Chrome under Playwright says "not granted"). Tell that apart from
    // something in our page: a plain element of the same page must be refused
    // the same way, or the video is at fault.
    const control = await page.evaluate(async () => {
      const probe = document.createElement("div");
      document.body.append(probe);
      try {
        await probe.requestFullscreen();
        return "granted";
      } catch (error) {
        return String(error);
      } finally {
        probe.remove();
      }
    });
    expect(control, `video: ${fullscreen}`).not.toBe("granted");
    test.info().annotations.push({
      type: "fullscreen",
      description: `The browser refuses fullscreen to every element of a driven window (${control}); the video is refused the same way, so nothing in the page blocks it.`,
    });
  }
  return rangeRequests;
}

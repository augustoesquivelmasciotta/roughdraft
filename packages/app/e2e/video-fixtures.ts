import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

interface ClipOptions {
  width?: number;
  height?: number;
  seconds?: number;
}

const generated = new Map<string, Buffer | null>();

/**
 * A real clip made with ffmpeg (a moving test pattern, so frames differ), or
 * `null` when ffmpeg or the encoder is not installed. Cached per process.
 */
function makeClip(
  extension: string,
  codecArgs: string[],
  { width = 320, height = 180, seconds = 3 }: ClipOptions = {},
): Buffer | null {
  const key = [extension, codecArgs.join(" "), width, height, seconds].join(
    "|",
  );
  if (generated.has(key)) return generated.get(key) ?? null;

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "roughdraft-clip-"));
  const out = path.join(dir, `clip.${extension}`);
  try {
    execFileSync(
      "ffmpeg",
      [
        ...["-loglevel", "error", "-f", "lavfi"],
        ...[
          "-i",
          `testsrc2=size=${width}x${height}:rate=25:duration=${seconds}`,
        ],
        ...["-pix_fmt", "yuv420p", ...codecArgs, out],
      ],
      { stdio: "ignore" },
    );
    const bytes = fs.readFileSync(out);
    generated.set(key, bytes);
    return bytes;
  } catch {
    generated.set(key, null);
    return null;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** VP8 in WebM: plays in Playwright's bundled Chromium. */
export function makeWebm(options?: ClipOptions) {
  return makeClip("webm", ["-c:v", "libvpx", "-b:v", "200k"], options);
}

/** H.264 in MP4 (faststart so it can seek and play at once): needs Chrome. */
export function makeH264Mp4(options?: ClipOptions) {
  return makeClip(
    "mp4",
    ["-c:v", "libx264", "-movflags", "+faststart"],
    options,
  );
}

/** HEVC in a QuickTime file: the bundled Chromium cannot decode it. */
export function makeHevcMov(options?: ClipOptions) {
  return makeClip(
    "mov",
    ["-c:v", "libx265", "-tag:v", "hvc1", "-movflags", "+faststart"],
    options,
  );
}

/** Where Google Chrome is installed, for the tests that need H.264. */
export function chromeIsInstalled(): boolean {
  return [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/opt/google/chrome/chrome",
    "/usr/bin/google-chrome",
  ].some((candidate) => fs.existsSync(candidate));
}

/**
 * Which markdown targets are videos, and how an embed is captioned. Pure
 * string helpers with no editor or DOM imports, so the markdown layer can use
 * them too.
 */

const videoMimeTypes: Record<string, string> = {
  mp4: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
};

function pathWithoutQueryAndHash(target: string): string {
  const cut = target.search(/[?#]/);
  return cut === -1 ? target : target.slice(0, cut);
}

/** The video MIME type for a path or URL by its extension, or `null`. */
export function videoMimeTypeForPath(target: string): string | null {
  const bare = pathWithoutQueryAndHash(target.trim());
  const extension = /\.([a-z0-9]+)$/i.exec(bare)?.[1]?.toLowerCase();
  return extension ? (videoMimeTypes[extension] ?? null) : null;
}

function isHttpUrl(target: string): boolean {
  return /^https?:\/\//i.test(target);
}

function hasOtherScheme(target: string): boolean {
  return /^[a-z][a-z0-9+.-]*:/i.test(target) && !isHttpUrl(target);
}

/**
 * Whether a markdown target (as written: `folder/demo.mp4`, `./demo.MOV?x=1`,
 * `https://host/a.webm`) is a video the player may load. Other schemes
 * (`file:`, `data:`, `javascript:`) never get a player.
 */
export function isPlayableVideoTarget(target: string | null | undefined) {
  if (!target) return false;
  const trimmed = target.trim();
  if (trimmed.startsWith("//") || hasOtherScheme(trimmed)) return false;
  return videoMimeTypeForPath(trimmed) !== null;
}

/** The file name of a target, decoded when possible: `a/b%20c.mp4` is `b c.mp4`. */
export function videoFileName(target: string): string {
  const bare = pathWithoutQueryAndHash(target.trim());
  const name = bare.slice(bare.lastIndexOf("/") + 1);
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

/**
 * Values of the `data-markdown-embed` attribute on the caption link that
 * stands for `![alt](video.mp4)`. `empty-alt` means the markdown had no alt
 * text and the caption is the file name, which is written back as no alt.
 */
export const EMBED_WITH_ALT = "alt";
export const EMBED_WITHOUT_ALT = "empty-alt";

// A GFM table has a header row followed by a delimiter row such as
// "| --- | :---: |". Code fences can show the same text, so they are skipped.
const TABLE_DELIMITER_ROW = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/;
const FENCE = /^\s*(```|~~~)/;

export function markdownHasTable(markdown: string): boolean {
  let inFence = false;
  let previousHasPipe = false;
  for (const line of markdown.split("\n")) {
    if (FENCE.test(line)) {
      inFence = !inFence;
      previousHasPipe = false;
      continue;
    }
    if (inFence) continue;
    if (previousHasPipe && TABLE_DELIMITER_ROW.test(line)) return true;
    previousHasPipe = line.includes("|");
  }
  return false;
}

// A markdown image is `![alt](target)`. Code fences can show the same text, so
// they are skipped, and so are video embeds, which draw a player instead.
const IMAGE_SYNTAX = /!\[[^\]]*\]\(\s*<?([^)\s>]+)/g;
const VIDEO_TARGET = /\.(mp4|mov|webm)([?#].*)?$/i;

export function markdownHasImage(markdown: string): boolean {
  let inFence = false;
  for (const line of markdown.split("\n")) {
    if (FENCE.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    for (const match of line.matchAll(IMAGE_SYNTAX)) {
      if (!VIDEO_TARGET.test(match[1] ?? "")) return true;
    }
  }
  return false;
}

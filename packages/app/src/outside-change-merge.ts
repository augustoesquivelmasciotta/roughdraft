/**
 * Three-way merge of the open page's draft with a version of the file that
 * changed on disk while the page was open (an agent's write, `roughdraft
 * reply`, another editor).
 *
 * The page shows outside changes only on the next reload, except agent
 * replies, which join the page at once (live-replies.ts). Until then every
 * save merges the draft onto what is on disk, so the save keeps the outside
 * change and the draft both.
 *
 * - `base`: the text the draft started from (what the page loaded or last
 *   saved from the editor).
 * - `ours`: the draft.
 * - `theirs`: what is on disk now.
 *
 * Line based. Changes to different lines merge; two insertions at the same
 * place keep both (disk's first); anything else touching the same lines is a
 * conflict, and the caller keeps the draft unsaved instead of guessing.
 */

export type OutsideChangeMergeResult =
  | { status: "merged"; markdown: string }
  | { status: "conflict" };

interface Hunk {
  /** Base range replaced, [baseStart, baseEnd). Empty for a pure insertion. */
  baseStart: number;
  baseEnd: number;
  lines: string[];
  side: "ours" | "theirs";
}

const ID_REFERENCE_PATTERNS = [
  /\{#([A-Za-z][A-Za-z0-9_-]*)\}/g,
  /\bid="([A-Za-z][A-Za-z0-9_-]*)"/g,
];

/** Ids of comments and suggestions referenced in the text. */
function collectReviewIds(markdown: string): Set<string> {
  const ids = new Set<string>();
  for (const pattern of ID_REFERENCE_PATTERNS) {
    for (const match of markdown.matchAll(pattern)) {
      if (match[1]) ids.add(match[1]);
    }
  }
  for (const match of markdown.matchAll(
    /^ {2}([A-Za-z][A-Za-z0-9_-]*):\s*$/gm,
  )) {
    if (match[1]) ids.add(match[1]);
  }
  return ids;
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function renameReviewId(markdown: string, from: string, to: string): string {
  const id = escapeRegExp(from);
  return markdown
    .replace(new RegExp(`\\{#${id}\\}`, "g"), `{#${to}}`)
    .replace(new RegExp(`\\b(id|re)="${id}"`, "g"), `$1="${to}"`)
    .replace(new RegExp(`^( {2})${id}:(\\s*)$`, "gm"), `$1${to}:$2`)
    .replace(
      new RegExp(`^(\\s+re:\\s*)(["']?)${id}\\2(\\s*)$`, "gm"),
      `$1$2${to}$2$3`,
    );
}

/** Renames several review ids at once, so ids can also trade places. */
export function renameReviewIds(
  markdown: string,
  renames: ReadonlyMap<string, string>,
): string {
  let renamed = markdown;
  // Through placeholders: `c2` to `c3` must not catch the `c3` that moves on.
  const placeholders = [...renames].map(
    ([from, to], index) => [from, `rdrename${index}x`, to] as const,
  );
  for (const [from, placeholder] of placeholders) {
    renamed = renameReviewId(renamed, from, placeholder);
  }
  for (const [, placeholder, to] of placeholders) {
    renamed = renameReviewId(renamed, placeholder, to);
  }
  return renamed;
}

export function nextFreeId(prefix: string, taken: Set<string>): string {
  let max = 0;
  for (const id of taken) {
    const match = id.match(/^([A-Za-z_-]*)(\d+)$/);
    if (!match || match[1] !== prefix) continue;
    max = Math.max(max, Number.parseInt(match[2] ?? "0", 10));
  }
  return `${prefix}${max + 1}`;
}

/**
 * The draft and the outside write can each add a comment with the same next
 * id (`c5`). The draft's ids are in the open editor, so the outside ones
 * move to free ids.
 */
function renameCollidingIds(base: string, ours: string, theirs: string) {
  const baseIds = collectReviewIds(base);
  const oursIds = collectReviewIds(ours);
  const theirsIds = collectReviewIds(theirs);
  const taken = new Set([...baseIds, ...oursIds, ...theirsIds]);
  let renamed = theirs;

  for (const id of theirsIds) {
    if (baseIds.has(id) || !oursIds.has(id)) continue;
    const prefix = id.match(/^([A-Za-z_-]*)\d+$/)?.[1] ?? `${id}-`;
    const freeId = nextFreeId(prefix, taken);
    taken.add(freeId);
    renamed = renameReviewId(renamed, id, freeId);
  }

  return renamed;
}

/** Longest-common-subsequence hunks turning `base` into `other`. */
function diffLines(
  base: string[],
  other: string[],
  side: Hunk["side"],
): Hunk[] {
  let prefix = 0;
  while (
    prefix < base.length &&
    prefix < other.length &&
    base[prefix] === other[prefix]
  ) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < base.length - prefix &&
    suffix < other.length - prefix &&
    base[base.length - 1 - suffix] === other[other.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const a = base.slice(prefix, base.length - suffix);
  const b = other.slice(prefix, other.length - suffix);
  const n = a.length;
  const m = b.length;
  // lengths[i][j]: LCS length of a[i..] and b[j..].
  const lengths = new Uint32Array((n + 1) * (m + 1));
  const width = m + 1;
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      lengths[i * width + j] =
        a[i] === b[j]
          ? (lengths[(i + 1) * width + j + 1] ?? 0) + 1
          : Math.max(
              lengths[(i + 1) * width + j] ?? 0,
              lengths[i * width + j + 1] ?? 0,
            );
    }
  }

  const hunks: Hunk[] = [];
  let open: Hunk | null = null;
  let i = 0;
  let j = 0;
  const closeOpen = () => {
    if (open) hunks.push(open);
    open = null;
  };
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) {
      closeOpen();
      i += 1;
      j += 1;
      continue;
    }
    if (!open) {
      open = {
        baseStart: prefix + i,
        baseEnd: prefix + i,
        lines: [],
        side,
      };
    }
    const current: Hunk = open;
    if (
      j < m &&
      (i >= n ||
        (lengths[i * width + j + 1] ?? 0) >=
          (lengths[(i + 1) * width + j] ?? 0))
    ) {
      current.lines.push(b[j] as string);
      j += 1;
    } else {
      i += 1;
      current.baseEnd = prefix + i;
    }
  }
  closeOpen();
  return hunks;
}

function hunksOverlap(left: Hunk, right: Hunk) {
  const leftEmpty = left.baseStart === left.baseEnd;
  const rightEmpty = right.baseStart === right.baseEnd;
  if (leftEmpty && rightEmpty) return left.baseStart === right.baseStart;
  if (leftEmpty) {
    return right.baseStart < left.baseStart && left.baseStart < right.baseEnd;
  }
  if (rightEmpty) {
    return left.baseStart < right.baseStart && right.baseStart < left.baseEnd;
  }
  return left.baseStart < right.baseEnd && right.baseStart < left.baseEnd;
}

function applySide(
  base: string[],
  start: number,
  end: number,
  hunks: Hunk[],
): string[] {
  const result: string[] = [];
  let cursor = start;
  for (const hunk of hunks) {
    result.push(...base.slice(cursor, hunk.baseStart), ...hunk.lines);
    cursor = hunk.baseEnd;
  }
  result.push(...base.slice(cursor, end));
  return result;
}

function sameLines(left: string[], right: string[]) {
  return (
    left.length === right.length &&
    left.every((line, index) => line === right[index])
  );
}

export function mergeOutsideChange(
  base: string,
  ours: string,
  theirs: string,
): OutsideChangeMergeResult {
  if (theirs === base || ours === theirs) {
    return { status: "merged", markdown: ours };
  }
  if (ours === base) return { status: "merged", markdown: theirs };

  const theirsRenamed = renameCollidingIds(base, ours, theirs);
  const baseLines = base.split("\n");
  const hunks = [
    ...diffLines(baseLines, ours.split("\n"), "ours"),
    ...diffLines(baseLines, theirsRenamed.split("\n"), "theirs"),
  ].sort(
    (left, right) =>
      left.baseStart - right.baseStart ||
      // An insertion goes before a change that starts at the same line.
      left.baseEnd - left.baseStart - (right.baseEnd - right.baseStart) ||
      (left.side === "theirs" ? -1 : 1),
  );

  const merged: string[] = [];
  let cursor = 0;
  let index = 0;
  while (index < hunks.length) {
    const group = [hunks[index] as Hunk];
    let groupEnd = (hunks[index] as Hunk).baseEnd;
    index += 1;
    while (
      index < hunks.length &&
      group.some((hunk) => hunksOverlap(hunk, hunks[index] as Hunk))
    ) {
      const next = hunks[index] as Hunk;
      group.push(next);
      groupEnd = Math.max(groupEnd, next.baseEnd);
      index += 1;
    }

    const groupStart = (group[0] as Hunk).baseStart;
    merged.push(...baseLines.slice(cursor, groupStart));
    cursor = groupEnd;

    const oursHunks = group.filter((hunk) => hunk.side === "ours");
    const theirsHunks = group.filter((hunk) => hunk.side === "theirs");
    const oursLines = applySide(baseLines, groupStart, groupEnd, oursHunks);
    const theirsLines = applySide(baseLines, groupStart, groupEnd, theirsHunks);

    if (oursHunks.length === 0) {
      merged.push(...theirsLines);
    } else if (theirsHunks.length === 0 || sameLines(oursLines, theirsLines)) {
      merged.push(...oursLines);
    } else if (groupStart === groupEnd) {
      // Both sides only added lines here: keep both, disk's first.
      merged.push(...theirsLines, ...oursLines);
    } else {
      return { status: "conflict" };
    }
  }
  merged.push(...baseLines.slice(cursor));

  const markdown = merged.join("\n");
  // A merge that loses a comment of either side (two endmatter blocks
  // created at once, say) is not a merge.
  const baseIds = collectReviewIds(base);
  const oursIds = collectReviewIds(ours);
  const theirsIds = collectReviewIds(theirsRenamed);
  const mergedIds = collectReviewIds(markdown);
  for (const id of [...oursIds, ...theirsIds]) {
    const removedBySide =
      baseIds.has(id) && (!oursIds.has(id) || !theirsIds.has(id));
    if (!removedBySide && !mergedIds.has(id)) return { status: "conflict" };
  }

  return { status: "merged", markdown };
}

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
 * Line based first. Changes to different lines merge; two insertions at the
 * same place keep both (disk's first). A Markdown paragraph or list item is one
 * long line, so lines both sides changed are merged again word by word: a
 * ticked box, a comment or a sentence does not collide with a rewrite
 * elsewhere in the line. Only changes to the same words are a conflict, and the
 * caller keeps the draft unsaved instead of guessing.
 *
 * With `prefer`, the user has chosen whose words win where both changed the
 * same ones. Everything else from both sides is kept, comments included, so
 * resolving a conflict never discards the rest of the other side's work.
 */
import {
  appendRoughdraftDocumentComment,
  appendRoughdraftReply,
  extractRoughdraftReviewIndex,
} from "../../rfm/src/index";
import { appendYamlEndmatter, splitYamlDocumentMetadata } from "./markdown";
import {
  type EndmatterEntry,
  parseReviewEndmatter,
  writeReviewEndmatter,
} from "./review-endmatter";

export type OutsideChangeMergeResult =
  | { status: "merged"; markdown: string }
  | { status: "conflict" };

export interface OutsideChangeMergeOptions {
  /** Whose words win where both sides changed the same ones. */
  prefer?: Hunk["side"];
}

/**
 * Within a line, two rewrites closer than this many unchanged words are one
 * conflict: merging them would interleave two versions of a sentence.
 */
const MIN_WORDS_BETWEEN_REWRITES = 2;
const WORD_TOKEN = /^[\p{L}\p{N}_]+$/u;
// A comment with its attributes, an attribute block and each delimiter are one
// token each,
// so a merge never splits them.
const TOKEN_PATTERN =
  /\{>>[\s\S]*?<<\}(?:\{[^{}\n]*\})?|\{(?:#|id=|by=)[^{}\n]*\}|\{==|==\}|\{\+\+|\+\+\}|\{--|--\}|\{~~|~~\}|~>|[\p{L}\p{N}_]+|[^\p{L}\p{N}_]/gu;
// Coarser: a whole marked stretch with its comment is one token, so two
// highlights that cross are settled whole instead of nesting.
const MARK_TOKEN_PATTERN =
  /(?:\{==[\s\S]*?==\}|\{\+\+[\s\S]*?\+\+\}|\{--[\s\S]*?--\}|\{~~[\s\S]*?~~\}|\{>>[\s\S]*?<<\})(?:\{>>[\s\S]*?<<\}|\{(?:#|id=|by=)[^{}\n]*\})*|[\p{L}\p{N}_]+|[^\p{L}\p{N}_]/gu;
const CRITIC_TOKEN_PATTERN = /\{(?:==|\+\+|--|~~|>>)|(?:==|\+\+|--|~~|<<)\}|~>/;
const TASK_MARKER_PATTERN = /^\s*(?:[-*+]|\d+[.)])\s+\[[ xX]\]/;
const PART_BOUNDARY_PATTERN = /[.!?]\s|\||\n/;
const CRITIC_DELIMITER_PATTERN = /\{(==|\+\+|--|~~|>>)|(==|\+\+|--|~~|<<)\}/g;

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

type ConflictResolver = (
  baseStart: number,
  baseEnd: number,
  ours: Hunk[],
  theirs: Hunk[],
) => string[] | null;

/**
 * Applies both sides' hunks to `base`. Hunks of the two sides that `touches`
 * joins are settled together. What both added at one spot stays, disk's first,
 * when `keepsBoth` allows it; `resolve` settles the other differences. Null
 * when `resolve` gives up.
 */
function mergeHunks(
  base: string[],
  ours: string[],
  theirs: string[],
  touches: (left: Hunk, right: Hunk) => boolean,
  keepsBoth: (added: string[]) => boolean,
  resolve: ConflictResolver,
): string[] | null {
  const hunks = [
    ...diffLines(base, ours, "ours"),
    ...diffLines(base, theirs, "theirs"),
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
      group.some((hunk) => touches(hunk, hunks[index] as Hunk))
    ) {
      const next = hunks[index] as Hunk;
      group.push(next);
      groupEnd = Math.max(groupEnd, next.baseEnd);
      index += 1;
    }

    const groupStart = (group[0] as Hunk).baseStart;
    merged.push(...base.slice(cursor, groupStart));
    cursor = groupEnd;

    const oursHunks = group.filter((hunk) => hunk.side === "ours");
    const theirsHunks = group.filter((hunk) => hunk.side === "theirs");
    const oursItems = applySide(base, groupStart, groupEnd, oursHunks);
    const theirsItems = applySide(base, groupStart, groupEnd, theirsHunks);

    if (oursHunks.length === 0) {
      merged.push(...theirsItems);
    } else if (theirsHunks.length === 0 || sameLines(oursItems, theirsItems)) {
      merged.push(...oursItems);
    } else if (
      groupStart === groupEnd &&
      keepsBoth([...theirsItems, ...oursItems])
    ) {
      merged.push(...theirsItems, ...oursItems);
    } else {
      const resolved = resolve(groupStart, groupEnd, oursHunks, theirsHunks);
      if (!resolved) return null;
      merged.push(...resolved);
    }
  }
  merged.push(...base.slice(cursor));
  return merged;
}

/** Every CriticMarkup opener closed before the next one opens. */
function hasWellFormedMarks(text: string): boolean {
  let open: string | null = null;
  for (const match of text.matchAll(CRITIC_DELIMITER_PATTERN)) {
    const [, opener, closer] = match;
    if (opener) {
      if (open) return false;
      open = opener === ">>" ? "<<" : opener;
    } else if (closer === open) {
      open = null;
    } else {
      return false;
    }
  }
  return !open;
}

/** Typed words, as opposed to a comment, a highlight or a suggestion. */
function addsPlainWords(hunk: Hunk) {
  return (
    hunk.lines.some((token) => WORD_TOKEN.test(token)) &&
    !hunk.lines.some((token) => CRITIC_TOKEN_PATTERN.test(token))
  );
}

/**
 * Whether two edits of one line belong to the same stretch of words. For one
 * side that makes them a single rewrite, so a phrase is never half taken; for
 * the two sides it makes them a conflict.
 */
function wordHunksTouch(base: string[], left: Hunk, right: Hunk): boolean {
  if (hunksOverlap(left, right)) return true;
  const leftAdds = left.baseStart === left.baseEnd;
  const rightAdds = right.baseStart === right.baseEnd;
  if (leftAdds && rightAdds) return false;
  const [first, second] =
    left.baseStart <= right.baseStart ? [left, right] : [right, left];
  // A task box and the text of its task are separate things.
  const marker = base.join("").match(TASK_MARKER_PATTERN)?.[0].length ?? 0;
  const startOf = (hunk: Hunk) => base.slice(0, hunk.baseStart).join("").length;
  if (startOf(first) < marker && startOf(second) >= marker) return false;

  const between = base.slice(first.baseEnd, second.baseStart);
  if (leftAdds || rightAdds) {
    // A comment or a highlight garbles nothing. Words one side typed right
    // against words the other rewrote would read as neither meant.
    return (
      left.side !== right.side &&
      addsPlainWords(leftAdds ? left : right) &&
      /^[ \t]*$/.test(between.join(""))
    );
  }
  // So are two sentences, two table cells and two lines.
  if (PART_BOUNDARY_PATTERN.test(between.join(""))) return false;
  return (
    between.filter((token) => WORD_TOKEN.test(token)).length <
    MIN_WORDS_BETWEEN_REWRITES
  );
}

/** Merges the lines both sides changed word by word. */
function mergeWithinLines(
  baseLines: string[],
  oursLines: string[],
  theirsLines: string[],
  prefer: Hunk["side"] | undefined,
): string[] | null {
  const [base, ours, theirs] = [baseLines, oursLines, theirsLines].map(
    (lines) => lines.join("\n"),
  ) as [string, string, string];
  const wellFormed = [base, ours, theirs].every(hasWellFormedMarks);

  const mergeTokens = (pattern: RegExp) => {
    const tokens = (text: string) => text.match(pattern) ?? [];
    const baseTokens = tokens(base);
    return mergeHunks(
      baseTokens,
      tokens(ours),
      tokens(theirs),
      (left, right) => wordHunksTouch(baseTokens, left, right),
      // Two comments can share a spot; two versions of some words cannot.
      (added) => added.every((token) => token.startsWith("{>>")),
      (start, end, oursHunks, theirsHunks) =>
        prefer
          ? applySide(
              baseTokens,
              start,
              end,
              prefer === "ours" ? oursHunks : theirsHunks,
            )
          : null,
    )?.join("");
  };
  // Two highlights over the same words would nest into broken marks.
  const broken = (text: string | undefined) =>
    text !== undefined && wellFormed && !hasWellFormedMarks(text);

  let merged = mergeTokens(TOKEN_PATTERN);
  if (broken(merged)) merged = mergeTokens(MARK_TOKEN_PATTERN);

  if (merged === undefined || broken(merged)) {
    if (!prefer) return null;
    return prefer === "ours" ? oursLines : theirsLines;
  }
  // One side deleted these lines: no empty line stays in their place.
  if (merged === "" && (!oursLines.length || !theirsLines.length)) return [];
  return merged.split("\n");
}

/** Comments of either side that neither side deleted and the merge left out. */
function lostComments(
  base: string,
  sides: readonly string[],
  markdown: string,
) {
  const items = (text: string) => extractRoughdraftReviewIndex(text).items;
  const kept = new Set(items(markdown).map((item) => item.id));
  const baseIds = new Set(items(base).map((item) => item.id));
  const sideItems = sides.map(items);
  const deleted = new Set(
    [...baseIds].filter((id) =>
      sideItems.some((list) => !list.some((item) => item.id === id)),
    ),
  );
  return sideItems.flat().filter((item) => {
    if (item.kind === "suggestion") return false;
    if (kept.has(item.id) || deleted.has(item.id)) return false;
    kept.add(item.id);
    return true;
  });
}

/**
 * A comment whose highlighted words lost to the other side stays, as a comment
 * on the document (or a reply in its thread, when the thread survived).
 */
function keepLostComments(
  base: string,
  sides: readonly string[],
  markdown: string,
): string {
  let result = markdown;
  for (const item of lostComments(base, sides, markdown)) {
    const options = {
      id: item.id,
      message: item.text,
      author: item.author ?? "user",
      at: item.createdAt ?? undefined,
    };
    const hasParent =
      item.parentId !== null &&
      extractRoughdraftReviewIndex(result).items.some(
        (other) => other.id === item.parentId,
      );
    result = hasParent
      ? appendRoughdraftReply(result, {
          ...options,
          parentId: item.parentId as string,
        })
      : appendRoughdraftDocumentComment(result, options);
  }
  return result;
}

/**
 * Three-way merge of review entries, field by field. Null when both sides
 * changed one field differently and nobody has chosen.
 */
function mergeEntries(
  base: Map<string, EndmatterEntry>,
  ours: Map<string, EndmatterEntry>,
  theirs: Map<string, EndmatterEntry>,
  prefer: Hunk["side"] | undefined,
): Map<string, EndmatterEntry> | null {
  const same = (left: unknown, right: unknown) =>
    JSON.stringify(left) === JSON.stringify(right);
  const merged = new Map<string, EndmatterEntry>();
  for (const id of new Set([...theirs.keys(), ...ours.keys()])) {
    const before = base.get(id);
    const own = ours.get(id);
    const other = theirs.get(id);
    if (!own || !other) {
      // One side added it; an entry the base had was deleted by the other.
      if (!before) merged.set(id, (own ?? other) as EndmatterEntry);
      continue;
    }
    const entry: EndmatterEntry = {};
    for (const field of new Set([...Object.keys(other), ...Object.keys(own)])) {
      let value = own[field];
      if (!same(own[field], other[field])) {
        if (same(own[field], before?.[field])) value = other[field];
        else if (!same(other[field], before?.[field])) {
          if (!prefer) return null;
          if (prefer === "theirs") value = other[field];
        }
      }
      if (value !== undefined) entry[field] = value;
    }
    merged.set(id, entry);
  }
  return merged;
}

interface DocumentParts {
  text: string;
  endmatter: string | null;
}

/** Merges two rewrites of the review metadata at the end of the file. */
function mergeEndmatter(
  base: string | null,
  ours: string | null,
  theirs: string | null,
  prefer: Hunk["side"] | undefined,
): { endmatter: string | null } | null {
  const [before, own, other] = [base, ours, theirs].map(parseReviewEndmatter);
  if (!before || !own || !other) return null;
  const comments = mergeEntries(
    new Map(before.commentEntries),
    new Map(own.commentEntries),
    new Map(other.commentEntries),
    prefer,
  );
  const suggestions = mergeEntries(
    new Map(before.suggestionEntries),
    new Map(own.suggestionEntries),
    new Map(other.suggestionEntries),
    prefer,
  );
  if (!comments || !suggestions) return null;

  const written = theirs ?? ours;
  const recorded = new Set(
    (theirs === null ? own : other).deleted.map((record) => record.id),
  );
  return {
    endmatter: writeReviewEndmatter(written, {
      comments,
      suggestions,
      appendDeleted: own.deleted.filter((record) => !recorded.has(record.id)),
    }),
  };
}

/** Line by line, then word by word where both sides changed a line. */
function mergeText(
  base: string,
  ours: string,
  theirs: string,
  prefer: Hunk["side"] | undefined,
): string | null {
  const baseLines = base.split("\n");
  const merged = mergeHunks(
    baseLines,
    ours.split("\n"),
    theirs.split("\n"),
    hunksOverlap,
    // Whole lines both sides added are two additions.
    () => true,
    (start, end, oursHunks, theirsHunks) =>
      mergeWithinLines(
        baseLines.slice(start, end),
        applySide(baseLines, start, end, oursHunks),
        applySide(baseLines, start, end, theirsHunks),
        prefer,
      ),
  );
  return merged?.join("\n") ?? null;
}

/**
 * The text and the review metadata after it, merged apart: by lines, an edit of
 * the last paragraph can land in the YAML, and two new blocks or entries come
 * out as YAML that drops one of them.
 */
function mergeDocument(
  base: string,
  ours: string,
  theirs: string,
  prefer: Hunk["side"] | undefined,
): string | null {
  const [before, own, other] = [base, ours, theirs].map((markdown) => {
    const { endmatter } = splitYamlDocumentMetadata(markdown);
    if (!endmatter) return { text: markdown, endmatter };
    const text = markdown.slice(0, -endmatter.length).replace(/\s*$/, "\n");
    return { text, endmatter };
  }) as [DocumentParts, DocumentParts, DocumentParts];
  const text = mergeText(before.text, own.text, other.text, prefer);
  if (text === null) return null;

  let endmatter = own.endmatter;
  if (own.endmatter === before.endmatter) endmatter = other.endmatter;
  else if (
    other.endmatter !== before.endmatter &&
    other.endmatter !== own.endmatter
  ) {
    const metadata = mergeEndmatter(
      before.endmatter,
      own.endmatter,
      other.endmatter,
      prefer,
    );
    if (!metadata) return null;
    endmatter = metadata.endmatter;
  }
  return appendYamlEndmatter(text, endmatter);
}

export function mergeOutsideChange(
  base: string,
  ours: string,
  theirs: string,
  { prefer }: OutsideChangeMergeOptions = {},
): OutsideChangeMergeResult {
  if (theirs === base || ours === theirs) {
    return { status: "merged", markdown: ours };
  }
  if (ours === base) return { status: "merged", markdown: theirs };

  const theirsRenamed = renameCollidingIds(base, ours, theirs);
  const markdown = mergeDocument(base, ours, theirsRenamed, prefer);
  if (markdown === null) return { status: "conflict" };

  if (prefer) {
    return {
      status: "merged",
      markdown: keepLostComments(base, [ours, theirsRenamed], markdown),
    };
  }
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

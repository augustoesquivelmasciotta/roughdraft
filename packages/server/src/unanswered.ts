import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  extractRoughdraftReviewIndex,
  type RfmReviewItem,
} from "@roughdraft/rfm";
import {
  PageRoundStore,
  type PageRoundView,
  resolvePageAnswerTimeoutMs,
} from "./page-rounds.js";
import { extractHtmlTitle } from "./tab-metadata.js";
import { tabDocumentKind } from "./tab-pages.js";
import {
  defaultStateDir,
  parseTaskItems,
  type RecordedTick,
  TickStore,
} from "./ticks.js";

/**
 * One reviewer entry that no agent has answered since: a comment, a reply, a
 * suggestion edit, or a box the reviewer ticked. Or an HTML page whose round
 * the reviewer has not finished.
 */
export interface UnansweredComment {
  path: string;
  /** For a tick, `tick:<short hash of the item text>`; for a page, `round:<n>`. */
  id: string;
  kind: "comment" | "reply" | "suggestion" | "tick" | "page";
  author: string | null;
  /** The `at=` of the comment; null when it has none. */
  at: string | null;
  /** Whole minutes since `at`; null when `at` is missing or unreadable. */
  ageMinutes: number | null;
  /** The text the thread is anchored to, shortened; for a tick, the item's text; for a page, its title. */
  anchor: string;
  /** The entry's own text, shortened; for a suggestion, the proposed text; for a page, its state and why it was not saved. */
  text: string;
}

/** Authors that count as the reviewer unless `--reviewer` says otherwise. */
export const DEFAULT_REVIEWERS = ["user"];

const EXCERPT_LENGTH = 80;
const SKIPPED_DIRECTORIES = new Set(["node_modules", ".git"]);

function excerpt(value: string | undefined | null): string {
  const flat = (value ?? "").replace(/\s+/g, " ").trim();
  return flat.length > EXCERPT_LENGTH
    ? `${flat.slice(0, EXCERPT_LENGTH - 1)}…`
    : flat;
}

function timeOf(item: RfmReviewItem): number | null {
  if (!item.createdAt) return null;
  const parsed = Date.parse(item.createdAt);
  return Number.isNaN(parsed) ? null : parsed;
}

/**
 * What in one document waits for an agent: comments, replies, suggestion edits
 * and ticked boxes. Only the reviewer is known: `by="user"` unless
 * `options.reviewers` says otherwise (names match ignoring case), and an entry
 * with no `by` counts as the reviewer. Every other author is an agent, whatever
 * the label (`AI`, `agent`, `claude`...).
 *
 * A thread that is not resolved is listed once, through its newest reviewer
 * entry (comment, reply or suggestion), and only when no agent entry comes
 * after it. A suggestion is the root of its thread like a comment is: it waits
 * until an agent replies to it (`re="s1"`) or it is resolved, accepted or
 * rejected. A reply that answers a later reply counts: `c1` (reviewer), `c2`
 * (agent, re c1), `c3` (reviewer, re c2) leaves only `c3` waiting. "After"
 * follows `at=` when both entries have one, and the order in the file
 * otherwise. Agent entries are never listed.
 *
 * A tick (`options.ticks`, recorded by the server when the browser saves)
 * waits while its item is still ticked in the file and no agent entry newer
 * than the tick sits in that item (its line plus the lines nested under it).
 * An item that is gone, unticked, or answered is not listed. Boxes ticked in
 * the file that were never recorded are not listed.
 */
export function findUnansweredComments(
  markdown: string,
  options: {
    path: string;
    now?: number;
    reviewers?: string[];
    ticks?: RecordedTick[];
  },
): UnansweredComment[] {
  const reviewerNames = new Set(
    (options.reviewers && options.reviewers.length > 0
      ? options.reviewers
      : DEFAULT_REVIEWERS
    ).map((name) => name.trim().toLowerCase()),
  );
  const isReviewer = (item: RfmReviewItem): boolean => {
    const author = item.author?.trim();
    return !author || reviewerNames.has(author.toLowerCase());
  };
  const now = options.now ?? Date.now();
  const items = extractRoughdraftReviewIndex(markdown).items;
  const byId = new Map(items.map((item) => [item.id, item]));
  const position = new Map(items.map((item, index) => [item.id, index]));

  const rootOf = (item: RfmReviewItem): RfmReviewItem => {
    let current = item;
    const seen = new Set<string>();
    while (current.parentId !== null && !seen.has(current.id)) {
      seen.add(current.id);
      const parent = byId.get(current.parentId);
      if (!parent) break;
      current = parent;
    }
    return current;
  };

  const isAfter = (later: RfmReviewItem, earlier: RfmReviewItem): boolean => {
    const laterTime = timeOf(later);
    const earlierTime = timeOf(earlier);
    if (laterTime !== null && earlierTime !== null) {
      if (laterTime !== earlierTime) return laterTime > earlierTime;
    }
    return (position.get(later.id) ?? 0) > (position.get(earlier.id) ?? 0);
  };

  const threads = new Map<string, RfmReviewItem[]>();
  for (const item of items) {
    const root = rootOf(item);
    const members = threads.get(root.id) ?? [];
    members.push(item);
    threads.set(root.id, members);
  }

  const waiting: Array<UnansweredComment & { line: number }> = [];
  for (const [rootId, members] of threads) {
    const root = byId.get(rootId);
    if (root?.status && CLOSED_STATUSES.has(root.status.toLowerCase()))
      continue;
    let newestReviewer: RfmReviewItem | null = null;
    for (const item of members) {
      if (!isReviewer(item)) continue;
      if (newestReviewer === null || isAfter(item, newestReviewer)) {
        newestReviewer = item;
      }
    }
    if (newestReviewer === null) continue;
    const newest = newestReviewer;
    if (members.some((item) => !isReviewer(item) && isAfter(item, newest))) {
      continue;
    }
    const at = timeOf(newest);
    const isSuggestion = newest.kind === "suggestion";
    waiting.push({
      path: options.path,
      id: newest.id,
      kind: newest.kind,
      author: newest.author,
      at: newest.createdAt,
      ageMinutes:
        at === null ? null : Math.max(0, Math.floor((now - at) / 60_000)),
      anchor: excerpt(
        isSuggestion
          ? (root?.originalText ?? root?.text)
          : (root?.anchorText ?? newest.anchorText),
      ),
      text: excerpt(
        isSuggestion
          ? (newest.replacementText ?? newest.text ?? newest.originalText)
          : newest.text,
      ),
      line: newest.line,
    });
  }

  for (const tick of options.ticks ?? []) {
    const waitingTick = tickWaiting(tick, markdown, items, isReviewer);
    if (!waitingTick) continue;
    const at = Date.parse(tick.at);
    waiting.push({
      path: options.path,
      id: `tick:${crypto.createHash("sha256").update(tick.itemText).digest("hex").slice(0, 8)}`,
      kind: "tick",
      author: "user",
      at: tick.at,
      ageMinutes: Number.isNaN(at)
        ? null
        : Math.max(0, Math.floor((now - at) / 60_000)),
      anchor: excerpt(tick.itemText),
      text: "Ticked this box",
      line: waitingTick.line,
    });
  }

  return waiting
    .sort((a, b) => a.line - b.line)
    .map(({ line: _line, ...entry }) => entry);
}

/** Statuses that close a thread: nothing in it waits any more. */
const CLOSED_STATUSES = new Set(["resolved", "accepted", "rejected"]);

/**
 * The item of a recorded tick when it still waits: still ticked in the file
 * and with no agent entry newer than the tick inside it. Null when the item is
 * gone, unticked, or answered.
 */
function tickWaiting(
  tick: RecordedTick,
  markdown: string,
  items: RfmReviewItem[],
  isReviewer: (item: RfmReviewItem) => boolean,
): { line: number } | null {
  const tickedAt = Date.parse(tick.at);
  const candidates = parseTaskItems(markdown).filter(
    (item) => item.checked && item.text === tick.itemText,
  );
  for (const candidate of candidates) {
    const answered = items.some((entry) => {
      if (isReviewer(entry)) return false;
      if (entry.line < candidate.line || entry.line > candidate.endLine) {
        return false;
      }
      const entryAt = entry.createdAt ? Date.parse(entry.createdAt) : NaN;
      // An agent entry with no readable time cannot be told from an old one;
      // the item's own lines are all that places it, so it counts as an answer.
      return Number.isNaN(entryAt) || Number.isNaN(tickedAt)
        ? true
        : entryAt > tickedAt;
    });
    if (!answered) return { line: candidate.line };
  }
  return null;
}

/** Every `.md` file under a directory, recursively; hidden directories and node_modules are skipped. */
export function listMarkdownFiles(directory: string): string[] {
  const found: string[] = [];
  const visit = (current: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (entry.name.startsWith(".") || SKIPPED_DIRECTORIES.has(entry.name)) {
          continue;
        }
        visit(full);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) {
        found.push(full);
      }
    }
  };
  visit(directory);
  return found;
}

/** The entry of a page still waiting for its reviewer; null when it is not. */
function pageWaiting(
  round: PageRoundView,
  targets: string[],
  now: number,
): UnansweredComment | null {
  if (round.state !== "open" && round.state !== "not-saved") return null;
  const wanted = targets.some((target) => {
    const base = path.resolve(target).normalize("NFC");
    const inside = path.relative(base, round.path);
    return (
      inside === "" || (!inside.startsWith("..") && !path.isAbsolute(inside))
    );
  });
  if (!wanted) return null;
  let title: string | null;
  try {
    title = extractHtmlTitle(fs.readFileSync(round.path, "utf8"));
  } catch {
    // The page is gone: nothing is left to finish.
    return null;
  }
  return {
    path: round.path,
    id: `round:${round.round}`,
    kind: "page",
    author: null,
    at: round.at,
    ageMinutes: Math.max(0, Math.floor((now - Date.parse(round.at)) / 60_000)),
    anchor: excerpt(title),
    text: excerpt(round.line ? `${round.state}: ${round.line}` : round.state),
  };
}

export interface ScanUnansweredResult {
  comments: UnansweredComment[];
  /** Paths that could not be read, with why; they do not stop the scan. */
  problems: string[];
}

/**
 * Reads the files and the recorded ticks straight from disk (no server) and
 * lists what waits for an agent. Files may be named directly or found inside directories.
 */
export function scanUnanswered(
  targets: string[],
  options: {
    now?: number;
    olderThanMinutes?: number;
    reviewers?: string[];
    /** Where the server keeps its state (`<dir>/ticks`); defaults to `~/.roughdraft/state`. */
    stateDir?: string;
  } = {},
): ScanUnansweredResult {
  const stateDir = options.stateDir ?? defaultStateDir();
  const tickStore = TickStore.forStateDir(stateDir);
  const problems: string[] = [];
  const files: string[] = [];
  for (const target of targets) {
    let stat: fs.Stats;
    try {
      stat = fs.statSync(target);
    } catch {
      problems.push(`Path not found: ${target}`);
      continue;
    }
    if (stat.isDirectory()) {
      files.push(...listMarkdownFiles(target));
    } else if (stat.isFile() && target.toLowerCase().endsWith(".md")) {
      files.push(target);
    } else if (!stat.isFile() || tabDocumentKind(target) !== "html") {
      problems.push(`Not a Markdown file, HTML page or directory: ${target}`);
    }
  }

  const comments: UnansweredComment[] = [];
  for (const file of [...new Set(files)]) {
    let markdown: string;
    try {
      markdown = fs.readFileSync(file, "utf8");
    } catch (error) {
      problems.push(
        `Could not read ${file}: ${error instanceof Error ? error.message : String(error)}`,
      );
      continue;
    }
    for (const comment of findUnansweredComments(markdown, {
      path: file,
      now: options.now,
      reviewers: options.reviewers,
      ticks: tickStore.read(file),
    })) {
      if (
        options.olderThanMinutes !== undefined &&
        (comment.ageMinutes === null ||
          comment.ageMinutes < options.olderThanMinutes)
      ) {
        continue;
      }
      comments.push(comment);
    }
  }
  const now = options.now ?? Date.now();
  const pages = new PageRoundStore(stateDir, {
    answerTimeoutMs: resolvePageAnswerTimeoutMs(),
    now: () => now,
  });
  for (const round of pages.list()) {
    const waiting = pageWaiting(round, targets, now);
    if (waiting && (waiting.ageMinutes ?? 0) >= (options.olderThanMinutes ?? 0))
      comments.push(waiting);
  }
  return { comments, problems };
}

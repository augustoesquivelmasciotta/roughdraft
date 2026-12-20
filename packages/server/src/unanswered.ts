import fs from "node:fs";
import path from "node:path";
import {
  extractRoughdraftReviewIndex,
  type RfmReviewItem,
} from "@roughdraft/rfm";

/** One reviewer comment (or reply) that no agent has answered since. */
export interface UnansweredComment {
  path: string;
  id: string;
  kind: "comment" | "reply";
  author: string | null;
  /** The `at=` of the comment; null when it has none. */
  at: string | null;
  /** Whole minutes since `at`; null when `at` is missing or unreadable. */
  ageMinutes: number | null;
  /** The text the thread is anchored to, shortened. */
  anchor: string;
  /** The comment's own text, shortened. */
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
 * The comments in one document that wait for an agent. Only the reviewer is
 * known: `by="user"` unless `options.reviewers` says otherwise (names match
 * ignoring case), and a comment with no `by` counts as the reviewer. Every
 * other author is an agent, whatever the label (`AI`, `agent`, `claude`...).
 * A thread that is not resolved is listed once, through its newest reviewer
 * entry (comment or reply), and only when no agent entry (comment or reply)
 * comes after it. A reply that answers a later reply counts: `c1` (reviewer),
 * `c2` (agent, re c1), `c3` (reviewer, re c2) leaves only `c3` waiting.
 * "After" follows `at=` when both entries have one, and the order in the file
 * otherwise. Agent entries are never listed. Suggestions are not comments.
 */
export function findUnansweredComments(
  markdown: string,
  options: { path: string; now?: number; reviewers?: string[] },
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
    if (item.kind !== "comment" && item.kind !== "reply") continue;
    const root = rootOf(item);
    const members = threads.get(root.id) ?? [];
    members.push(item);
    threads.set(root.id, members);
  }

  const waiting: UnansweredComment[] = [];
  for (const [rootId, members] of threads) {
    const root = byId.get(rootId);
    if (root?.status === "resolved") continue;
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
    waiting.push({
      path: options.path,
      id: newest.id,
      kind: newest.kind as "comment" | "reply",
      author: newest.author,
      at: newest.createdAt,
      ageMinutes:
        at === null ? null : Math.max(0, Math.floor((now - at) / 60_000)),
      anchor: excerpt(root?.anchorText ?? newest.anchorText),
      text: excerpt(newest.text),
    });
  }
  return waiting.sort(
    (a, b) => (position.get(a.id) ?? 0) - (position.get(b.id) ?? 0),
  );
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

export interface ScanUnansweredResult {
  comments: UnansweredComment[];
  /** Paths that could not be read, with why; they do not stop the scan. */
  problems: string[];
}

/**
 * Reads the files straight from disk (no server) and lists the comments that
 * wait for an agent. Files may be named directly or found inside directories.
 */
export function scanUnanswered(
  targets: string[],
  options: {
    now?: number;
    olderThanMinutes?: number;
    reviewers?: string[];
  } = {},
): ScanUnansweredResult {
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
    } else {
      problems.push(`Not a Markdown file or directory: ${target}`);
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
  return { comments, problems };
}

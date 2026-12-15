/**
 * Agent replies written outside the page (`roughdraft reply`, the MCP
 * `roughdraft_reply_to_comment` tool) join the open page's review rail at
 * once. Everything else an outside write changes waits for a reload.
 *
 * A reply shown this way also becomes part of the page's own text: the merge
 * base and the draft both get it, so a save neither drops it nor writes it
 * twice.
 */
import {
  appendRoughdraftReply,
  extractRoughdraftReviewIndex,
  type RfmReviewItem,
} from "../../rfm/src/index";
import { splitYamlDocumentMetadata } from "./markdown";
import { nextFreeId, renameReviewIds } from "./outside-change-merge";
import {
  type DeletedCommentRecord,
  parseReviewEndmatter,
} from "./review-endmatter";

export interface LiveReply {
  /** The id in the page, which differs from the file's when the page had it. */
  id: string;
  parentId: string;
  body: string;
  author: string;
  at: string;
}

export interface OutsideReplies {
  /** The file's text, with its ids moved out of the way of the page's. */
  disk: string;
  /** Agent replies the page did not have, to existing threads. */
  replies: LiveReply[];
}

function isSameItem(known: RfmReviewItem, found: RfmReviewItem) {
  return (
    known.createdAt !== null &&
    known.createdAt === found.createdAt &&
    known.author === found.author &&
    known.text === found.text
  );
}

/**
 * Splits what is on disk into what the page already has and what is new.
 * `known` are the page's own texts (what it loaded or saved, and its draft);
 * `takenIds` are ids the editor holds that no text carries yet, such as a
 * comment still being typed.
 */
export function findOutsideReplies({
  disk,
  known,
  takenIds,
}: {
  disk: string;
  known: readonly string[];
  takenIds: Iterable<string>;
}): OutsideReplies {
  const knownItems = known.flatMap(
    (markdown) => extractRoughdraftReviewIndex(markdown).items,
  );
  const diskItems = extractRoughdraftReviewIndex(disk).items;
  const taken = new Set([...takenIds, ...knownItems.map((item) => item.id)]);
  const allIds = new Set([...taken, ...diskItems.map((item) => item.id)]);

  // The page id of every item on disk, by its id in the file.
  const pageIds = new Map<string, string>();
  const claimed = new Set<string>();
  const claim = (
    matches: (candidate: RfmReviewItem, item: RfmReviewItem) => boolean,
  ) => {
    for (const item of diskItems) {
      if (pageIds.has(item.id)) continue;
      const match = knownItems.find(
        (candidate) => !claimed.has(candidate.id) && matches(candidate, item),
      );
      if (!match) continue;
      claimed.add(match.id);
      pageIds.set(item.id, match.id);
    }
  };
  // Untouched items first, then ones the page had to move to another id,
  // then ones whose text was edited.
  claim(
    (candidate, item) =>
      candidate.id === item.id &&
      candidate.createdAt === item.createdAt &&
      candidate.text === item.text,
  );
  claim(isSameItem);
  claim(
    (candidate, item) =>
      candidate.id === item.id && candidate.createdAt === item.createdAt,
  );
  // Oldest first, the order they were written in: a reply to a new reply
  // follows it, and grafting them gives the file's own order.
  const newItems = diskItems
    .filter((item) => !pageIds.has(item.id))
    .sort((left, right) =>
      (left.createdAt ?? "").localeCompare(right.createdAt ?? ""),
    );

  const assigned = new Set(pageIds.values());
  for (const item of newItems) {
    if (item.kind === "suggestion") continue;
    let id = item.id;
    if (taken.has(id) || assigned.has(id)) {
      id = nextFreeId(id.match(/^([A-Za-z_-]*)\d+$/)?.[1] ?? "c", allIds);
      allIds.add(id);
    }
    assigned.add(id);
    pageIds.set(item.id, id);
  }

  const renames = new Map(
    [...pageIds].filter(([fileId, pageId]) => fileId !== pageId),
  );

  // Threads the page shows: a reply to one of them can be shown too.
  const threadIds = new Set(
    diskItems.filter((item) => !newItems.includes(item)).map((item) => item.id),
  );
  const replies: LiveReply[] = [];
  for (const item of newItems) {
    const { parentId, createdAt, author } = item;
    if (item.kind !== "reply" || !parentId || !createdAt || !author) continue;
    if (author.trim().toLowerCase() !== "ai") continue;
    if (!threadIds.has(parentId)) continue;

    threadIds.add(item.id);
    replies.push({
      id: pageIds.get(item.id) ?? item.id,
      parentId: pageIds.get(parentId) ?? parentId,
      body: item.text,
      author,
      at: createdAt,
    });
  }

  return { disk: renameReviewIds(disk, renames), replies };
}

/** The replies the text still holds: the reviewer may have deleted some. */
export function repliesStillIn(
  markdown: string,
  replies: readonly LiveReply[],
): LiveReply[] {
  if (replies.length === 0) return [];
  const ids = new Set(
    extractRoughdraftReviewIndex(markdown).items.map((item) => item.id),
  );
  return replies.filter((reply) => ids.has(reply.id));
}

function deletedComments(markdown: string): DeletedCommentRecord[] {
  return parseReviewEndmatter(splitYamlDocumentMetadata(markdown).endmatter)
    .deleted;
}

/**
 * The text with these replies added, the way `roughdraft reply` writes them.
 * A reply already there, one the reviewer deleted, or one whose thread is
 * gone is left out.
 */
export function graftReplies(
  markdown: string,
  replies: readonly LiveReply[],
): string {
  let result = markdown;
  for (const reply of replies) {
    const ids = new Set(
      extractRoughdraftReviewIndex(result).items.map((item) => item.id),
    );
    if (ids.has(reply.id) || !ids.has(reply.parentId)) continue;
    if (deletedComments(result).some((record) => record.id === reply.id)) {
      continue;
    }

    try {
      result = appendRoughdraftReply(result, {
        id: reply.id,
        parentId: reply.parentId,
        message: reply.body,
        author: reply.author,
        at: reply.at,
      });
    } catch (error) {
      // A reply the format cannot take back shows after a reload instead.
      console.error("Failed to add an outside reply:", error);
    }
  }
  return result;
}

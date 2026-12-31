import { extractRoughdraftReviewIndex } from "../../rfm/src/index";
import { applyPendingReviewDecisionsToCriticMarkdown } from "./critic-markup";

/** The author the page writes on what its reader does. */
const READER = "user";

/**
 * The reader's own suggestions in `shown` that can go into the text. One with
 * no author is somebody else's: the page always signs. One with comments waits
 * while they would be lost with it: until the reader has seen every one of
 * them (`lastSeen`, the document before this load) and the last is not a
 * question of theirs.
 */
export function findOwnSettledSuggestions(
  shown: string,
  lastSeen: string,
): string[] {
  const { items } = extractRoughdraftReviewIndex(shown);
  const own = items.filter(
    (item) =>
      item.kind === "suggestion" &&
      item.author?.trim().toLowerCase() === READER,
  );
  if (own.length === 0) return [];

  const seenIds = new Set(
    extractRoughdraftReviewIndex(lastSeen).items.map((item) => item.id),
  );
  return own
    .filter((suggestion) => {
      const inThread = new Set([suggestion.id]);
      for (let size = 0; size !== inThread.size; ) {
        size = inThread.size;
        for (const item of items) {
          if (item.parentId && inThread.has(item.parentId)) {
            inThread.add(item.id);
          }
        }
      }
      const comments = items.filter(
        (item) => item.id !== suggestion.id && inThread.has(item.id),
      );
      const last = comments.at(-1);
      return (
        !last ||
        (last.author?.trim().toLowerCase() !== READER &&
          comments.every((comment) => seenIds.has(comment.id)))
      );
    })
    .map((suggestion) => suggestion.id);
}

/** `markdown` as it was before these suggestions were made. */
export function withoutSuggestions(markdown: string, ids: string[]): string {
  return applyPendingReviewDecisionsToCriticMarkdown(markdown, {
    changeDecisions: ids.map((changeId) => ({ changeId, action: "reject" })),
  });
}

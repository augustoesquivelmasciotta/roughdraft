import { DocumentStateStore } from "./document-state-store.js";

interface ReviewRoundSnapshot {
  content: string;
  startedAt: string;
}

/**
 * The document as it was when the current review round started: when it was
 * first opened in a review, or right after the last `review.completed`,
 * whichever is later. What "Descartar cambios" goes back to.
 */
export class ReviewRoundStore {
  private readonly store: DocumentStateStore<ReviewRoundSnapshot>;

  constructor(dir: string) {
    this.store = new DocumentStateStore(dir, ({ content, startedAt }) =>
      typeof content === "string" && typeof startedAt === "string"
        ? { content, startedAt }
        : null,
    );
  }

  /** The snapshot, taking `currentContent` as the round start when none exists. */
  ensure(documentPath: string, currentContent: string): ReviewRoundSnapshot {
    return this.get(documentPath) ?? this.reset(documentPath, currentContent);
  }

  get(documentPath: string): ReviewRoundSnapshot | null {
    return this.store.get(documentPath);
  }

  /** Starts a new round from `content`. */
  reset(documentPath: string, content: string): ReviewRoundSnapshot {
    return this.store.set(documentPath, {
      content,
      startedAt: new Date().toISOString(),
    });
  }
}

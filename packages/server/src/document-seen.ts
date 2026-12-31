import { diffRoughdraftDocuments } from "@roughdraft/rfm";
import { DocumentStateStore } from "./document-state-store.js";

export interface DocumentSeen {
  /** The document as the reader last saw it: what the next load compares with. */
  content: string;
  /** What the load they last saw was compared with: its colors, still on screen. */
  colored: string;
  seenAt: string;
}

/**
 * The document as the reader last saw it on the page. Only the page writes it,
 * once a load was really in view (and with each of the reader's own saves), or
 * `roughdraft seen --mark`; reading a document never does.
 */
export class DocumentSeenStore {
  private readonly store: DocumentStateStore<DocumentSeen>;

  constructor(dir: string) {
    this.store = new DocumentStateStore(dir, ({ content, colored, seenAt }) =>
      typeof content === "string" &&
      typeof colored === "string" &&
      typeof seenAt === "string"
        ? { content, colored, seenAt }
        : null,
    );
  }

  /** What was seen; a document nobody has seen yet starts from `first`. */
  ensure(
    documentPath: string,
    first: { content: string; startedAt: string },
  ): DocumentSeen {
    return (
      this.store.get(documentPath) ??
      this.store.set(documentPath, {
        content: first.content,
        colored: first.content,
        seenAt: first.startedAt,
      })
    );
  }

  /** `colored` defaults to `content`: seen, with nothing left to color. */
  mark(documentPath: string, content: string, colored = content): DocumentSeen {
    return this.store.set(documentPath, {
      content,
      colored,
      seenAt: new Date().toISOString(),
    });
  }
}

/**
 * What the page colors `current` against: what was last seen, or, when that is
 * `current` itself, what the load on screen was compared with.
 */
export function pageBaseline(seen: DocumentSeen, current: string): string {
  const unseen = diffRoughdraftDocuments(seen.content, current);
  return unseen.summary.total > 0 ? seen.content : seen.colored;
}

/** The `seen` field of a request body, or null when there is none. */
export function readSeenUpdate(
  value: unknown,
): { content: string; colored?: string } | null {
  if (!value || typeof value !== "object") return null;
  const { content, colored } = value as Record<string, unknown>;
  if (typeof content !== "string") return null;
  return typeof colored === "string" ? { content, colored } : { content };
}

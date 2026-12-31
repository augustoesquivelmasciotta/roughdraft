import path from "node:path";
import { diffRoughdraftDocuments } from "@roughdraft/rfm";
import { DocumentStateStore } from "./document-state-store.js";

/** One block of the document the reader changed on the page. */
export interface HandEdit {
  kind: "added" | "changed" | "removed";
  /** The block before they touched it; "" when they added it. */
  oldText: string;
  /** The block as they left it; "" when they removed it. */
  newText: string;
  /** ISO time of the last save that changed it. */
  at: string;
  /** The review round it was made in; Done Reviewing closes a round. */
  round: number;
}

interface HandEditRecord {
  /** The round running now. */
  round: number;
  edits: HandEdit[];
}

const MAX_EDITS = 500;

/**
 * What the reader changed by hand on the page, one record per document. Their
 * edits are plain text in the file, with no mark that says whose they are:
 * this is how an agent tells them from its own.
 *
 * A pending suggestion is not in the text yet, so it counts once accepted.
 */
export class HandEditStore {
  private readonly store: DocumentStateStore<HandEditRecord>;

  constructor(stateDir: string) {
    this.store = new DocumentStateStore(
      path.join(stateDir, "hand-edits"),
      ({ round, edits }) =>
        typeof round === "number" && Array.isArray(edits)
          ? { round, edits: edits as HandEdit[] }
          : null,
    );
  }

  /** Takes in one save of the page: `previous` was on disk, `next` replaced it. */
  recordSave(documentPath: string, previous: string, next: string): void {
    const { changes } = diffRoughdraftDocuments(previous, next);
    if (changes.length === 0) return;

    const record = this.read(documentPath);
    const at = new Date().toISOString();
    const edits = [...record.edits];
    for (const { oldText, newText } of changes) {
      // The page saves as they type: a block they keep working on stays one
      // edit, from the text before the first save to the text now.
      const earlier = oldText
        ? edits
            .map((edit) => (edit.round === record.round ? edit.newText : null))
            .lastIndexOf(oldText)
        : -1;
      const before =
        earlier < 0
          ? oldText
          : (edits.splice(earlier, 1)[0] as HandEdit).oldText;
      if (before === newText) continue;
      edits.push({
        kind: !before ? "added" : !newText ? "removed" : "changed",
        oldText: before,
        newText,
        at,
        round: record.round,
      });
    }
    this.store.set(documentPath, {
      round: record.round,
      edits: edits.slice(-MAX_EDITS),
    });
  }

  /**
   * The edits of the round running now and of the last one before it that had
   * any, oldest first; `all` for every one kept.
   */
  list(documentPath: string, { all = false } = {}): HandEdit[] {
    const { round, edits } = this.read(documentPath);
    return all ? edits : edits.filter((edit) => edit.round >= round - 1);
  }

  /** Done Reviewing: closes the round and returns its edits. */
  endRound(documentPath: string): HandEdit[] {
    const { round, edits } = this.read(documentPath);
    const ofRound = edits.filter((edit) => edit.round === round);
    // A round with no edits stays open, so a second Done Reviewing does not
    // push the last edits out of what `list` returns.
    if (ofRound.length > 0) {
      this.store.set(documentPath, { round: round + 1, edits });
    }
    return ofRound;
  }

  /** The reader discarded what changed in the round running now. */
  discardRound(documentPath: string): void {
    const { round, edits } = this.read(documentPath);
    this.store.set(documentPath, {
      round,
      edits: edits.filter((edit) => edit.round !== round),
    });
  }

  private read(documentPath: string): HandEditRecord {
    return this.store.get(documentPath) ?? { round: 1, edits: [] };
  }
}

/** The user's own edits of a document, from the server that has it. */
export async function fetchHandEdits(
  fetchImpl: typeof fetch,
  serverUrl: string,
  documentPath: string,
  all: boolean,
): Promise<HandEdit[]> {
  const url = new URL("/api/hand-edits", serverUrl);
  url.searchParams.set("projectPath", path.dirname(documentPath));
  url.searchParams.set("path", path.basename(documentPath));
  if (all) url.searchParams.set("all", "true");
  const response = await fetchImpl(url, {
    signal: AbortSignal.timeout(30_000),
  });
  // An older server answers any unknown address with the page itself.
  const payload = (await response.json().catch(() => null)) as {
    edits?: HandEdit[];
  } | null;
  if (!response.ok || !Array.isArray(payload?.edits)) {
    throw new Error(
      `The server could not list the user's edits (${response.status}). An older server may still be running: \`roughdraft stop\`, then try again.`,
    );
  }
  return payload.edits;
}

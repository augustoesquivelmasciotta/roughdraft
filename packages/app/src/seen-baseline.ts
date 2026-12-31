import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  isAutomatedBrowser,
  recordLoad,
  recordLoadSeen,
  whenLoadSeen,
} from "./load-in-view";
import { mergeOutsideChange } from "./outside-change-merge";
import { withoutSuggestions } from "./own-suggestions";
import type { DocumentBaseline, SeenUpdate, StorageBackend } from "./storage";

interface LoadedDocument {
  backend: StorageBackend;
  path: string;
  /** The text this load shows, before the reader types. */
  shown: string;
  /** The document as the reader had last seen it before this load. */
  lastSeen: string;
  /** What this load's colors compare with; `lastSeen`, but for a kept reload. */
  colored: string;
  label: string;
  /** The reader reloaded the page, rather than the page taking in new text. */
  reload: boolean;
  /** This load was in view: the reader has seen `shown`. */
  seen: boolean;
}

/** `text` with what the reader typed on `shown` (now `draft`) added to it. */
function withReaderEdits(text: string, shown: string, draft: string): string {
  if (text === shown) return draft;
  if (draft === shown) return text;
  // Where both changed the same words, `text` wins: the edit may then show as
  // new, and an outside change never hides behind it.
  const merged = mergeOutsideChange(shown, draft, text, { prefer: "theirs" });
  return merged.status === "merged" ? merged.markdown : text;
}

function seenUpdate(load: LoadedDocument, draft: string): SeenUpdate {
  return {
    content: load.seen
      ? draft
      : withReaderEdits(load.lastSeen, load.shown, draft),
    colored: withReaderEdits(load.colored, load.shown, draft),
  };
}

/**
 * Keeps, on the server, the document as the reader last saw it, and gives the
 * page what to color this load against: what they had seen before it.
 *
 * A load counts as seen only once its colors were on the page and the page was
 * in view (`load-in-view.ts`). The reader's own edits go into what they have
 * seen with each save, so they never come back as new.
 *
 * `takeInOwnSuggestions` runs once a reload was seen, puts the reader's own
 * suggestions into the text and returns their ids.
 */
export function useSeenBaseline(
  getDraft: () => string | null,
  takeInOwnSuggestions: (shown: string, lastSeen: string) => string[],
) {
  const loadRef = useRef<LoadedDocument | null>(null);
  const beginRef = useRef(0);
  const stopWaitingRef = useRef<(() => void) | null>(null);
  const [baseline, setBaseline] = useState<DocumentBaseline | null>(null);

  const stopWaiting = useCallback(() => {
    stopWaitingRef.current?.();
    stopWaitingRef.current = null;
  }, []);
  useEffect(() => stopWaiting, [stopWaiting]);

  const showColored = useCallback((load: LoadedDocument) => {
    setBaseline((current) =>
      current?.content === load.colored && current.label === load.label
        ? current
        : { source: "last-seen", label: load.label, content: load.colored },
    );
  }, []);

  /** The page now shows `shown`, read from disk. */
  const begin = useCallback(
    async (
      backend: StorageBackend,
      path: string,
      shown: string,
      { pageLoad = false }: { pageLoad?: boolean } = {},
    ) => {
      stopWaiting();
      loadRef.current = null;
      beginRef.current += 1;
      const turn = beginRef.current;
      if (!backend.getDocumentSeen) return;

      const keepColors = pageLoad && recordLoad(path).keepColors;
      const reload = pageLoad && !keepColors;
      try {
        const stored = await backend.getDocumentSeen(path);
        if (turn !== beginRef.current) return;
        const load: LoadedDocument = {
          backend,
          path,
          shown,
          lastSeen: stored.content,
          colored: keepColors ? stored.colored : stored.content,
          label: `last seen (${stored.seenAt})`,
          reload,
          seen: false,
        };
        loadRef.current = load;
        // A new object even for the same text: the page has to report again
        // that these colors are on it.
        setBaseline({
          source: "last-seen",
          label: load.label,
          content: load.colored,
        });
      } catch (error) {
        console.error("Failed to read what was last seen:", error);
        if (turn === beginRef.current) setBaseline(null);
      }
    },
    [stopWaiting],
  );

  /** The colors of this load are on the page. */
  const handleColorsShown = useCallback(() => {
    const load = loadRef.current;
    if (!load || load.seen || stopWaitingRef.current) return;
    stopWaitingRef.current = whenLoadSeen(() => {
      stopWaitingRef.current = null;
      if (loadRef.current !== load) return;
      load.seen = true;
      recordLoadSeen(load.path);
      if (load.reload) {
        const taken = takeInOwnSuggestions(
          getDraft() ?? load.shown,
          load.lastSeen,
        );
        if (taken.length > 0) {
          // The marks and the text that replaced them are one edit of theirs:
          // compared without the marks, it does not come up as new.
          load.shown = withoutSuggestions(load.shown, taken);
          load.lastSeen = withoutSuggestions(load.lastSeen, taken);
          load.colored = withoutSuggestions(load.colored, taken);
        }
      }
      load.backend
        .markDocumentSeen?.(
          load.path,
          seenUpdate(load, getDraft() ?? load.shown),
        )
        .catch((error) => {
          // Not told: the next load colors these changes again.
          console.error("Failed to mark the document as seen:", error);
        });
    });
  }, [getDraft, takeInOwnSuggestions]);

  /** What to send along with a save of `draft`. */
  const updateForSave = useCallback((draft: string): SeenUpdate | undefined => {
    const load = loadRef.current;
    // What an agent's browser writes is not the reader's own edit.
    return load && !isAutomatedBrowser() ? seenUpdate(load, draft) : undefined;
  }, []);

  /** What the reader has seen once they press Done Reviewing on `draft`. */
  const seenWhenDone = useCallback((draft: string): string => {
    const load = loadRef.current;
    return load && isAutomatedBrowser() ? load.lastSeen : draft;
  }, []);

  /** A save of `draft` went through: the page stops coloring those edits. */
  const handleSaved = useCallback(
    (update: SeenUpdate | undefined) => {
      const load = loadRef.current;
      if (load && update) showColored({ ...load, colored: update.colored });
    },
    [showColored],
  );

  return useMemo(
    () => ({
      baseline,
      begin,
      handleColorsShown,
      updateForSave,
      seenWhenDone,
      handleSaved,
    }),
    [
      baseline,
      begin,
      handleColorsShown,
      updateForSave,
      seenWhenDone,
      handleSaved,
    ],
  );
}

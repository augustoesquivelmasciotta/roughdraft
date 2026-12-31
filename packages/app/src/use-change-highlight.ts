import type { Editor } from "@tiptap/core";
import { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { useCallback, useEffect, useState } from "react";
import { criticMarkdownToEditorState } from "./critic-markup";
import {
  baselineTextsFromDoc,
  getChangeHighlightState,
  jumpToChange,
  setChangeBaseline,
  setChangesVisible,
} from "./editor-change-highlight";
import type { DocumentBaseline, StorageBackend } from "./storage";

export interface ChangeHighlightView {
  /** How many changes the colors mark. */
  count: number;
  /** The change last jumped to (0-based), or null. */
  currentIndex: number | null;
  /** Whether the colors are showing. */
  visible: boolean;
  /** What the document is compared against, for a tooltip. */
  baselineLabel: string;
}

const EMPTY_VIEW: ChangeHighlightView = {
  count: 0,
  currentIndex: null,
  visible: true,
  baselineLabel: "",
};

/**
 * Hands the baseline the document is compared against to the editor's
 * highlight plugin and mirrors the plugin's count and state for the toolbar.
 * The baseline is `seenBaseline`, unless the page was asked for one (`since`:
 * "last-review", a file path or a git ref), which is fetched here and again
 * when `refreshKey` changes (a delivered review starts a new round).
 * `onShown` runs each time a baseline's colors are on the page.
 */
export function useChangeHighlight({
  editor,
  backend,
  path,
  since,
  seenBaseline,
  refreshKey,
  onShown,
}: {
  editor: Editor | null;
  backend: StorageBackend | null | undefined;
  path: string | null;
  since: string | null;
  seenBaseline: DocumentBaseline | null;
  refreshKey?: string | null;
  onShown?: () => void;
}) {
  const [view, setView] = useState<ChangeHighlightView>(EMPTY_VIEW);
  const [requested, setRequested] = useState<DocumentBaseline | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: refreshKey only re-runs the fetch
  useEffect(() => {
    if (!since || !backend?.getDocumentBaseline || !path) {
      setRequested(null);
      return;
    }
    let cancelled = false;
    void backend
      .getDocumentBaseline(path, since)
      .catch((error) => {
        console.error("Failed to load the baseline for changes:", error);
        return null;
      })
      .then((next) => {
        if (!cancelled) setRequested(next);
      });
    return () => {
      cancelled = true;
    };
  }, [backend, path, since, refreshKey]);

  const baseline = since ? requested : seenBaseline;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new load reports its colors even when the requested baseline is the same
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    if (!baseline) {
      setChangeBaseline(editor, null);
      return;
    }
    const parsed = criticMarkdownToEditorState(baseline.content);
    const doc = ProseMirrorNode.fromJSON(editor.schema, parsed.doc);
    setChangeBaseline(editor, baselineTextsFromDoc(doc));
    onShown?.();
  }, [editor, baseline, seenBaseline, onShown]);

  useEffect(() => {
    if (!editor) {
      setView(EMPTY_VIEW);
      return;
    }
    const sync = () => {
      const state = getChangeHighlightState(editor);
      if (!state) return;
      setView((current) =>
        current.count === state.changes.length &&
        current.currentIndex === state.currentIndex &&
        current.visible === state.visible
          ? current
          : {
              ...current,
              count: state.changes.length,
              currentIndex: state.currentIndex,
              visible: state.visible,
            },
      );
    };
    sync();
    editor.on("transaction", sync);
    return () => {
      editor.off("transaction", sync);
    };
  }, [editor]);

  const toggleVisible = useCallback(() => {
    if (!editor) return;
    const state = getChangeHighlightState(editor);
    setChangesVisible(editor, !(state?.visible ?? true));
  }, [editor]);
  const next = useCallback(() => {
    if (editor) jumpToChange(editor, 1);
  }, [editor]);
  const previous = useCallback(() => {
    if (editor) jumpToChange(editor, -1);
  }, [editor]);

  return {
    view: { ...view, baselineLabel: baseline?.label ?? "" },
    toggleVisible,
    next,
    previous,
  };
}

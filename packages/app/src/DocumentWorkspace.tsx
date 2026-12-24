import type { Editor } from "@tiptap/core";
import {
  AlertTriangle,
  Check,
  CheckCheck,
  ChevronDown,
  CodeXml,
  Copy,
  Eye,
  Loader2,
  MessageSquarePlus,
  PencilLine,
  RefreshCcw,
  Undo2,
  Upload,
  Users,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DocumentEditorViewMode } from "./app-navigation";
import { ChangeHighlightControls } from "./ChangeHighlightControls";
import { getNavigatorPlatform, isApplePlatform } from "./comment-shortcuts";
import { RemoteSessionBanner } from "./components/RemoteSessionBanner";
import { Button } from "./components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "./components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectItemText,
  SelectTrigger,
} from "./components/ui/select";
import { Textarea } from "./components/ui/textarea";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "./components/ui/tooltip";
import {
  criticMarkdownHasReviewRail,
  criticMarkdownToRenderedHtml,
} from "./critic-markup";
import { cn } from "./lib/utils";
import {
  type DocumentInteractionMode,
  type DocumentSaveController,
  type DocumentSaveState,
  PageCard,
} from "./PageCard";
import { RobotsHighFiveToy } from "./RobotsHighFiveToy";
import {
  REVIEW_CLOSE_DELAY_MS,
  REVIEW_DONE_LABEL,
  REVIEW_FINISH_BUTTON_CLASS,
} from "./review-finish";
import { readLastHandoffAt, writeLastHandoffAt } from "./review-navigation";
import {
  type CompleteReviewOptions,
  type Page,
  REVIEW_HANDOFF_TIMEOUT_MS,
  type StorageBackend,
} from "./storage";
import {
  getTabPathFromLocation,
  isEmbeddedInTabWindow,
  postToTabWindow,
  REVIEW_DELIVERED_MESSAGE,
  TAB_STATE_MESSAGE,
} from "./tab-protocol";
import { useChangeHighlight } from "./use-change-highlight";
import { useReviewLayoutShiftAnimation } from "./useReviewLayoutShiftAnimation";
import { markdownHasImage, markdownHasTable } from "./wide-layout";

type DiskChangeState = "clean" | "changed" | "conflict" | "paused";
type ReviewHandoffState =
  | "idle"
  | "notifying"
  | "notified"
  | "undelivered"
  | "error";
type ReviewWatchLoss = "none" | "unreachable" | "no-watcher";
type FileCopyAction = "path" | "filename" | "markdown" | "rich-text";
const FILE_COPY_PREVIEW_MAX_LENGTH = 34;
const REVIEW_WATCH_STATUS_INTERVAL_MS = 1500;
// A server restart drops the watcher for the few seconds the agent's command
// takes to reconnect; the notice waits out that gap before naming a loss.
const REVIEW_WATCH_LOSS_POLLS = 4;

const reviewWatchLossCopy: Record<
  Exclude<ReviewWatchLoss, "none">,
  { title: string; body: string }
> = {
  unreachable: {
    title: "Roughdraft server unreachable",
    body: "Your edits stay in this tab. It reconnects on its own once the server is back.",
  },
  "no-watcher": {
    title: "Agent disconnected",
    body: "After a server restart the agent's command reconnects on its own within seconds. If it does not, run roughdraft open on this file again.",
  },
};
const reviewCompleteTitles = [
  "Great work!",
  "Nice one!",
  "Well done!",
  "All set!",
  "Review complete!",
  "That’ll do!",
  "Lovely stuff!",
  "Job done!",
  "Done and dusted!",
  "Nailed it!",
  "Good stuff!",
  "Sorted!",
  "Cracking work!",
  "Top work!",
  "Brilliant!",
  "Ace!",
  "Spot on!",
  "Beauty!",
  "Too easy!",
  "Good on ya!",
  "You’re golden!",
  "That’s the ticket!",
  "And that’s that!",
  "Wrapped!",
  "In the bag!",
  "Shipshape!",
  "Right as rain!",
] as const;
type ReviewCompleteTitle = (typeof reviewCompleteTitles)[number];

function buildReviewHandoffCopyMessage(documentPath: string) {
  return `I am done reviewing this file: ${documentPath}`;
}

function getRandomReviewCompleteTitle(random: () => number = Math.random) {
  const index = Math.floor(random() * reviewCompleteTitles.length);
  return reviewCompleteTitles[Math.min(index, reviewCompleteTitles.length - 1)];
}

function getRandomReviewCompleteTitleExcept(
  currentTitle: ReviewCompleteTitle,
  random: () => number = Math.random,
): ReviewCompleteTitle {
  const otherTitles = reviewCompleteTitles.filter(
    (title) => title !== currentTitle,
  );
  if (otherTitles.length === 0) return currentTitle;

  const index = Math.floor(random() * otherTitles.length);
  return otherTitles[Math.min(index, otherTitles.length - 1)];
}

const documentInteractionModeOptions = [
  { value: "editing", label: "Editing", Icon: PencilLine },
  { value: "suggesting", label: "Suggesting", Icon: MessageSquarePlus },
  { value: "viewing", label: "Viewing", Icon: Eye },
] satisfies {
  value: DocumentInteractionMode;
  label: string;
  Icon: typeof Eye;
}[];

const conflictNoticeCopy: Record<
  Exclude<DiskChangeState, "clean">,
  {
    title: string;
    body: string;
  }
> = {
  changed: {
    title: "File changed on disk",
    body: "Roughdraft found a newer version of this file on disk. Reload to use that version, or overwrite it with your current draft.",
  },
  conflict: {
    title: "Save conflict",
    body: "This file changed on disk while you have unsaved edits. Autosave is paused so your draft will not overwrite those changes. Reload from disk or keep your edit: the choice only covers the words you both changed.",
  },
  paused: {
    title: "Autosave paused",
    body: "Keep editing locally. When you are ready, reload from disk or keep your edit: the choice only covers the words you both changed.",
  },
};

const fileCopyMenuOptions = [
  { action: "path", label: "Path" },
  { action: "filename", label: "Filename" },
  { action: "markdown", label: "Markdown" },
  { action: "rich-text", label: "Rich text" },
] satisfies {
  action: FileCopyAction;
  label: string;
}[];

function formatFileCopyPreview(value: string) {
  const normalized = value.replace(/\s+/g, " ").trim();
  if (normalized.length <= FILE_COPY_PREVIEW_MAX_LENGTH) return normalized;
  return `${normalized.slice(0, FILE_COPY_PREVIEW_MAX_LENGTH - 1)}...`;
}

async function writePlainTextToClipboard(text: string) {
  await navigator.clipboard.writeText(text);
}

function markdownToPlainText(markdown: string) {
  const template = document.createElement("template");
  template.innerHTML = markdownToCleanRichHtml(markdown);
  return (template.content.textContent ?? "").trimEnd();
}

function unwrapElement(element: HTMLElement) {
  element.replaceWith(...element.childNodes);
}

function markdownToCleanRichHtml(markdown: string) {
  const template = document.createElement("template");
  template.innerHTML = criticMarkdownToRenderedHtml(markdown).html;

  for (const element of Array.from(
    template.content.querySelectorAll<HTMLElement>(
      "[data-comment-anchorless='true']",
    ),
  )) {
    element.remove();
  }

  for (const element of Array.from(
    template.content.querySelectorAll<HTMLElement>("[data-comment-ids]"),
  )) {
    unwrapElement(element);
  }

  for (const element of Array.from(
    template.content.querySelectorAll<HTMLElement>(
      "[data-critic-change-kind='addition'], [data-critic-change-kind='substitution-new']",
    ),
  )) {
    element.remove();
  }

  for (const element of Array.from(
    template.content.querySelectorAll<HTMLElement>("[data-critic-change-kind]"),
  )) {
    unwrapElement(element);
  }

  return template.innerHTML;
}

async function writeRichTextToClipboard(markdown: string) {
  const clipboardWithRichText = navigator.clipboard as Clipboard & {
    write?: Clipboard["write"];
  };
  const html = markdownToCleanRichHtml(markdown);
  const plainText = markdownToPlainText(markdown);

  if (clipboardWithRichText.write && typeof ClipboardItem !== "undefined") {
    await clipboardWithRichText.write([
      new ClipboardItem({
        "text/html": new Blob([html], { type: "text/html" }),
        "text/plain": new Blob([plainText], { type: "text/plain" }),
      }),
    ]);
    return;
  }

  await writePlainTextToClipboard(plainText);
}

function getSaveStatusViewModel(
  saveState: DocumentSaveState,
  diskChangeState: DiskChangeState,
) {
  if (diskChangeState === "conflict") {
    return {
      label: "Save conflict",
      ariaLabel: "Save conflict",
      tone: "warning" as const,
      Icon: AlertTriangle,
    };
  }

  if (diskChangeState === "changed") {
    return {
      label: "File changed on disk",
      ariaLabel: "File changed on disk",
      tone: "warning" as const,
      Icon: AlertTriangle,
    };
  }

  if (diskChangeState === "paused") {
    return {
      label: "Autosave paused",
      ariaLabel: "Autosave paused",
      tone: "warning" as const,
      Icon: AlertTriangle,
    };
  }

  if (saveState === "saving") {
    return {
      label: "Saving",
      ariaLabel: "Saving",
      tone: "neutral" as const,
      Icon: Loader2,
    };
  }

  if (saveState === "error") {
    return {
      label: "Save failed",
      ariaLabel: "Save failed",
      tone: "danger" as const,
      Icon: AlertTriangle,
    };
  }

  if (saveState === "unsaved") {
    return {
      label: "Unsaved changes",
      ariaLabel: "Unsaved changes",
      tone: "neutral" as const,
      Icon: Loader2,
    };
  }

  return {
    label: "Saved",
    ariaLabel: "Saved",
    tone: "success" as const,
    Icon: Check,
  };
}

export function DocumentSaveStatusIndicator({
  saveState,
  diskChangeState,
}: {
  saveState: DocumentSaveState;
  diskChangeState: DiskChangeState;
}) {
  const saveStatus = getSaveStatusViewModel(saveState, diskChangeState);
  const SaveStatusIcon = saveStatus.Icon;

  return (
    <span
      data-testid="document-save-status"
      role="status"
      aria-label={saveStatus.ariaLabel}
      className={cn(
        "inline-flex size-7 shrink-0 items-center justify-center text-stone-400 dark:text-stone-500",
        saveStatus.tone === "warning" && "text-amber-600 dark:text-amber-400",
        saveStatus.tone === "danger" && "text-red-600 dark:text-red-400",
      )}
    >
      <SaveStatusIcon
        data-testid="document-save-status-icon"
        className={cn(
          "size-3.5 shrink-0",
          (saveStatus.label === "Saving" ||
            saveStatus.label === "Unsaved changes") &&
            "animate-spin",
          saveStatus.label === "Saved" && "document-save-status-saved",
        )}
        aria-hidden="true"
      />
    </span>
  );
}

export function getReloadShortcutLabel(platform?: string | null) {
  return isApplePlatform(platform) ? "⌘R" : "Ctrl+R";
}

/**
 * A quiet line beside the save status: the file changed outside the page and
 * a reload shows it. Nothing on the page moves until then.
 */
export function DocumentChangedOutsideNotice() {
  const shortcut = getReloadShortcutLabel(getNavigatorPlatform());
  return (
    <button
      type="button"
      data-testid="document-changed-outside-notice"
      title={`The file changed outside this page. ${shortcut} loads it; your edits are kept.`}
      onClick={() => window.location.reload()}
      className="rounded px-1 text-xs text-stone-400 transition-colors hover:text-stone-600 dark:text-stone-500 dark:hover:text-stone-300"
    >
      Changed · {shortcut} to load
    </button>
  );
}

export function isReviewHandoffDisabled({
  saveState,
  documentDiskChangeState,
  reviewHandoffState,
}: {
  saveState: DocumentSaveState;
  documentDiskChangeState: DiskChangeState;
  reviewHandoffState: ReviewHandoffState;
}) {
  // Transient save states ("saving"/"unsaved") intentionally do NOT disable the
  // button. Disabling on them dims the whole control on every keystroke while
  // autosave debounces. Instead the button stays enabled and flushes the
  // pending save on click, so the agent still receives the latest content.
  return (
    saveState === "error" ||
    reviewHandoffState !== "idle" ||
    documentDiskChangeState !== "clean"
  );
}

interface ShortcutKeyEventLike {
  key: string;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
}

/** ⌘D on macOS, Ctrl+D elsewhere: the "I'm done" shortcut. */
export function isReviewHandoffShortcut(
  event: ShortcutKeyEventLike,
  platform?: string | null,
) {
  if (event.key.toLowerCase() !== "d" || event.altKey || event.shiftKey) {
    return false;
  }

  return isApplePlatform(platform)
    ? event.metaKey && !event.ctrlKey
    : event.ctrlKey && !event.metaKey;
}

export function getReviewHandoffShortcutLabel(platform?: string | null) {
  return isApplePlatform(platform) ? "⌘D" : "Ctrl+D";
}

/** ⌘/Ctrl+Enter submits a comment box, as in the anchored comments. */
export function isCommentSubmitShortcut(event: {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
}) {
  return (
    (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "enter"
  );
}

export function getReviewHandoffButtonLabel({
  reviewHandoffState,
  documentChangedSinceOpen,
}: {
  reviewHandoffState: ReviewHandoffState;
  documentChangedSinceOpen: boolean;
}) {
  return reviewHandoffState === "notifying"
    ? "Sending"
    : reviewHandoffState === "notified"
      ? "Sent"
      : reviewHandoffState === "error" || reviewHandoffState === "undelivered"
        ? "Not sent"
        : documentChangedSinceOpen
          ? REVIEW_DONE_LABEL
          : "Approve";
}

export function shouldLatchDocumentChangedSinceOpen({
  isDirty,
  documentChangeTrackingReady,
}: {
  isDirty: boolean;
  documentChangeTrackingReady: boolean;
}) {
  return isDirty && documentChangeTrackingReady;
}

/**
 * A second `roughdraft open` from another session reused this tab (it
 * already showed the same document) and the session label changed.
 */
export interface DocumentReopenedNotice {
  previousLabel: string | null;
  sessionLabel: string | null;
}

interface DocumentWorkspaceProps {
  documentPage: Page | null;
  activeDocumentPath: string | null;
  documentCopyPath: string | null;
  documentFilenameLabel: string;
  /** The session label of the `roughdraft open` that opened this tab. */
  documentSessionLabel?: string | null;
  /** The path and label line under the header; off in the preview. */
  showDocumentLocation?: boolean;
  documentReopenedNotice?: DocumentReopenedNotice | null;
  onDismissDocumentReopenedNotice?: () => void;
  documentEditorViewMode: DocumentEditorViewMode;
  onDocumentEditorViewModeChange: (mode: DocumentEditorViewMode) => void;
  onSaveDocument: (id: string, content: string) => Promise<void>;
  onDocumentSaveStateChange: (state: DocumentSaveState) => void;
  onDocumentDirtyStateChange: (isDirty: boolean) => void;
  onDocumentLocalContentChange: (markdown: string) => void;
  documentDiskChangeState: DiskChangeState;
  /**
   * The file changed outside the page (an agent, another editor). The page
   * keeps showing what it has; a reload shows the new version.
   */
  documentChangedOutside?: boolean;
  /** Hands the editor's save controller up, for outside replies. */
  onSaveControllerChange?: (controller: DocumentSaveController | null) => void;
  /** The rich-text rail can take outside replies (again). */
  onRepliesViewReady?: () => void;
  /** The mode to start in; suggesting when the document has none saved. */
  initialInteractionMode?: DocumentInteractionMode | null;
  /** The reviewer picked a mode. */
  onInteractionModeChange?: (mode: DocumentInteractionMode) => void;
  documentForceResetKey: string | null;
  onReloadDocumentFromDisk: () => void | Promise<void>;
  onKeepEditingWithoutAutosave: () => void;
  onOverwriteDocumentOnDisk: () => void | Promise<void>;
  onCompleteReview: (
    options?: CompleteReviewOptions,
  ) => Promise<{ delivered: boolean }>;
  /** Throws the reviewer's changes of this round away. Absent in the preview. */
  /** Resolves false when nothing was discarded. */
  onDiscardReviewChanges?: () => unknown;
  /**
   * Whether a delivered Done Reviewing closes the window (or tells the tab
   * window to close the tab). Off in the preview, which has nothing to close.
   */
  closeOnDelivered?: boolean;
  /**
   * What to color changes against: a file path or git ref; null for the last
   * review (the `since` URL param).
   */
  changesSince?: string | null;
  backend: StorageBackend | null;
}

const DISCARD_CONFIRM_MS = 4000;

export function DocumentWorkspace({
  documentPage,
  activeDocumentPath,
  documentCopyPath,
  documentFilenameLabel,
  documentSessionLabel = null,
  showDocumentLocation = true,
  documentReopenedNotice = null,
  onDismissDocumentReopenedNotice,
  documentEditorViewMode,
  onDocumentEditorViewModeChange,
  onSaveDocument,
  onDocumentSaveStateChange,
  onDocumentDirtyStateChange,
  onDocumentLocalContentChange,
  documentDiskChangeState,
  documentChangedOutside = false,
  onSaveControllerChange,
  onRepliesViewReady,
  initialInteractionMode = null,
  onInteractionModeChange,
  documentForceResetKey,
  onReloadDocumentFromDisk,
  onKeepEditingWithoutAutosave,
  onOverwriteDocumentOnDisk,
  onCompleteReview,
  onDiscardReviewChanges,
  closeOnDelivered = true,
  changesSince = null,
  backend,
}: DocumentWorkspaceProps) {
  const [documentInteractionMode, setDocumentInteractionMode] =
    useState<DocumentInteractionMode>(initialInteractionMode ?? "suggesting");
  const [saveState, setSaveState] = useState<DocumentSaveState>("saved");
  const saveStateRef = useRef(saveState);
  saveStateRef.current = saveState;
  const saveRetriedRef = useRef(false);
  // Only a save that went through allows another automatic retry: a retry
  // that fails again passes through "saving" and must not re-arm itself.
  if (saveState === "saved") saveRetriedRef.current = false;
  const [reviewHandoffState, setReviewHandoffState] =
    useState<ReviewHandoffState>("idle");
  const [reviewWatcherCount, setReviewWatcherCount] = useState(0);
  // An agent watched this document at some point since it was opened: the
  // "I'm done" button then stays through a watcher drop (a server restart,
  // a reconnecting command) instead of vanishing mid-review.
  const [reviewWatcherSeen, setReviewWatcherSeen] = useState(false);
  const [reviewWatchLoss, setReviewWatchLoss] =
    useState<ReviewWatchLoss>("none");
  const [reviewHandoffPopoverOpen, setReviewHandoffPopoverOpen] =
    useState(false);
  const [reviewCompleteTitle, setReviewCompleteTitle] = useState(() =>
    getRandomReviewCompleteTitle(),
  );
  const [fileCopyMenuOpen, setFileCopyMenuOpen] = useState(false);
  const [copiedFileAction, setCopiedFileAction] =
    useState<FileCopyAction | null>(null);
  const [reviewRoundChanged, setReviewRoundChanged] = useState(false);
  const [highlightEditor, setHighlightEditor] = useState<Editor | null>(null);
  const [discardArmed, setDiscardArmed] = useState(false);
  const [overallComment, setOverallComment] = useState("");
  const [closeWindowFailed, setCloseWindowFailed] = useState(false);
  const [documentChangedSinceOpen, setDocumentChangedSinceOpen] =
    useState(false);
  const [lastHandoffAt, setLastHandoffAt] = useState<string | null>(() =>
    readLastHandoffAt(documentCopyPath ?? activeDocumentPath),
  );
  const changeHighlight = useChangeHighlight({
    editor: highlightEditor,
    backend,
    path: activeDocumentPath,
    since: changesSince,
    refreshKey: lastHandoffAt,
  });
  const handoffShortcutLabel = getReviewHandoffShortcutLabel(
    getNavigatorPlatform(),
  );
  const sawNoWatcherAfterNotifiedRef = useRef(false);
  const handoffShortcutActionRef = useRef<(() => void) | null>(null);
  const copiedFileActionTimeoutRef = useRef<number | null>(null);
  const saveControllerRef = useRef<DocumentSaveController | null>(null);
  const documentChangeTrackingReadyRef = useRef(false);

  const handleSaveControllerChange = useCallback(
    (controller: DocumentSaveController | null) => {
      saveControllerRef.current = controller;
      onSaveControllerChange?.(controller);
    },
    [onSaveControllerChange],
  );

  const handleSaveStateChange = useCallback(
    (state: DocumentSaveState) => {
      setSaveState(state);
      onDocumentSaveStateChange(state);
    },
    [onDocumentSaveStateChange],
  );

  const [documentHasComments, setDocumentHasComments] = useState(
    () =>
      !!documentPage?.content &&
      criticMarkdownHasReviewRail(documentPage.content),
  );
  const documentHasTable = useMemo(
    () => !!documentPage?.content && markdownHasTable(documentPage.content),
    [documentPage?.content],
  );
  const documentHasImages = useMemo(
    () => !!documentPage?.content && markdownHasImage(documentPage.content),
    [documentPage?.content],
  );
  const documentHeaderRef =
    useReviewLayoutShiftAnimation<HTMLDivElement>(documentHasComments);

  useEffect(() => {
    setDocumentHasComments(
      !!documentPage?.content &&
        criticMarkdownHasReviewRail(documentPage.content),
    );
  }, [documentPage?.content]);

  useEffect(() => {
    const documentIdentity = `${activeDocumentPath ?? ""}:${documentPage?.id ?? ""}`;
    if (!documentIdentity) return;
    documentChangeTrackingReadyRef.current = false;
    setClosing(null);
    setReviewHandoffState("idle");
    setReviewHandoffPopoverOpen(false);
    setReviewWatcherSeen(false);
    setReviewWatchLoss("none");
    setCloseWindowFailed(false);
    setDocumentChangedSinceOpen(false);
    setLastHandoffAt(readLastHandoffAt(documentCopyPath ?? activeDocumentPath));
    const readyTimer = window.setTimeout(() => {
      documentChangeTrackingReadyRef.current = true;
    }, 0);
    return () => window.clearTimeout(readyTimer);
  }, [activeDocumentPath, documentCopyPath, documentPage?.id]);

  useEffect(() => {
    if (!backend?.getReviewWatchStatus || !activeDocumentPath) {
      setReviewWatcherCount(0);
      return;
    }

    let cancelled = false;
    let lostPolls = 0;
    const recordLoss = (loss: Exclude<ReviewWatchLoss, "none">) => {
      lostPolls += 1;
      if (lostPolls >= REVIEW_WATCH_LOSS_POLLS) {
        setReviewWatchLoss(loss);
      }
    };
    const refreshWatchStatus = async () => {
      try {
        const status = await backend.getReviewWatchStatus?.(activeDocumentPath);
        if (cancelled) return;
        // The server answers: a save that failed (most likely while it was
        // away) is retried once now instead of waiting for the next
        // keystroke. Once per failure, so a save the server keeps refusing
        // is not hammered.
        if (saveStateRef.current === "error" && !saveRetriedRef.current) {
          saveRetriedRef.current = true;
          void saveControllerRef.current?.flushSave();
        }
        const watcherCount = status?.watcherCount ?? 0;
        setReviewWatcherCount(watcherCount);
        if (watcherCount > 0) {
          lostPolls = 0;
          setReviewWatcherSeen(true);
          setReviewWatchLoss("none");
        } else {
          recordLoss("no-watcher");
        }
      } catch {
        if (cancelled) return;
        setReviewWatcherCount(0);
        recordLoss("unreachable");
      }
    };

    void refreshWatchStatus();
    const interval = window.setInterval(
      refreshWatchStatus,
      REVIEW_WATCH_STATUS_INTERVAL_MS,
    );
    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [activeDocumentPath, backend]);

  useEffect(() => {
    if (reviewHandoffState === "undelivered" && reviewWatcherCount > 0) {
      setReviewHandoffState("idle");
      return;
    }

    if (reviewHandoffState !== "notified") {
      sawNoWatcherAfterNotifiedRef.current = false;
      return;
    }

    if (reviewWatcherCount === 0) {
      sawNoWatcherAfterNotifiedRef.current = true;
      return;
    }

    if (sawNoWatcherAfterNotifiedRef.current) {
      sawNoWatcherAfterNotifiedRef.current = false;
      setReviewHandoffState("idle");
    }
  }, [reviewHandoffState, reviewWatcherCount]);

  useEffect(() => {
    if (reviewHandoffState === "notified") {
      setReviewCompleteTitle((currentTitle) =>
        getRandomReviewCompleteTitleExcept(currentTitle),
      );
    }
  }, [reviewHandoffState]);

  useEffect(() => {
    return () => {
      if (copiedFileActionTimeoutRef.current !== null) {
        window.clearTimeout(copiedFileActionTimeoutRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!documentPage) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      const isSaveShortcut =
        event.key.toLowerCase() === "s" &&
        (event.metaKey || event.ctrlKey) &&
        !event.altKey;

      if (!isSaveShortcut) return;

      event.preventDefault();
      event.stopPropagation();

      if (documentDiskChangeState !== "clean") return;

      void saveControllerRef.current?.flushSave();
    };

    window.addEventListener("keydown", handleKeyDown, { capture: true });
    return () => {
      window.removeEventListener("keydown", handleKeyDown, { capture: true });
    };
  }, [documentDiskChangeState, documentPage]);

  useEffect(() => {
    if (!documentPage) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (!isReviewHandoffShortcut(event, getNavigatorPlatform())) return;

      // Keep Chrome's bookmark dialog out of the review window, even in a
      // Chrome app window, whether or not a handoff can be sent right now.
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;

      // A comment being typed is not saved yet; do not hand off without it.
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        target.closest("textarea, input") &&
        !target.closest('[data-testid="review-handoff-overall-comment"]')
      ) {
        return;
      }

      handoffShortcutActionRef.current?.();
    };

    window.addEventListener("keydown", handleKeyDown, { capture: true });
    return () => {
      window.removeEventListener("keydown", handleKeyDown, { capture: true });
    };
  }, [documentPage]);

  const handleCloseWindow = useCallback(async () => {
    window.close();
    // Why: an Orca browser tab, like any tab the page did not open, ignores
    // window.close(). If the page is still here, ask the local server to close
    // the Orca tab showing it, and otherwise say how to close it.
    await new Promise((resolve) => window.setTimeout(resolve, 150));
    const closed = await (
      backend?.closeOrcaTab?.(window.location.href) ?? Promise.resolve(false)
    ).catch(() => false);
    if (!closed) {
      setCloseWindowFailed(true);
      // The popup carries the "close this tab from the tab bar" hint.
      setReviewHandoffPopoverOpen(true);
    }
  }, [backend]);

  // The finished review stays on screen for a moment, then the tab closes,
  // unless another session opens the document again meanwhile.
  const [closing, setClosing] = useState<{
    reopenedNotice: DocumentReopenedNotice | null;
  } | null>(null);
  const reopenedNoticeRef = useRef(documentReopenedNotice);
  reopenedNoticeRef.current = documentReopenedNotice;
  const handleCloseWindowRef = useRef(handleCloseWindow);
  handleCloseWindowRef.current = handleCloseWindow;
  useEffect(() => {
    if (!closing) return;
    const timer = setTimeout(() => {
      setClosing(null);
      void handleCloseWindowRef.current();
    }, REVIEW_CLOSE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [closing]);
  useEffect(() => {
    if (!documentReopenedNotice) return;
    setClosing((current) =>
      current && current.reopenedNotice !== documentReopenedNotice
        ? null
        : current,
    );
  }, [documentReopenedNotice]);

  const handleCompleteReview = useCallback(
    async (options?: CompleteReviewOptions) => {
      if (!activeDocumentPath || reviewHandoffState === "notifying") return;

      setReviewHandoffState("notifying");
      const handoff = new AbortController();
      let deadline: ReturnType<typeof setTimeout> | undefined;
      try {
        const timedOut = new Promise<never>((_, reject) => {
          deadline = setTimeout(() => {
            handoff.abort();
            reject(new Error("Review handoff timed out"));
          }, REVIEW_HANDOFF_TIMEOUT_MS);
        });
        const send = async () => {
          // Approvals wait for the handoff so the reviewer can still undo
          // them; apply them now so the flush below writes them in one save.
          saveControllerRef.current?.applyPendingReviewDecisions();
          // The button stays enabled while autosave is still pending, so make
          // sure any debounced edits are persisted before handing off.
          const flushResult = await saveControllerRef.current?.flushSave();
          if (flushResult && flushResult.status === "error") {
            throw flushResult.error;
          }
          if (handoff.signal.aborted) return { delivered: false };
          return onCompleteReview({ ...options, signal: handoff.signal });
        };

        const result = await Promise.race([send(), timedOut]);
        if (result.delivered) {
          // Comments the agent adds after this point show up as "New".
          const handoffAt = new Date().toISOString();
          writeLastHandoffAt(documentCopyPath ?? activeDocumentPath, handoffAt);
          setLastHandoffAt(handoffAt);
          setReviewWatcherCount(0);
          setReviewHandoffState("notified");
          setOverallComment("");
          if (!closeOnDelivered) {
            setReviewHandoffPopoverOpen(true);
          } else if (isEmbeddedInTabWindow()) {
            // The tab window removes this tab and brings the next one forward.
            postToTabWindow({
              type: REVIEW_DELIVERED_MESSAGE,
              path: getTabPathFromLocation() ?? activeDocumentPath,
            });
          } else {
            setClosing({ reopenedNotice: reopenedNoticeRef.current });
          }
        } else {
          setReviewWatcherCount(0);
          setReviewHandoffState("undelivered");
          setReviewHandoffPopoverOpen(true);
        }
      } catch (error) {
        console.error("Failed to complete review:", error);
        setReviewHandoffState("error");
        setReviewHandoffPopoverOpen(true);
      } finally {
        clearTimeout(deadline);
      }
    },
    [
      activeDocumentPath,
      closeOnDelivered,
      documentCopyPath,
      onCompleteReview,
      reviewHandoffState,
    ],
  );

  const handleOpenThreadCountChange = useCallback(
    (openThreads: number) => {
      if (!isEmbeddedInTabWindow()) return;
      postToTabWindow({
        type: TAB_STATE_MESSAGE,
        path: getTabPathFromLocation() ?? activeDocumentPath ?? "",
        openThreads,
      });
    },
    [activeDocumentPath],
  );

  const handleDocumentDirtyStateChange = useCallback(
    (isDirty: boolean) => {
      if (
        shouldLatchDocumentChangedSinceOpen({
          isDirty,
          documentChangeTrackingReady: documentChangeTrackingReadyRef.current,
        })
      ) {
        setDocumentChangedSinceOpen(true);
      }
      onDocumentDirtyStateChange(isDirty);
    },
    [onDocumentDirtyStateChange],
  );

  useEffect(() => {
    if (!fileCopyMenuOpen) {
      setDiscardArmed(false);
      return;
    }
    if (!backend?.getReviewRoundChanged || !activeDocumentPath) return;

    let cancelled = false;
    void backend
      .getReviewRoundChanged(activeDocumentPath)
      .then((changed) => {
        if (!cancelled) setReviewRoundChanged(changed);
      })
      .catch(() => {
        if (!cancelled) setReviewRoundChanged(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeDocumentPath, backend, fileCopyMenuOpen]);

  useEffect(() => {
    if (!discardArmed) return;
    const timer = window.setTimeout(
      () => setDiscardArmed(false),
      DISCARD_CONFIRM_MS,
    );
    return () => window.clearTimeout(timer);
  }, [discardArmed]);

  const handleDiscardClick = useCallback(async () => {
    // Changes on disk the page has not shown would go unseen.
    if (documentChangedOutside) return;
    if (!discardArmed) {
      setDiscardArmed(true);
      return;
    }

    setDiscardArmed(false);
    setFileCopyMenuOpen(false);
    const discarded = await onDiscardReviewChanges?.();
    if (discarded !== false) setReviewRoundChanged(false);
  }, [discardArmed, documentChangedOutside, onDiscardReviewChanges]);

  const handleCopyFileMenuAction = useCallback(
    async (action: FileCopyAction) => {
      if (!documentPage) return;

      const copyTextByAction: Record<
        Exclude<FileCopyAction, "rich-text">,
        string
      > = {
        path: documentCopyPath ?? activeDocumentPath ?? documentFilenameLabel,
        filename: documentFilenameLabel,
        markdown: documentPage.content,
      };

      try {
        if (action === "rich-text") {
          await writeRichTextToClipboard(documentPage.content);
        } else {
          await writePlainTextToClipboard(copyTextByAction[action]);
        }

        setCopiedFileAction(action);
        if (copiedFileActionTimeoutRef.current !== null) {
          window.clearTimeout(copiedFileActionTimeoutRef.current);
        }
        copiedFileActionTimeoutRef.current = window.setTimeout(() => {
          setCopiedFileAction(null);
          copiedFileActionTimeoutRef.current = null;
        }, 3000);
      } catch (error) {
        console.error("Failed to copy document data:", error);
      }
    },
    [activeDocumentPath, documentCopyPath, documentFilenameLabel, documentPage],
  );

  const editorViewModeToggleLabel =
    documentEditorViewMode === "rich-text"
      ? "Switch to code view"
      : "Switch to rich text view";
  const fileCopyPreviewByAction: Record<FileCopyAction, string> = {
    path: formatFileCopyPreview(
      documentCopyPath ?? activeDocumentPath ?? documentFilenameLabel,
    ),
    filename: formatFileCopyPreview(documentFilenameLabel),
    markdown: formatFileCopyPreview(documentPage?.content ?? ""),
    "rich-text": formatFileCopyPreview(
      documentPage ? markdownToPlainText(documentPage.content) : "",
    ),
  };
  const activeDocumentInteractionMode = documentInteractionModeOptions.find(
    (option) => option.value === documentInteractionMode,
  );
  const ActiveDocumentInteractionModeIcon =
    activeDocumentInteractionMode?.Icon ?? PencilLine;
  const conflictNotice =
    documentDiskChangeState === "clean"
      ? null
      : conflictNoticeCopy[documentDiskChangeState];
  // A disk conflict asks for a decision, so it wins the top slot.
  const showReopenedNotice = !!documentReopenedNotice && !conflictNotice;
  const hasTopNotice = !!conflictNotice || showReopenedNotice;
  // Once an agent has watched this document the button stays through a
  // watcher drop; a click with no watcher lands in the undelivered state,
  // which says what to do.
  const showReviewHandoffButton =
    !!activeDocumentPath &&
    (reviewWatcherCount > 0 ||
      reviewWatcherSeen ||
      reviewHandoffState !== "idle");
  const reviewWatchLossNotice =
    reviewHandoffState === "idle" &&
    reviewWatcherSeen &&
    reviewWatcherCount === 0 &&
    reviewWatchLoss !== "none"
      ? reviewWatchLossCopy[reviewWatchLoss]
      : null;
  const reviewHandoffButtonLabel = getReviewHandoffButtonLabel({
    reviewHandoffState,
    documentChangedSinceOpen,
  });
  const ReviewHandoffButtonIcon =
    reviewHandoffState === "notifying"
      ? Loader2
      : reviewHandoffState === "error" || reviewHandoffState === "undelivered"
        ? AlertTriangle
        : null;
  const reviewHandoffStatusTitle =
    reviewHandoffState === "undelivered"
      ? "No agent is watching now"
      : reviewHandoffState === "error"
        ? "Could not notify agent"
        : reviewCompleteTitle;
  const reviewHandoffStatusBody =
    reviewHandoffState === "undelivered"
      ? "No agent command is waiting on this document. After a server restart the command reconnects on its own within seconds; otherwise run roughdraft open on this file again, then send the handoff once more."
      : reviewHandoffState === "error"
        ? "Roughdraft could not send the handoff. Check that the local server is still running."
        : null;
  const reviewHandoffCopyMessage = buildReviewHandoffCopyMessage(
    activeDocumentPath ?? documentFilenameLabel,
  );
  const reviewHandoffDisabled = isReviewHandoffDisabled({
    saveState,
    documentDiskChangeState,
    reviewHandoffState,
  });
  const reviewHandoffButtonDisabled =
    reviewHandoffDisabled && reviewHandoffState !== "notified";
  const trimmedOverallComment = overallComment.trim();
  handoffShortcutActionRef.current =
    showReviewHandoffButton &&
    !reviewHandoffButtonDisabled &&
    reviewHandoffState === "idle"
      ? () => {
          void handleCompleteReview(
            trimmedOverallComment
              ? { overallComment: trimmedOverallComment }
              : undefined,
          );
        }
      : null;

  return (
    <div
      className={cn(
        "min-h-0 flex-1 overflow-y-auto px-3 pb-8 sm:px-12",
        hasTopNotice
          ? "pt-40 sm:pt-28"
          : // Without the rail beside it, the header would sit under the
            // fixed "I'm done" button.
            showReviewHandoffButton
            ? "pt-16 min-[900px]:pt-10"
            : "pt-10",
      )}
    >
      <RemoteSessionBanner backend={backend} />
      {documentPage ? (
        <div
          className="fixed top-3 left-3 z-[60] flex items-center gap-1"
          data-testid="document-save-status-corner"
        >
          <DocumentSaveStatusIndicator
            saveState={saveState}
            diskChangeState={documentDiskChangeState}
          />
          {documentChangedOutside && documentDiskChangeState === "clean" ? (
            <DocumentChangedOutsideNotice />
          ) : null}
        </div>
      ) : null}
      <div
        className={cn(
          "fixed right-3 z-[60] flex max-w-[min(16rem,calc(100vw-1rem))] flex-col items-end gap-1.5",
          conflictNotice
            ? "top-[19rem] sm:top-[7rem]"
            : showReopenedNotice
              ? "top-[10rem] sm:top-[6rem]"
              : "top-3",
        )}
        data-testid="document-status-stack"
        data-document-status-stack="true"
      >
        <div className="flex max-w-full items-center justify-end gap-1.5">
          {showReviewHandoffButton ? (
            <Popover
              open={reviewHandoffPopoverOpen}
              onOpenChange={setReviewHandoffPopoverOpen}
            >
              <div
                data-testid="review-handoff-split-button"
                className={cn(
                  "relative flex items-center overflow-hidden rounded-[7px] shadow-[0_10px_28px_rgba(0,0,0,0.18)] transition-opacity after:pointer-events-none after:absolute after:top-px after:right-8 after:bottom-px after:z-10 after:w-px after:bg-[#4a4038] after:content-[''] dark:after:bg-slate-600",
                  reviewHandoffDisabled && "opacity-50",
                )}
              >
                <Button
                  type="button"
                  data-testid="review-handoff-button"
                  size="lg"
                  className={cn(
                    REVIEW_FINISH_BUTTON_CLASS,
                    "rounded-r-none rounded-l-[7px]",
                  )}
                  disabled={reviewHandoffButtonDisabled}
                  aria-disabled={reviewHandoffButtonDisabled || undefined}
                  aria-keyshortcuts={
                    handoffShortcutLabel === "⌘D" ? "Meta+D" : "Control+D"
                  }
                  title={`${reviewHandoffButtonLabel} (${handoffShortcutLabel})`}
                  onClick={() => {
                    if (reviewHandoffState === "notified") {
                      setReviewHandoffPopoverOpen(true);
                      return;
                    }

                    void handleCompleteReview(
                      trimmedOverallComment
                        ? { overallComment: trimmedOverallComment }
                        : undefined,
                    );
                  }}
                >
                  {ReviewHandoffButtonIcon ? (
                    <ReviewHandoffButtonIcon
                      className={cn(
                        "size-4",
                        reviewHandoffState === "notifying" && "animate-spin",
                      )}
                    />
                  ) : null}
                  {reviewHandoffButtonLabel}
                </Button>
                <PopoverTrigger
                  render={
                    <Button
                      type="button"
                      data-testid="review-handoff-comment-trigger"
                      size="icon-lg"
                      className="h-9 w-8 rounded-l-none rounded-r-[7px] border-0 bg-[#2B2420] text-white hover:bg-[#3a322b] focus-visible:ring-slate-300 disabled:opacity-100 dark:bg-slate-700 dark:text-slate-100 dark:hover:bg-slate-600 dark:focus-visible:ring-slate-600"
                      disabled={reviewHandoffDisabled}
                      aria-label="Add overall handoff comment"
                    >
                      <ChevronDown className="size-4" />
                    </Button>
                  }
                />
              </div>
              <PopoverContent
                className={reviewHandoffState === "idle" ? undefined : "pt-0"}
                aria-label={
                  reviewHandoffState === "idle"
                    ? "Review handoff comment"
                    : "Review handoff status"
                }
                data-testid={
                  reviewHandoffState === "idle"
                    ? "review-handoff-comment-popover"
                    : "review-handoff-status"
                }
              >
                {reviewHandoffState === "idle" ? (
                  <form
                    className="space-y-3"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void handleCompleteReview({
                        overallComment: trimmedOverallComment,
                      });
                    }}
                  >
                    <div>
                      <Textarea
                        id="review-handoff-overall-comment"
                        data-testid="review-handoff-overall-comment"
                        aria-label="Overall comment"
                        placeholder="Overall comment"
                        value={overallComment}
                        onChange={(event) =>
                          setOverallComment(event.currentTarget.value)
                        }
                        onKeyDown={(event) => {
                          if (!isCommentSubmitShortcut(event)) return;
                          event.preventDefault();
                          if (!trimmedOverallComment) return;
                          void handleCompleteReview({
                            overallComment: trimmedOverallComment,
                          });
                        }}
                        maxLength={4000}
                        rows={4}
                        className="min-h-24 resize-none"
                      />
                    </div>
                    <Button
                      type="submit"
                      data-testid="review-handoff-submit-comment"
                      size="lg"
                      className="w-full rounded-[7px] bg-black text-sm font-bold text-white hover:bg-black/85 focus-visible:ring-black/25 dark:bg-white dark:text-black dark:hover:bg-white/90"
                      disabled={!trimmedOverallComment}
                    >
                      <CheckCheck className="size-4" />
                      Submit with comment
                    </Button>
                  </form>
                ) : (
                  <div>
                    <div className="mb-3 flex h-[170px] items-center justify-center overflow-hidden">
                      <RobotsHighFiveToy
                        onHighFive={() =>
                          setReviewCompleteTitle((currentTitle) =>
                            getRandomReviewCompleteTitleExcept(currentTitle),
                          )
                        }
                      />
                    </div>
                    <div className="flex items-start gap-3">
                      {reviewHandoffState === "notifying" ||
                      reviewHandoffState === "error" ||
                      reviewHandoffState === "undelivered" ? (
                        <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full bg-black text-white dark:bg-white dark:text-black">
                          {reviewHandoffState === "notifying" ? (
                            <Loader2 className="size-4 animate-spin" />
                          ) : (
                            <AlertTriangle className="size-4" />
                          )}
                        </span>
                      ) : null}
                      <div>
                        <div className="text-xl font-semibold leading-6 text-stone-950 dark:text-slate-50">
                          {reviewHandoffStatusTitle}
                        </div>
                        {reviewHandoffStatusBody ? (
                          <p className="mt-1 text-sm leading-6 text-stone-600 dark:text-slate-300">
                            {reviewHandoffStatusBody}
                          </p>
                        ) : (
                          <div className="mt-1">
                            <p className="text-sm leading-[1.32rem] text-stone-500 dark:text-slate-400">
                              Your agent is now working in the background on
                              this, in all likelihood. If our signal didn't make
                              it, just{" "}
                              <button
                                type="button"
                                data-testid="review-handoff-copy-message"
                                className="font-normal text-inherit underline decoration-stone-300 underline-offset-4 hover:decoration-stone-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-stone-950/25 dark:decoration-slate-600 dark:hover:decoration-slate-200 dark:focus-visible:ring-slate-50/30"
                                onClick={() =>
                                  void writePlainTextToClipboard(
                                    reviewHandoffCopyMessage,
                                  )
                                }
                              >
                                click here
                              </button>{" "}
                              to copy a line you can send it to keep going.
                            </p>
                            <Button
                              type="button"
                              data-testid="review-handoff-close-window"
                              size="lg"
                              variant="outline"
                              className="mt-4 w-full rounded-[7px] text-sm font-semibold"
                              onClick={() => {
                                setClosing(null);
                                void handleCloseWindow();
                              }}
                            >
                              Close window
                            </Button>
                            {closeWindowFailed ? (
                              <p
                                data-testid="review-handoff-close-window-hint"
                                className="mt-2 text-center text-xs text-stone-500 dark:text-slate-400"
                              >
                                Close this tab from the tab bar.
                              </p>
                            ) : null}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </PopoverContent>
            </Popover>
          ) : null}
        </div>
        {reviewWatchLossNotice ? (
          <div
            data-testid="review-watcher-notice"
            role="status"
            aria-label={reviewWatchLossNotice.title}
            className="max-w-full rounded-[7px] border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-right text-xs leading-4 text-amber-950 shadow-[0_10px_28px_rgba(0,0,0,0.12)] dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100"
          >
            <div className="font-semibold">{reviewWatchLossNotice.title}</div>
            <div className="mt-0.5 text-amber-900 dark:text-amber-200">
              {reviewWatchLossNotice.body}
            </div>
          </div>
        ) : null}
      </div>
      {showReopenedNotice && documentReopenedNotice ? (
        <div
          data-testid="document-reopened-notice"
          role="status"
          aria-label="Document opened again by another session"
          className="fixed top-3 left-1/2 z-50 flex w-[min(calc(100vw-1rem),52rem)] -translate-x-1/2 flex-col gap-3 rounded-[8px] border border-sky-300 dark:border-sky-700 bg-sky-50 dark:bg-sky-950 px-3 py-3 text-sky-950 dark:text-sky-100 shadow-[0_14px_40px_rgba(12,74,110,0.18)] dark:shadow-[0_14px_40px_rgba(0,0,0,0.4)] sm:flex-row sm:items-center sm:justify-between sm:px-4"
        >
          <div className="flex min-w-0 items-start gap-2.5">
            <Users
              className="mt-0.5 size-4 shrink-0 text-sky-700 dark:text-sky-400"
              aria-hidden="true"
            />
            <div className="min-w-0">
              <div className="text-sm font-semibold leading-5">
                {documentReopenedNotice.sessionLabel
                  ? `${documentReopenedNotice.sessionLabel} opened this document again`
                  : "A session with no label opened this document again"}
              </div>
              <div className="mt-0.5 text-xs leading-5 text-sky-900 dark:text-sky-200">
                {documentReopenedNotice.previousLabel
                  ? `This tab was opened by ${documentReopenedNotice.previousLabel}. `
                  : "This tab was opened with no session label. "}
                Your edits stay. I&apos;m done now reaches every session waiting
                on this file.
              </div>
            </div>
          </div>
          <div className="flex shrink-0 items-center sm:justify-end">
            <Button
              type="button"
              data-testid="document-reopened-dismiss"
              variant="ghost"
              size="sm"
              className="h-8 rounded-[7px] bg-white/55 dark:bg-white/10 px-2 text-xs text-sky-950 dark:text-sky-100 hover:bg-white dark:hover:bg-white/20"
              onClick={onDismissDocumentReopenedNotice}
            >
              Dismiss
            </Button>
          </div>
        </div>
      ) : null}
      {conflictNotice ? (
        <div
          data-testid="file-conflict-notice"
          role="status"
          aria-label="File conflict"
          className="fixed top-3 left-1/2 z-50 flex w-[min(calc(100vw-1rem),52rem)] -translate-x-1/2 flex-col gap-3 rounded-[8px] border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950 px-3 py-3 text-amber-950 dark:text-amber-100 shadow-[0_14px_40px_rgba(120,53,15,0.18)] dark:shadow-[0_14px_40px_rgba(0,0,0,0.4)] sm:flex-row sm:items-center sm:justify-between sm:px-4"
        >
          <div className="flex min-w-0 items-start gap-2.5">
            <AlertTriangle
              className="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-400"
              aria-hidden="true"
            />
            <div className="min-w-0">
              <div className="text-sm font-semibold leading-5">
                {conflictNotice.title}
              </div>
              <div className="mt-0.5 text-xs leading-5 text-amber-900 dark:text-amber-200">
                {conflictNotice.body}
              </div>
            </div>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-1.5 sm:justify-end">
            <Button
              type="button"
              data-testid="file-conflict-action-reload"
              variant="ghost"
              size="sm"
              className="h-8 rounded-[7px] bg-white/55 dark:bg-white/10 px-2 text-xs text-amber-950 dark:text-amber-100 hover:bg-white dark:hover:bg-white/20"
              onClick={() => void onReloadDocumentFromDisk()}
            >
              <RefreshCcw className="size-3.5" />
              Reload from disk
            </Button>
            {documentDiskChangeState !== "paused" ? (
              <Button
                type="button"
                data-testid="file-conflict-action-keep-editing"
                variant="ghost"
                size="sm"
                className="h-8 rounded-[7px] bg-white/55 dark:bg-white/10 px-2 text-xs text-amber-950 dark:text-amber-100 hover:bg-white dark:hover:bg-white/20"
                onClick={onKeepEditingWithoutAutosave}
              >
                <PencilLine className="size-3.5" />
                Keep editing with autosave paused
              </Button>
            ) : null}
            <Button
              type="button"
              data-testid="file-conflict-action-overwrite"
              variant="ghost"
              size="sm"
              className="h-8 rounded-[7px] bg-amber-900 dark:bg-amber-600 px-2 text-xs text-white hover:bg-amber-800 dark:hover:bg-amber-500"
              onClick={() => void onOverwriteDocumentOnDisk()}
            >
              <Upload className="size-3.5" />
              {documentDiskChangeState === "changed"
                ? "Overwrite disk file"
                : "Keep my edit"}
            </Button>
          </div>
        </div>
      ) : null}
      <div
        className={cn(
          "mx-auto min-h-full max-w-[1080px]",
          documentHasTable && "document-wide",
          documentHasImages && !documentHasTable && "document-media",
        )}
      >
        {documentPage ? (
          <div
            ref={documentHeaderRef}
            data-testid="document-page-header"
            className={cn(
              "review-layout-grid document-page-shell mb-2 text-[0.62rem] font-medium tracking-[0.01em] text-stone-400",
              !documentHasComments &&
                "review-layout-grid--centered document-page-shell-no-comments",
            )}
          >
            <div className="review-layout-main document-page-main w-full max-w-[46.5rem] min-w-0">
              <div className="flex w-full flex-wrap items-center gap-1.5 px-1">
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <button
                        type="button"
                        data-testid="document-editor-view-toggle"
                        className="grid shrink-0 grid-cols-2 rounded-[999px] bg-[#E8E3DB] dark:bg-slate-800 px-[2px] pt-[3px] pb-[2px] shadow-[inset_0_1px_0_rgba(255,251,245,0.72)] dark:border-b dark:border-b-slate-800 dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]"
                      >
                        <span
                          className={`flex w-[1.375rem] items-center justify-center rounded-full py-[2px] transition ${
                            documentEditorViewMode === "rich-text"
                              ? "bg-[#FFFDFC] dark:bg-slate-600 text-stone-700 dark:text-white shadow-[0_1px_2px_rgba(41,37,36,0.12)]"
                              : "text-stone-500 dark:text-slate-400"
                          }`}
                        >
                          <Eye className="size-[0.75rem]" />
                        </span>
                        <span
                          className={`flex w-[1.375rem] items-center justify-center rounded-full py-[2px] transition ${
                            documentEditorViewMode === "code"
                              ? "bg-[#FFFDFC] dark:bg-slate-600 text-stone-700 dark:text-white shadow-[0_1px_2px_rgba(41,37,36,0.12)]"
                              : "text-stone-500 dark:text-slate-400"
                          }`}
                        >
                          <CodeXml className="size-[0.75rem]" />
                        </span>
                      </button>
                    }
                    aria-label={editorViewModeToggleLabel}
                    onClick={() =>
                      onDocumentEditorViewModeChange(
                        documentEditorViewMode === "rich-text"
                          ? "code"
                          : "rich-text",
                      )
                    }
                  />
                  <TooltipContent>{editorViewModeToggleLabel}</TooltipContent>
                </Tooltip>
                <Popover
                  open={fileCopyMenuOpen}
                  onOpenChange={setFileCopyMenuOpen}
                >
                  <PopoverTrigger
                    render={
                      <button
                        type="button"
                        data-testid="document-file-menu-trigger"
                        className="inline-flex min-w-0 max-w-full items-center gap-1 rounded-full px-1 py-0.5 text-[0.8rem] font-medium tracking-[0.01em] text-stone-400 outline-none transition hover:text-stone-500 focus-visible:ring-2 focus-visible:ring-stone-300/70 dark:text-slate-400 dark:hover:text-slate-300 dark:focus-visible:ring-slate-600/70"
                        title={documentFilenameLabel}
                        aria-label="Document file actions"
                      >
                        <span className="min-w-0 truncate">
                          {documentFilenameLabel}
                        </span>
                        <ChevronDown
                          className="size-[0.62rem] shrink-0"
                          aria-hidden="true"
                        />
                      </button>
                    }
                  />
                  <PopoverContent
                    aria-label="Document file actions"
                    data-testid="document-file-menu"
                    className="w-56 p-1"
                    align="start"
                    sideOffset={4}
                  >
                    <div className="flex flex-col">
                      {fileCopyMenuOptions.map(({ action, label }) => (
                        <button
                          key={action}
                          type="button"
                          data-testid={`document-file-menu-${action}`}
                          className="flex items-start gap-2 rounded-md px-2 py-1.5 text-left text-[0.72rem] leading-none text-stone-700 outline-none transition hover:bg-[#EEE9E1] focus-visible:bg-[#EEE9E1] dark:text-stone-300 dark:hover:bg-slate-700 dark:focus-visible:bg-slate-700"
                          onClick={() => void handleCopyFileMenuAction(action)}
                        >
                          <Copy
                            className="mt-[0.06rem] size-4 shrink-0 text-stone-500 dark:text-slate-400"
                            aria-hidden="true"
                          />
                          <span className="grid min-w-0 flex-1 gap-1">
                            <span className="truncate font-medium">
                              {copiedFileAction === action ? "Copied!" : label}
                            </span>
                            <span className="truncate text-[0.66rem] leading-none text-stone-400 dark:text-slate-500">
                              {fileCopyPreviewByAction[action]}
                            </span>
                          </span>
                          {copiedFileAction === action ? (
                            <Check className="mt-[0.06rem] ml-auto size-3 shrink-0 text-stone-500 dark:text-stone-400" />
                          ) : null}
                        </button>
                      ))}
                      {onDiscardReviewChanges &&
                      backend?.restoreReviewRound &&
                      reviewRoundChanged ? (
                        <>
                          <hr className="my-1 border-0 border-t border-stone-200 dark:border-slate-700" />
                          <Tooltip>
                            <TooltipTrigger
                              render={
                                <button
                                  type="button"
                                  data-testid="document-file-menu-discard-changes"
                                  className={cn(
                                    "flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-[0.72rem] leading-none outline-none transition hover:bg-[#EEE9E1] focus-visible:bg-[#EEE9E1] dark:hover:bg-slate-700 dark:focus-visible:bg-slate-700",
                                    discardArmed
                                      ? "font-medium text-red-700 dark:text-red-400"
                                      : "text-stone-600 dark:text-stone-400",
                                  )}
                                  onClick={() => void handleDiscardClick()}
                                >
                                  <Undo2
                                    className="size-4 shrink-0"
                                    aria-hidden="true"
                                  />
                                  <span className="truncate">
                                    {documentChangedOutside
                                      ? "Recargá (⌘R) antes de descartar"
                                      : discardArmed
                                        ? "¿Descartar todo? Tocá de nuevo"
                                        : "Descartar cambios"}
                                  </span>
                                </button>
                              }
                            />
                            <TooltipContent side="right">
                              Vuelve el documento a como estaba al empezar esta
                              ronda; también se pierden las respuestas de Claude
                              de esta ronda
                            </TooltipContent>
                          </Tooltip>
                        </>
                      ) : null}
                    </div>
                  </PopoverContent>
                </Popover>
                <div className="ml-auto inline-flex h-[1.25rem] shrink-0 items-center gap-1">
                  {documentEditorViewMode === "rich-text" ? (
                    <ChangeHighlightControls
                      view={changeHighlight.view}
                      onToggle={changeHighlight.toggleVisible}
                      onNext={changeHighlight.next}
                      onPrevious={changeHighlight.previous}
                    />
                  ) : null}
                  <Select<DocumentInteractionMode>
                    value={documentInteractionMode}
                    onValueChange={(value) => {
                      if (!value) return;
                      setDocumentInteractionMode(value);
                      onInteractionModeChange?.(value);
                    }}
                  >
                    <SelectTrigger
                      data-testid="document-mode-trigger"
                      aria-label="Document mode"
                      className="h-[1.5rem] gap-1.5 px-1 text-[0.8rem] leading-[1.25rem] font-medium tracking-[0.01em] text-stone-400 dark:text-slate-400 hover:text-stone-500 dark:hover:text-slate-300"
                    >
                      <ActiveDocumentInteractionModeIcon className="size-[0.8rem]" />
                      <span className="truncate">
                        {activeDocumentInteractionMode?.label}
                      </span>
                    </SelectTrigger>
                    <SelectContent>
                      {documentInteractionModeOptions.map(
                        ({ value, label, Icon }) => (
                          <SelectItem
                            key={value}
                            data-testid={`document-mode-option-${value}`}
                            value={value}
                            label={label}
                            className="text-[0.8rem]"
                          >
                            <Icon className="size-3 text-stone-500 dark:text-slate-400" />
                            <SelectItemText className="font-medium">
                              {label}
                            </SelectItemText>
                          </SelectItem>
                        ),
                      )}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              {showDocumentLocation ? (
                <div
                  data-testid="document-location"
                  className="mt-1 flex w-full min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 px-1 text-[0.68rem] leading-4 text-stone-400 dark:text-slate-500"
                >
                  {documentCopyPath ? (
                    <span
                      data-testid="document-path"
                      title={documentCopyPath}
                      className="min-w-0 max-w-full truncate font-mono"
                    >
                      {documentCopyPath}
                    </span>
                  ) : null}
                  <span
                    data-testid="document-session-label"
                    title={documentSessionLabel ?? undefined}
                    className="min-w-0 max-w-full truncate"
                  >
                    {documentSessionLabel
                      ? `Opened by ${documentSessionLabel}`
                      : "No session label"}
                  </span>
                </div>
              ) : null}
            </div>
          </div>
        ) : null}
        {documentPage ? (
          backend ? (
            <PageCard
              key={`${documentPage.id}:${activeDocumentPath ?? ""}`}
              page={documentPage}
              activeDocumentPath={activeDocumentPath}
              selected
              onSave={onSaveDocument}
              onSaveStateChange={handleSaveStateChange}
              editorViewMode={documentEditorViewMode}
              interactionMode={documentInteractionMode}
              backend={backend}
              onCommentRailPresenceChange={setDocumentHasComments}
              onDirtyStateChange={handleDocumentDirtyStateChange}
              onLocalContentChange={onDocumentLocalContentChange}
              onSaveControllerChange={handleSaveControllerChange}
              onRepliesViewReady={onRepliesViewReady}
              saveBlocked={documentDiskChangeState !== "clean"}
              forceResetKey={documentForceResetKey}
              lastHandoffAt={lastHandoffAt}
              onEditorReady={setHighlightEditor}
              onOpenThreadCountChange={handleOpenThreadCountChange}
            />
          ) : null
        ) : (
          <div className="flex min-h-[50vh] items-center justify-center text-sm text-slate-500 dark:text-slate-400">
            Open a markdown file to begin.
          </div>
        )}
      </div>
    </div>
  );
}

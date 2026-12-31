export interface Page {
  id: string;
  title: string;
  content: string;
  version?: string;
}

export interface MarkdownFileChangeEvent {
  path: string;
  exists: boolean;
  version: string | null;
}

export class MarkdownFileConflictError extends Error {
  current: Page;

  constructor(current: Page) {
    super("Markdown file changed on disk");
    this.name = "MarkdownFileConflictError";
    this.current = current;
  }
}

export interface StoredAsset {
  markdownPath: string;
  previewUrl: string;
  mimeType: string;
}

export interface CompleteReviewResult {
  delivered: boolean;
}

export interface CompleteReviewOptions {
  overallComment?: string;
  /** The text the page shows, so a change on disk it has not loaded stays new. */
  seen?: Pick<SeenUpdate, "content">;
  // Aborted when the handoff gives up, so a late request is never delivered.
  signal?: AbortSignal;
}

// Why: a request queued behind a full browser connection pool never settles,
// and "I'm done" then showed "Sending" forever. Past this, the handoff fails
// visibly instead.
export const REVIEW_HANDOFF_TIMEOUT_MS = 10_000;

export interface ReviewWatchStatus {
  watching: boolean;
  watcherCount: number;
}

export interface BackendInfo {
  kind: "local-files" | "local-storage" | "remote";
  label: string;
  detail: string;
  projectPath?: string;
  sessionId?: string;
  originPath?: string;
}

export type DocumentInteractionMode = "viewing" | "suggesting" | "editing";

export interface StorageBackend {
  info: BackendInfo;
  canManageProjects: boolean;
  getMarkdownFile(relativePath: string): Promise<Page>;
  saveMarkdownFile(
    relativePath: string,
    content: string,
    expectedVersion?: string,
    seen?: SeenUpdate,
  ): Promise<Page | undefined>;
  watchMarkdownFile?(
    relativePath: string,
    onChange: (event: MarkdownFileChangeEvent) => void,
  ): () => void;
  completeReview?(
    relativePath: string,
    options?: CompleteReviewOptions,
  ): Promise<CompleteReviewResult>;
  getReviewWatchStatus?(relativePath: string): Promise<ReviewWatchStatus>;
  /** Whether the document differs from how it was when this review round started. */
  getReviewRoundChanged?(relativePath: string): Promise<boolean>;
  /**
   * The text the document is compared against when the page was asked for a
   * given baseline: "last-review", a file path or a git ref. Resolves null when
   * there is none.
   */
  getDocumentBaseline?(
    relativePath: string,
    since: string,
  ): Promise<DocumentBaseline | null>;
  /** The document as the reader last saw it on the page. */
  getDocumentSeen?(relativePath: string): Promise<DocumentSeen>;
  /** A load was in view. */
  markDocumentSeen?(relativePath: string, seen: SeenUpdate): Promise<void>;
  /** Puts the document back to how it was when this review round started. */
  restoreReviewRound?(relativePath: string): Promise<Page>;
  /**
   * The mode the document was last left in (also `roughdraft mode`); null
   * when none was picked. Only the local server keeps it.
   */
  getDocumentMode?(
    relativePath: string,
  ): Promise<DocumentInteractionMode | null>;
  setDocumentMode?(
    relativePath: string,
    mode: DocumentInteractionMode,
  ): Promise<void>;
  /**
   * Closes the Orca browser tab showing `pageUrl`. Orca tabs ignore
   * `window.close()`, so the page asks the local server to do it. Resolves
   * false when no single Orca tab shows the page.
   */
  closeOrcaTab?(pageUrl: string): Promise<boolean>;
  saveAsset(file: File): Promise<StoredAsset>;
  resolveFileUrl(path: string): string | null;
  openProject(path: string): Promise<void>;
}

export interface SeenUpdate {
  /** The document as the reader has now seen it. */
  content: string;
  /** What the colors on the page compare with. */
  colored: string;
}

export interface DocumentSeen extends SeenUpdate {
  seenAt: string;
}

export interface DocumentBaseline {
  source: "last-seen" | "last-review" | "file" | "git";
  /** What the baseline is, for a tooltip: "last seen", a file name, a ref. */
  label: string;
  content: string;
}

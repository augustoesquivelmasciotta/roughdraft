import { ExternalLink, Loader2, ShieldAlert, X } from "lucide-react";
import type { ReactNode } from "react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  describeLinkHost,
  LINK_SPLIT_FRAME_NAME,
  LINK_SPLIT_OPEN_MESSAGE,
  linkSplitStore,
} from "./link-split";
import { STATIC_PAGE_SANDBOX } from "./tab-frame";

const WIDTH_STORAGE_KEY = "roughdraft.linkSplit.documentPercent";
const MIN_PERCENT = 25;
const MAX_PERCENT = 75;

type FrameCheck =
  | { state: "checking" }
  | { state: "frame" }
  | { state: "blocked" };

function readStoredPercent() {
  try {
    const value = Number(window.localStorage.getItem(WIDTH_STORAGE_KEY));
    if (value >= MIN_PERCENT && value <= MAX_PERCENT) return value;
  } catch {
    // Storage can be unavailable; fall back to half and half.
  }
  return 55;
}

/**
 * A local file's page must not run as Roughdraft: the server sandboxes it, and
 * so does the frame. A PDF keeps none, or the browser's viewer stays blank.
 * Other review documents are Roughdraft's own pages and web pages have their
 * own origin.
 */
export function linkFrameSandbox(url: string): string | undefined {
  const { origin, pathname, searchParams } = new URL(url);
  const isLocalFile =
    origin === window.location.origin &&
    pathname.startsWith("/api/") &&
    !searchParams.get("path")?.toLowerCase().endsWith(".pdf");
  return isLocalFile ? STATIC_PAGE_SANDBOX : undefined;
}

async function checkFrame(
  url: string,
  signal: AbortSignal,
): Promise<FrameCheck> {
  const parsed = new URL(url);
  // Roughdraft's own pages (other documents, local files) always fit.
  if (parsed.origin === window.location.origin) return { state: "frame" };
  try {
    const query = new URLSearchParams({
      url,
      origin: window.location.origin,
    });
    const response = await fetch(`/api/link-frame?${query}`, { signal });
    if (!response.ok) return { state: "frame" };
    const verdict = (await response.json()) as { embeddable?: boolean };
    return verdict.embeddable === false
      ? { state: "blocked" }
      : { state: "frame" };
  } catch (error) {
    if (signal.aborted) throw error;
    return { state: "frame" };
  }
}

/**
 * Wraps the app. With no link open it renders the app at full width. With a
 * link open the app keeps the left part and the page takes the right part.
 * The app's element never changes, so the document is not reloaded and keeps
 * its scroll position and unsent comments.
 */
export function LinkSplitView({ children }: { children: ReactNode }) {
  const target = useSyncExternalStore(
    linkSplitStore.subscribe,
    linkSplitStore.get,
  );
  const [documentPercent, setDocumentPercent] = useState(readStoredPercent);
  const [dragging, setDragging] = useState(false);
  const [frameCheck, setFrameCheck] = useState<FrameCheck>({
    state: "checking",
  });
  const containerRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);

  useEffect(() => {
    if (!target) return;
    const controller = new AbortController();
    setFrameCheck({ state: "checking" });
    checkFrame(target.url, controller.signal).then(
      (result) => setFrameCheck(result),
      () => {},
    );
    return () => controller.abort();
  }, [target]);

  // Lets the document's styles tighten while it shares the window.
  useEffect(() => {
    const root = document.documentElement;
    if (target) root.dataset.linkSplit = "open";
    else delete root.dataset.linkSplit;
  }, [target]);

  // A document shown in the split view sends its own link clicks here.
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (event.source !== frameRef.current?.contentWindow) return;
      const data = event.data as {
        type?: string;
        url?: unknown;
        label?: unknown;
      };
      if (
        data?.type !== LINK_SPLIT_OPEN_MESSAGE ||
        typeof data.url !== "string"
      ) {
        return;
      }
      linkSplitStore.open({
        url: data.url,
        label: typeof data.label === "string" ? data.label : "",
      });
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  const onDividerPointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      setDragging(true);
    },
    [],
  );

  const onDividerPointerMove = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (!dragging || !containerRef.current) return;
      const rect = containerRef.current.getBoundingClientRect();
      const percent = ((event.clientX - rect.left) / rect.width) * 100;
      setDocumentPercent(
        Math.min(MAX_PERCENT, Math.max(MIN_PERCENT, Math.round(percent))),
      );
    },
    [dragging],
  );

  const onDividerPointerUp = useCallback(() => {
    setDragging(false);
    setDocumentPercent((percent) => {
      try {
        window.localStorage.setItem(WIDTH_STORAGE_KEY, String(percent));
      } catch {
        // Not saved; the width still applies for now.
      }
      return percent;
    });
  }, []);

  const onDividerKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      const step =
        event.key === "ArrowLeft" ? -5 : event.key === "ArrowRight" ? 5 : 0;
      if (!step) return;
      event.preventDefault();
      setDocumentPercent((percent) => {
        const next = Math.min(
          MAX_PERCENT,
          Math.max(MIN_PERCENT, percent + step),
        );
        try {
          window.localStorage.setItem(WIDTH_STORAGE_KEY, String(next));
        } catch {
          // Not saved; the width still applies for now.
        }
        return next;
      });
    },
    [],
  );

  const open = target !== null;
  const host = target ? describeLinkHost(target.url) : "";

  return (
    <div
      ref={containerRef}
      className={open ? "flex h-screen w-screen overflow-hidden" : undefined}
      data-link-split={open ? "open" : "closed"}
    >
      <div
        data-testid="link-split-document"
        // The transform keeps the document's fixed controls (navigator,
        // popovers) inside its half instead of over the page.
        className={open ? "relative h-full shrink-0 overflow-auto" : undefined}
        style={
          open
            ? { width: `${documentPercent}%`, transform: "translateZ(0)" }
            : undefined
        }
      >
        {children}
      </div>
      {target ? (
        <>
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize split view"
            aria-valuenow={documentPercent}
            aria-valuemin={MIN_PERCENT}
            aria-valuemax={MAX_PERCENT}
            tabIndex={0}
            data-testid="link-split-divider"
            onKeyDown={onDividerKeyDown}
            className="relative w-1.5 shrink-0 cursor-col-resize bg-border transition-colors hover:bg-primary/40"
            onPointerDown={onDividerPointerDown}
            onPointerMove={onDividerPointerMove}
            onPointerUp={onDividerPointerUp}
            onPointerCancel={onDividerPointerUp}
          />
          <section
            data-testid="link-split-pane"
            aria-label={`Linked page: ${host}`}
            className="flex min-w-0 flex-1 flex-col bg-background"
          >
            <header className="flex h-10 shrink-0 items-center gap-2 border-b border-border px-3">
              <div className="min-w-0 flex-1">
                <p
                  className="truncate text-sm font-medium text-foreground"
                  data-testid="link-split-title"
                  title={target.url}
                >
                  {target.label || host}
                </p>
                {target.label && target.label !== host ? (
                  <p className="truncate text-xs text-muted-foreground">
                    {host}
                  </p>
                ) : null}
              </div>
              <a
                href={target.url}
                target="_blank"
                rel="noopener noreferrer"
                data-testid="link-split-open-tab"
                title="Open in a new tab"
                className={buttonVariants({ variant: "ghost", size: "sm" })}
              >
                <ExternalLink />
                New tab
              </a>
              <Button
                variant="ghost"
                size="icon"
                aria-label="Close split view"
                title="Close split view"
                data-testid="link-split-close"
                onClick={() => linkSplitStore.close()}
              >
                <X />
              </Button>
            </header>
            <div className="relative min-h-0 flex-1">
              {frameCheck.state === "checking" ? (
                <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
                  <Loader2 className="mr-2 size-4 animate-spin" />
                  Loading {host}…
                </div>
              ) : null}
              {frameCheck.state === "frame" ? (
                <iframe
                  ref={frameRef}
                  key={target.url}
                  name={LINK_SPLIT_FRAME_NAME}
                  data-testid="link-split-frame"
                  title={target.label || host}
                  src={target.url}
                  sandbox={linkFrameSandbox(target.url)}
                  referrerPolicy="no-referrer"
                  allow="clipboard-read; clipboard-write; fullscreen"
                  className="absolute inset-0 size-full border-0 bg-white"
                  style={dragging ? { pointerEvents: "none" } : undefined}
                />
              ) : null}
              {frameCheck.state === "blocked" ? (
                <div
                  data-testid="link-split-blocked"
                  className="flex h-full flex-col items-center justify-center gap-3 px-8 text-center"
                >
                  <ShieldAlert className="size-8 text-muted-foreground" />
                  <p className="max-w-sm text-sm font-medium text-foreground">
                    {host} doesn't allow being shown inside another page.
                  </p>
                  <p className="max-w-sm text-xs text-muted-foreground">
                    Open it in a new tab instead. Your document stays here.
                  </p>
                  <a
                    href={target.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    data-testid="link-split-blocked-open"
                    className={buttonVariants({ size: "lg" })}
                  >
                    <ExternalLink />
                    Open {host} in a new tab
                  </a>
                </div>
              ) : null}
            </div>
          </section>
        </>
      ) : null}
    </div>
  );
}

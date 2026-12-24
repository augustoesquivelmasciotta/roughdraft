import { Loader2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "./components/ui/button";
import { cn } from "./lib/utils";
import {
  PAGE_PROTOCOL_VERSION,
  postToPage,
  readPageMessage,
} from "./page-protocol";
import {
  describePageRound,
  fetchPageProblem,
  isPageRoundFinished,
  type PageRoundEventType,
  type PageRoundView,
  sendPageRoundEvent,
} from "./page-round";
import { REVIEW_DONE_LABEL, REVIEW_FINISH_BUTTON_CLASS } from "./review-finish";
import type { HtmlFrame } from "./tab-frame";

/** The server settles a silent page first; this covers a server that is gone. */
const SERVER_GRACE_MS = 5000;

interface HtmlTabProps {
  path: string;
  title: string;
  frame: HtmlFrame;
  /** The round the frame was loaded for; null for a page without a server. */
  round: number | null;
  /** The record of the round, as the server last told it. */
  page: PageRoundView | null;
  answerTimeoutMs: number;
  active: boolean;
  /** Moves when the page is opened again: its server may be back. */
  revision: number;
  onPageChange: (page: PageRoundView) => void;
}

/**
 * An HTML page in a tab. A page with a server of its own gets the finish
 * button and the state of its round in a bar above it, so nothing covers the
 * page. Mounted anew for every round and server (the caller's `key`).
 */
export function HtmlTab({
  path,
  title,
  frame,
  round,
  page,
  answerTimeoutMs,
  active,
  revision,
  onPageChange,
}: HtmlTabProps) {
  const hosted = frame.origin !== null;
  const [check, setCheck] = useState<{ problem: string | null } | null>(
    hosted ? null : { problem: null },
  );
  const [attempt, setAttempt] = useState(0);
  const [ready, setReady] = useState<{
    canFinish: boolean;
    hint: string | null;
  } | null>(null);
  // Set when Roughdraft's own server could not be told or never answered.
  const [localFailure, setLocalFailure] = useState<string | null>(null);
  const [activity, setActivity] = useState(0);
  // From the press until Roughdraft has recorded it: no second press.
  const [sending, setSending] = useState(false);
  const frameRef = useRef<HTMLIFrameElement>(null);

  useEffect(() => {
    if (!hosted) return;
    void attempt;
    void revision;
    let cancelled = false;
    fetchPageProblem(path)
      .catch(() => null)
      .then((problem) => {
        if (cancelled) return;
        // A page that is already shown keeps what the reviewer marked in it.
        setCheck((current) =>
          current && !current.problem ? current : { problem },
        );
      });
    return () => {
      cancelled = true;
    };
  }, [attempt, hosted, path, revision]);

  const report = useCallback(
    async (type: PageRoundEventType, reason?: string) => {
      if (round === null) throw new Error("the page has no round");
      onPageChange(await sendPageRoundEvent(path, round, type, reason));
    },
    [onPageChange, path, round],
  );

  useEffect(() => {
    const pageOrigin = frame.origin;
    if (pageOrigin === null) return;
    const handleMessage = (event: MessageEvent) => {
      const source = frameRef.current?.contentWindow;
      const message = readPageMessage(event, source, pageOrigin);
      if (!message) return;
      if (message.type === "roughdraft:page-ready") {
        setReady({ canFinish: message.canFinish, hint: message.hint });
        postToPage(source, pageOrigin, {
          type: "roughdraft:host-ready",
          version: PAGE_PROTOCOL_VERSION,
        });
        return;
      }
      if (message.type === "roughdraft:working") {
        setActivity((value) => value + 1);
        report("working").catch(() => {});
        return;
      }
      report("finish-failed", message.reason).catch(() =>
        setLocalFailure(message.reason || "the page gave no reason"),
      );
    };
    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [frame.origin, report]);

  const state = sending ? "saving" : (page?.state ?? "open");
  const saving = state === "saving" && localFailure === null;
  useEffect(() => {
    if (!saving) return;
    void activity;
    const timer = setTimeout(
      () => setLocalFailure("no answer from the page"),
      answerTimeoutMs + SERVER_GRACE_MS,
    );
    return () => clearTimeout(timer);
  }, [activity, answerTimeoutMs, saving]);

  // Whatever the server records next replaces a failure only this tab saw.
  const sequence = page?.sequence;
  useEffect(() => {
    void sequence;
    setLocalFailure(null);
  }, [sequence]);

  const finish = async () => {
    setLocalFailure(null);
    setActivity((value) => value + 1);
    setSending(true);
    try {
      // Recorded first: the result can come back faster than this reply.
      await report("finish");
    } catch (error) {
      setLocalFailure(
        error instanceof Error ? error.message : "Roughdraft does not answer",
      );
      return;
    } finally {
      setSending(false);
    }
    if (frame.origin !== null) {
      postToPage(frameRef.current?.contentWindow, frame.origin, {
        type: "roughdraft:finish",
      });
    }
  };

  const finished = isPageRoundFinished(state);
  const status = localFailure
    ? describePageRound("not-saved", localFailure)
    : describePageRound(state, page?.line ?? null);
  const hint = !finished && !saving ? ready?.hint : null;
  const showButton = ready !== null && !finished && !page?.viewOnly;
  const showBar = hosted && (ready !== null || status !== null);

  return (
    <div
      data-testid={`html-tab-${path}`}
      className={cn("absolute inset-0 flex flex-col", !active && "hidden")}
    >
      {showBar ? (
        <div
          data-testid={`html-tab-bar-${path}`}
          className="flex min-h-[61px] shrink-0 items-center justify-end gap-3 border-b border-stone-200 bg-stone-50 px-3 py-3 text-sm dark:border-slate-800 dark:bg-slate-900"
        >
          <div className="flex min-w-0 flex-1 flex-col items-end text-right">
            <p
              role="status"
              data-testid={`html-tab-status-${path}`}
              data-state={localFailure ? "not-saved" : state}
              className="max-w-full font-medium break-words text-stone-900 dark:text-slate-100"
            >
              {status}
            </p>
            {hint ? (
              <p
                data-testid={`html-tab-hint-${path}`}
                title={hint}
                className="max-w-full truncate text-stone-600 dark:text-slate-300"
              >
                {hint}
              </p>
            ) : null}
          </div>
          {showButton ? (
            <Button
              type="button"
              data-testid={`html-tab-finish-${path}`}
              size="lg"
              className={cn(
                REVIEW_FINISH_BUTTON_CLASS,
                "rounded-[7px] shadow-[0_10px_28px_rgba(0,0,0,0.18)] disabled:opacity-50",
              )}
              disabled={!ready.canFinish || saving}
              onClick={() => void finish()}
            >
              {saving ? <Loader2 className="size-4 animate-spin" /> : null}
              {REVIEW_DONE_LABEL}
            </Button>
          ) : null}
        </div>
      ) : null}
      <div className="relative min-h-0 flex-1">
        {check === null ? (
          <p className="flex h-full items-center justify-center text-sm text-slate-500 dark:text-slate-400">
            Loading the page.
          </p>
        ) : check.problem ? (
          <div
            data-testid={`html-tab-problem-${path}`}
            role="alert"
            className="flex h-full flex-col items-center justify-center gap-4 px-6 text-center text-sm text-slate-600 dark:text-slate-300"
          >
            <p className="max-w-md">{check.problem}</p>
            <Button
              type="button"
              variant="outline"
              data-testid={`html-tab-retry-${path}`}
              onClick={() => {
                setCheck(null);
                setAttempt((value) => value + 1);
              }}
            >
              Try again
            </Button>
          </div>
        ) : (
          <iframe
            ref={frameRef}
            data-testid={`tab-window-frame-${path}`}
            title={title}
            src={frame.src}
            sandbox={frame.sandbox}
            allow="clipboard-read; clipboard-write"
            className="absolute inset-0 size-full border-0 bg-white"
          />
        )}
      </div>
    </div>
  );
}

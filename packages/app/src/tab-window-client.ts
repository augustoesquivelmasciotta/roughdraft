import type { PageRoundView } from "./page-round";

/** What a tab window tells the server about one of its tabs, on every poll. */
export interface TabWindowTabState {
  path: string;
  label: string | null;
  active: boolean;
  done: boolean;
  openThreads: number;
}

export type TabWindowCommand =
  | {
      type: "add";
      tabs: { path: string; label?: string | null; since?: string | null }[];
    }
  | { type: "focus"; path: string }
  /** The same document was opened again, without bringing it forward. */
  | { type: "refresh"; path: string }
  | { type: "close"; path: string };

export interface TabWindowQueueState {
  count: number;
  releaseAt: string | null;
}

export interface TabWindowPollResult {
  commands: TabWindowCommand[];
  queue: TabWindowQueueState;
  /** The rounds of the window's HTML pages, by path. */
  pages: Record<string, PageRoundView>;
  pageAnswerTimeoutMs: number | null;
}

export const TAB_WINDOW_POLL_INTERVAL_MS = 1500;

/** `POST /api/tab-windows/poll`: reports the window's tabs, receives commands. */
export async function pollTabWindow(
  windowId: string,
  tabs: TabWindowTabState[],
): Promise<TabWindowPollResult> {
  const res = await fetch("/api/tab-windows/poll", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ windowId, tabs }),
  });
  if (!res.ok) throw new Error(`Tab window poll failed: ${res.status}`);

  const payload = (await res.json()) as {
    commands?: unknown;
    queue?: { count?: unknown; releaseAt?: unknown } | null;
    pages?: Record<string, PageRoundView> | null;
    pageAnswerTimeoutMs?: unknown;
  };
  const commands = Array.isArray(payload.commands)
    ? (payload.commands as TabWindowCommand[]).filter(isTabWindowCommand)
    : [];
  return {
    commands,
    queue: {
      count: typeof payload.queue?.count === "number" ? payload.queue.count : 0,
      releaseAt:
        typeof payload.queue?.releaseAt === "string"
          ? payload.queue.releaseAt
          : null,
    },
    pages: payload.pages ?? {},
    pageAnswerTimeoutMs:
      typeof payload.pageAnswerTimeoutMs === "number"
        ? payload.pageAnswerTimeoutMs
        : null,
  };
}

/**
 * Says that the window has no tabs left and closes. Answers with what it was
 * asked to show in the meantime, if anything: then it has to stay.
 */
export async function leaveTabWindow(
  windowId: string,
): Promise<TabWindowCommand[]> {
  const res = await fetch("/api/tab-windows/poll", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ windowId, tabs: [], closing: true }),
  });
  if (!res.ok) return [];
  const payload = (await res.json()) as { commands?: unknown };
  return Array.isArray(payload.commands)
    ? (payload.commands as TabWindowCommand[]).filter(isTabWindowCommand)
    : [];
}

/** What the document list shows about a tab beyond what the window knows. */
export interface TabDocumentMetadata {
  path: string;
  /** The server an HTML page is framed from; absent when Roughdraft serves it. */
  backend?: string;
  /** The round of an HTML page with a server of its own. */
  round?: number;
  title: string | null;
  blocking: boolean;
}

/**
 * `POST /api/tabs/metadata`. A server without the route (or with an error)
 * answers with nothing, and the list keeps showing file names.
 */
export async function fetchTabMetadata(
  paths: string[],
): Promise<TabDocumentMetadata[]> {
  const res = await fetch("/api/tabs/metadata", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ paths }),
  });
  if (!res.ok) return [];
  const payload = (await res.json()) as { documents?: unknown };
  return Array.isArray(payload.documents)
    ? (payload.documents as TabDocumentMetadata[])
    : [];
}

function isTabWindowCommand(value: unknown): value is TabWindowCommand {
  if (!value || typeof value !== "object") return false;
  const command = value as Record<string, unknown>;
  if (command.type === "add") return Array.isArray(command.tabs);
  return (
    (command.type === "focus" ||
      command.type === "refresh" ||
      command.type === "close") &&
    typeof command.path === "string"
  );
}

/**
 * The postMessage protocol between a tab window (the host) and an HTML page
 * that its own server serves on another origin. The page can say that an
 * attempt failed, never that the answer was saved: that comes from its server,
 * through `roughdraft result`.
 */
export const PAGE_PROTOCOL_VERSION = 1;

export type PageMessage =
  | { type: "roughdraft:page-ready"; canFinish: boolean; hint: string | null }
  | { type: "roughdraft:working" }
  | { type: "roughdraft:finish-failed"; reason: string };

export type HostMessage =
  | { type: "roughdraft:host-ready"; version: typeof PAGE_PROTOCOL_VERSION }
  | { type: "roughdraft:finish" };

const MAX_TEXT_LENGTH = 300;

function oneLine(value: unknown): string {
  return typeof value === "string"
    ? value.replace(/\s+/g, " ").trim().slice(0, MAX_TEXT_LENGTH)
    : "";
}

/**
 * Narrows a message to one sent by `frame` itself while it shows its own
 * server's page. A frame nested in the page has another `source`, and a page
 * the frame navigated to has another origin.
 */
export function readPageMessage(
  event: MessageEvent,
  frame: Window | null | undefined,
  pageOrigin: string,
): PageMessage | null {
  if (!frame || event.source !== frame || event.origin !== pageOrigin) {
    return null;
  }
  const data = event.data as Record<string, unknown> | null;
  if (!data || typeof data !== "object") return null;
  if (data.type === "roughdraft:page-ready") {
    return data.version === PAGE_PROTOCOL_VERSION
      ? {
          type: data.type,
          canFinish: data.canFinish === true,
          hint: oneLine(data.hint) || null,
        }
      : null;
  }
  if (data.type === "roughdraft:working") return { type: data.type };
  if (data.type === "roughdraft:finish-failed") {
    return { type: data.type, reason: oneLine(data.reason) };
  }
  return null;
}

export function postToPage(
  frame: Window | null | undefined,
  pageOrigin: string,
  message: HostMessage,
) {
  frame?.postMessage(message, pageOrigin);
}

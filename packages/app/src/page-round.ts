/** The review rounds of HTML pages that have a server of their own. */

export type PageRoundState =
  | "open"
  | "saving"
  | "saved"
  | "partly-saved"
  | "not-saved"
  | "dismissed";

/** The server's record of a page's current round. */
export interface PageRoundView {
  path: string;
  round: number;
  state: PageRoundState;
  line: string | null;
  keepOpen: boolean;
  /** A finished round that was opened again, only to be looked at. */
  viewOnly: boolean;
  /** Grows with every change, so an older answer can be told from a newer. */
  sequence: number;
}

export type PageRoundEventType =
  | "finish"
  | "working"
  | "finish-failed"
  | "dismissed";

export function isPageRoundFinished(state: PageRoundState) {
  return state === "saved" || state === "partly-saved";
}

/** The line the tab shows about a round; null while there is nothing to say. */
export function describePageRound(
  state: PageRoundState,
  line: string | null,
): string | null {
  if (state === "saving") return "Saving…";
  if (state === "saved") return line ? `Saved. ${line}` : "Saved.";
  if (state === "partly-saved") {
    return line ? `Partly saved: ${line}` : "Partly saved.";
  }
  if (state === "not-saved") {
    const reason = line?.replace(/[.\s]+$/, "");
    return `Not saved: ${reason || "the page gave no reason"}. Try again`;
  }
  return null;
}

async function post(route: string, body: unknown): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(route, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      // Closing the last tab closes the window before the request is through.
      keepalive: true,
    });
  } catch {
    throw new Error("Roughdraft does not answer");
  }
  const payload = (await res.json().catch(() => null)) as {
    error?: unknown;
  } | null;
  if (!res.ok) {
    throw new Error(
      typeof payload?.error === "string"
        ? payload.error
        : `Roughdraft answered with an error (${res.status})`,
    );
  }
  return payload;
}

export async function sendPageRoundEvent(
  path: string,
  round: number,
  type: PageRoundEventType,
  reason?: string,
): Promise<PageRoundView> {
  const payload = await post("/api/page-round/event", {
    path,
    round,
    type,
    ...(reason ? { reason } : {}),
  });
  return (payload as { page: PageRoundView }).page;
}

/** Why the page's own server cannot show it here; null when it can. */
export async function fetchPageProblem(path: string): Promise<string | null> {
  const payload = (await post("/api/page-check", { path })) as {
    problem?: unknown;
  } | null;
  return typeof payload?.problem === "string" ? payload.problem : null;
}

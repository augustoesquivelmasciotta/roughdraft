/**
 * Can a page be shown inside Roughdraft's link split view? Many sites forbid
 * being framed (Notion, Substack, ...) and the browser then shows only a grey
 * error inside the frame, with no event the app can see. So the server reads
 * the page's response headers first and the app shows a clear fallback.
 */

export type LinkFrameVerdict =
  | { embeddable: true }
  | { embeddable: false; reason: "x-frame-options" | "frame-ancestors" };

function normalizeOrigin(value: string): string | null {
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

function sourceAllowsOrigin(source: string, embedder: string | null) {
  if (source === "*") return true;
  if (!embedder) return false;
  const lowered = source.toLowerCase();
  if (lowered.startsWith("'")) return false; // 'self' and 'none' mean the page's own origin or nobody.
  const embedderUrl = new URL(embedder);
  if (/^[a-z][a-z0-9+.-]*:$/i.test(lowered)) {
    return embedderUrl.protocol === lowered;
  }
  const match =
    /^(?:([a-z][a-z0-9+.-]*):\/\/)?(\*\.)?([^/:]+)(?::(\d+|\*))?/i.exec(
      lowered,
    );
  if (!match) return false;
  const [, scheme, wildcard, host, port] = match;
  if (scheme && `${scheme}:` !== embedderUrl.protocol) return false;
  const hostname = embedderUrl.hostname.toLowerCase();
  const hostMatches = wildcard
    ? hostname.endsWith(`.${host}`)
    : hostname === host;
  if (!hostMatches) return false;
  if (port === "*") return true;
  const embedderPort =
    embedderUrl.port || (embedderUrl.protocol === "https:" ? "443" : "80");
  const sourcePort =
    port ||
    ((scheme ?? embedderUrl.protocol.slice(0, -1)) === "https" ? "443" : "80");
  return embedderPort === sourcePort;
}

/**
 * Decide from a response's headers whether `embedderOrigin` may frame it.
 * Follows the browser rule: CSP frame-ancestors, when present, wins over
 * X-Frame-Options.
 */
export function frameVerdictFromHeaders(
  headers: Headers,
  embedderOrigin: string | null,
): LinkFrameVerdict {
  const embedder = embedderOrigin ? normalizeOrigin(embedderOrigin) : null;
  const csp = headers.get("content-security-policy");
  if (csp) {
    const ancestors = csp
      .split(/[;,]/)
      .map((directive) => directive.trim().split(/\s+/))
      .find((tokens) => tokens[0]?.toLowerCase() === "frame-ancestors");
    if (ancestors) {
      const sources = ancestors.slice(1);
      return sources.some((source) => sourceAllowsOrigin(source, embedder))
        ? { embeddable: true }
        : { embeddable: false, reason: "frame-ancestors" };
    }
  }

  const xfo = headers.get("x-frame-options")?.trim().toLowerCase();
  if (xfo && (xfo.includes("deny") || xfo.includes("sameorigin"))) {
    return { embeddable: false, reason: "x-frame-options" };
  }
  return { embeddable: true };
}

export function isFramableUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Fetch only the headers of `url`. On a network error or timeout the answer is
 * "try the frame anyway": a wrong fallback would hide a page that works.
 */
export async function checkLinkFrame(
  url: string,
  embedderOrigin: string | null,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 5000,
): Promise<LinkFrameVerdict & { checked: boolean }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, {
      method: "GET",
      redirect: "follow",
      signal: controller.signal,
      headers: {
        accept: "text/html,application/xhtml+xml,*/*;q=0.8",
        "user-agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36",
      },
    });
    // Headers are all we need; drop the body.
    void response.body?.cancel().catch(() => {});
    return {
      ...frameVerdictFromHeaders(response.headers, embedderOrigin),
      checked: true,
    };
  } catch {
    return { embeddable: true, checked: false };
  } finally {
    clearTimeout(timer);
  }
}

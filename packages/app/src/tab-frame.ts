import type { TabDocumentMetadata } from "./tab-window-client";

// An HTML page's own server is another origin, so its frame may keep that
// origin (storage, same-origin requests). A page Roughdraft serves would share
// Roughdraft's origin, so it gets an opaque one. Neither may navigate the window.
export const STATIC_PAGE_SANDBOX =
  "allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-downloads";

export interface HtmlFrame {
  src: string;
  sandbox: string;
  /** The origin of the page's own server; null when Roughdraft serves it. */
  origin: string | null;
}

/** Null until the server has said where an HTML page loads from. */
export function buildHtmlFrame(
  path: string,
  metadata: TabDocumentMetadata | undefined,
): HtmlFrame | null {
  if (!metadata) return null;
  return metadata.backend
    ? {
        src: metadata.backend,
        sandbox: `${STATIC_PAGE_SANDBOX} allow-same-origin`,
        origin: new URL(metadata.backend).origin,
      }
    : {
        src: `/api/tab-page?${new URLSearchParams({ path })}`,
        sandbox: STATIC_PAGE_SANDBOX,
        origin: null,
      };
}

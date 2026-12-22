/**
 * The link split view: a click on a link in a document shows the target page
 * beside the document instead of leaving it. This module holds the one open
 * link and decides which links the view can show.
 */

export interface LinkSplitTarget {
  url: string;
  label: string;
}

export const LINK_SPLIT_FRAME_NAME = "roughdraft-link-split";
export const LINK_SPLIT_OPEN_MESSAGE = "roughdraft:link-split-open";

type Listener = () => void;

let current: LinkSplitTarget | null = null;
const listeners = new Set<Listener>();

function emit() {
  for (const listener of listeners) listener();
}

export const linkSplitStore = {
  get: () => current,
  subscribe(listener: Listener) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  open(target: LinkSplitTarget) {
    if (current?.url === target.url && current.label === target.label) return;
    current = target;
    emit();
  },
  close() {
    if (!current) return;
    current = null;
    emit();
  },
};

export type LinkClickAction =
  /** Show the page in the split view. */
  | { kind: "split"; url: string }
  /** Hand the link to the browser (mailto:, tel:, ...). */
  | { kind: "external"; url: string }
  /** Not a link the view can show; keep the old click-to-edit behaviour. */
  | { kind: "none" };

/**
 * Classify a resolved link target. Web pages, other review documents and
 * local files (served by the Roughdraft server) open in the split view.
 */
export function classifyLinkTarget(
  target: string,
  baseUrl: string,
): LinkClickAction {
  const value = target.trim();
  if (!value || value.startsWith("#")) return { kind: "none" };
  let url: URL;
  try {
    url = new URL(value, baseUrl);
  } catch {
    return { kind: "none" };
  }
  if (url.protocol === "http:" || url.protocol === "https:") {
    const base = new URL(baseUrl);
    const samePageAnchor =
      url.origin === base.origin &&
      url.pathname === base.pathname &&
      url.search === base.search &&
      url.hash !== "";
    if (samePageAnchor) return { kind: "none" };
    return { kind: "split", url: url.href };
  }
  if (url.protocol === "mailto:" || url.protocol === "tel:") {
    return { kind: "external", url: url.href };
  }
  return { kind: "none" };
}

/** A click that asks for a new browser tab rather than the split view. */
export function wantsNewTab(event: {
  button: number;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
}) {
  return event.button === 1 || event.metaKey || event.ctrlKey || event.shiftKey;
}

/** Is this document itself shown inside a split view? */
export function isInsideLinkSplitFrame() {
  try {
    return window.name === LINK_SPLIT_FRAME_NAME && window.parent !== window;
  } catch {
    return false;
  }
}

/**
 * Open `target` in the split view. A document already shown in a split view
 * asks the document around it, so views do not nest.
 */
export function openLinkInSplit(target: LinkSplitTarget) {
  if (isInsideLinkSplitFrame()) {
    window.parent.postMessage(
      { type: LINK_SPLIT_OPEN_MESSAGE, ...target },
      window.location.origin,
    );
    return;
  }
  linkSplitStore.open(target);
}

export function describeLinkHost(url: string) {
  try {
    const parsed = new URL(url);
    if (parsed.origin === window.location.origin) {
      const path = parsed.searchParams.get("path");
      if (path) return path.split("/").pop() || path;
    }
    return parsed.host.replace(/^www\./, "");
  } catch {
    return url;
  }
}

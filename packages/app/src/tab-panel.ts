/** The logic behind the tab window's document list. */

export const TAB_PANEL_STORAGE_KEY = "roughdraft:tab-panel";
/** Below this width the list starts hidden, unless the user chose otherwise. */
export const TAB_PANEL_AUTO_HIDE_WIDTH = 900;

/** Folders that say nothing about which project a document belongs to. */
const HOLDER_FOLDERS = new Set(["revisiones", ".context"]);

export function getDocumentFileTitle(path: string) {
  const leaf = path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
  return leaf.replace(/(?<=.)\.(md|markdown|html)$/i, "");
}

/**
 * The folder above `revisiones/` (or `.context/`) when the document is inside
 * one, else its parent folder.
 */
export function getDocumentProjectLabel(path: string) {
  const folders = path.split(/[\\/]/).filter(Boolean).slice(0, -1);
  const holder = folders.reduce(
    (found, name, index) => (HOLDER_FOLDERS.has(name) ? index : found),
    -1,
  );
  return (holder > 0 ? folders[holder - 1] : folders.at(-1)) ?? "";
}

export function isHtmlDocument(path: string) {
  return /\.html$/i.test(path);
}

export function isBlockingTitle(title: string) {
  return /^[^\p{L}\p{N}]*(blocking|bloqueante)(?![\p{L}\p{N}])/iu.test(title);
}

/** One choice for every tab window; storage that fails just forgets it. */
export function readTabPanelOpen(windowWidth: number) {
  try {
    const stored = window.localStorage.getItem(TAB_PANEL_STORAGE_KEY);
    if (stored === "open") return true;
    if (stored === "hidden") return false;
  } catch {}
  return windowWidth >= TAB_PANEL_AUTO_HIDE_WIDTH;
}

export function writeTabPanelOpen(open: boolean) {
  try {
    window.localStorage.setItem(
      TAB_PANEL_STORAGE_KEY,
      open ? "open" : "hidden",
    );
  } catch {}
}

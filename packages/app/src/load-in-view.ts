/**
 * When a load counts as seen by the reader, and which reloads were not theirs.
 */

/** How long a load has to stay in view before it counts as seen. */
export const LOAD_SEEN_AFTER_MS = 1_000;
const CHECK_INTERVAL_MS = 200;

/** A browser an agent or a test drives, not one a person reads. */
export function isAutomatedBrowser(): boolean {
  return (
    navigator.webdriver === true || /HeadlessChrome/.test(navigator.userAgent)
  );
}

/** Focus anywhere in the window: a tab window's documents sit in frames. */
function windowHasFocus(): boolean {
  try {
    return (window.top ?? window).document.hasFocus();
  } catch {
    return document.hasFocus();
  }
}

function isOnScreen(): boolean {
  // A frame in a hidden tab still says "visible", but has no size.
  return (
    document.visibilityState === "visible" &&
    window.innerWidth > 0 &&
    window.innerHeight > 0
  );
}

const READER_INPUT = ["pointermove", "pointerdown", "wheel", "keydown"];

/**
 * Calls `onSeen` once, after the page has been on screen for a moment with the
 * reader at it: the window has focus, or they moved, scrolled or typed in it.
 * Why not visibility alone: Orca reports its background tabs as visible.
 * Returns a cleanup that stops waiting.
 */
export function whenLoadSeen(onSeen: () => void): () => void {
  if (isAutomatedBrowser()) return () => {};

  let readerActed = false;
  let inViewSince: number | null = null;
  const handleInput = (event: Event) => {
    if (event.isTrusted) readerActed = true;
  };
  const stop = () => {
    clearInterval(timer);
    for (const type of READER_INPUT) {
      window.removeEventListener(type, handleInput, true);
    }
  };
  const check = () => {
    if (!isOnScreen() || !(readerActed || windowHasFocus())) {
      inViewSince = null;
      return;
    }
    inViewSince ??= Date.now();
    if (Date.now() - inViewSince < LOAD_SEEN_AFTER_MS) return;
    stop();
    onSeen();
  };
  for (const type of READER_INPUT) {
    window.addEventListener(type, handleInput, {
      capture: true,
      passive: true,
    });
  }
  const timer = setInterval(check, CHECK_INTERVAL_MS);
  check();
  return stop;
}

/**
 * Set in the tab's sessionStorage by whoever reloads it without the reader
 * asking (scripts/install-fork.sh), to a value that names that reload.
 */
export const AUTOMATIC_RELOAD_KEY = "roughdraft.automaticReload";
const LOAD_KEY_PREFIX = "roughdraft.load:";

interface LoadRecord {
  /** The colors of this load were seen, or carried over from one that was. */
  seen: boolean;
  automaticReload: string | null;
}

function readLoadRecord(path: string): LoadRecord | null {
  try {
    const raw = window.sessionStorage.getItem(`${LOAD_KEY_PREFIX}${path}`);
    return raw ? (JSON.parse(raw) as LoadRecord) : null;
  } catch {
    return null;
  }
}

function writeLoadRecord(path: string, record: LoadRecord) {
  try {
    window.sessionStorage.setItem(
      `${LOAD_KEY_PREFIX}${path}`,
      JSON.stringify(record),
    );
  } catch {
    // Without it an automatic reload counts as one of the reader's.
  }
}

const keptByPath = new Map<string, boolean>();

/**
 * Records that the tab loads the document, and says whether it was reloaded
 * automatically over colors the reader had in front of them: those stay.
 */
export function recordLoad(path: string): { keepColors: boolean } {
  // One answer per page: a second mount is not another load.
  const known = keptByPath.get(path);
  if (known !== undefined) return { keepColors: known };

  let automaticReload: string | null = null;
  try {
    automaticReload = window.sessionStorage.getItem(AUTOMATIC_RELOAD_KEY);
  } catch {}
  const previous = readLoadRecord(path);
  const keepColors =
    automaticReload !== null &&
    previous?.seen === true &&
    previous.automaticReload !== automaticReload;
  writeLoadRecord(path, { seen: keepColors, automaticReload });
  keptByPath.set(path, keepColors);
  return { keepColors };
}

export function recordLoadSeen(path: string) {
  const record = readLoadRecord(path);
  writeLoadRecord(path, {
    seen: true,
    automaticReload: record?.automaticReload ?? null,
  });
}

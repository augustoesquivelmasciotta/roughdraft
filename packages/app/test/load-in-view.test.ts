import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const DOC = "docs/a.md";

/** Each page load is a fresh copy of the module over the same tab storage. */
async function loadPage() {
  vi.resetModules();
  return import("../src/load-in-view");
}

function stub(target: object, key: string, value: unknown) {
  Object.defineProperty(target, key, { configurable: true, get: () => value });
}

describe("whenLoadSeen", () => {
  let focused: boolean;

  beforeEach(() => {
    vi.useFakeTimers();
    focused = true;
    vi.spyOn(document, "hasFocus").mockImplementation(() => focused);
    stub(document, "visibilityState", "visible");
    stub(navigator, "webdriver", false);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    for (const [target, key] of [
      [document, "visibilityState"],
      [navigator, "webdriver"],
    ] as const) {
      delete (target as unknown as Record<string, unknown>)[key];
    }
  });

  const wait = async () => {
    const page = await loadPage();
    const onSeen = vi.fn();
    const stop = page.whenLoadSeen(onSeen);
    return { onSeen, stop, after: page.LOAD_SEEN_AFTER_MS };
  };

  it("counts once, after a moment in view", async () => {
    const { onSeen, after } = await wait();
    vi.advanceTimersByTime(after - 200);
    expect(onSeen).not.toHaveBeenCalled();
    vi.advanceTimersByTime(5_000);
    expect(onSeen).toHaveBeenCalledTimes(1);
  });

  it("waits for a hidden page to be shown", async () => {
    stub(document, "visibilityState", "hidden");
    const { onSeen } = await wait();
    vi.advanceTimersByTime(60_000);
    expect(onSeen).not.toHaveBeenCalled();

    stub(document, "visibilityState", "visible");
    vi.advanceTimersByTime(2_000);
    expect(onSeen).toHaveBeenCalledTimes(1);
  });

  it("does not count a page that says visible with nobody at it, as Orca's background tabs do", async () => {
    focused = false;
    const { onSeen } = await wait();
    vi.advanceTimersByTime(60_000);
    expect(onSeen).not.toHaveBeenCalled();
  });

  it("does not count an automated browser", async () => {
    stub(navigator, "webdriver", true);
    const { onSeen } = await wait();
    vi.advanceTimersByTime(60_000);
    expect(onSeen).not.toHaveBeenCalled();
  });

  it("does not count a load that was left before that moment", async () => {
    const { onSeen, stop } = await wait();
    vi.advanceTimersByTime(400);
    stop();
    vi.advanceTimersByTime(60_000);
    expect(onSeen).not.toHaveBeenCalled();
  });
});

describe("recordLoad", () => {
  beforeEach(() => window.sessionStorage.clear());

  const markAutomatic = (page: { AUTOMATIC_RELOAD_KEY: string }, id: string) =>
    window.sessionStorage.setItem(page.AUTOMATIC_RELOAD_KEY, id);

  it("keeps the colors through an automatic reload, not through the reader's next one", async () => {
    const first = await loadPage();
    expect(first.recordLoad(DOC).keepColors).toBe(false);
    first.recordLoadSeen(DOC);
    markAutomatic(first, "install-1");

    const automatic = await loadPage();
    expect(automatic.recordLoad(DOC).keepColors).toBe(true);
    // A second mount of the same page is the same load.
    expect(automatic.recordLoad(DOC).keepColors).toBe(true);

    expect((await loadPage()).recordLoad(DOC).keepColors).toBe(false);
  });

  it("keeps them through several automatic reloads in a row", async () => {
    const first = await loadPage();
    first.recordLoad(DOC);
    first.recordLoadSeen(DOC);
    for (const id of ["install-1", "install-2"]) {
      markAutomatic(first, id);
      expect((await loadPage()).recordLoad(DOC).keepColors).toBe(true);
    }
  });

  it("has nothing to keep when the load before it was never seen", async () => {
    const first = await loadPage();
    first.recordLoad(DOC);
    markAutomatic(first, "install-1");
    expect((await loadPage()).recordLoad(DOC).keepColors).toBe(false);
  });
});

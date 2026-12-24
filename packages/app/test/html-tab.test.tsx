import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PageRoundState, PageRoundView } from "../src/page-round";
import { REVIEW_CLOSE_DELAY_MS } from "../src/review-finish";
import { TabWindow } from "../src/TabWindow";
import type { TabWindowCommand } from "../src/tab-window-client";
import { createMemoryStorage } from "./memory-storage";

const PAGE = "/docs/page.html";
const NOTES = "/docs/notes.md";
const PAGE_ORIGIN = "http://127.0.0.1:4100";
const ANSWER_TIMEOUT_MS = 2000;

describe("HTML page with a server of its own, in a tab", () => {
  let container: HTMLDivElement;
  let root: Root;
  let backend: string;
  let record: PageRoundView;
  let problem: string | null;
  let commands: TabWindowCommand[];
  let events: Record<string, unknown>[];
  let eventsFail: boolean;

  /** What the server records, as `roughdraft result` or an event would. */
  function setRecord(
    state: PageRoundState,
    change: Partial<PageRoundView> = {},
  ) {
    record = {
      ...record,
      line: null,
      state,
      sequence: record.sequence + 1,
      ...change,
    };
  }

  beforeEach(() => {
    vi.useFakeTimers();
    (
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    backend = `${PAGE_ORIGIN}/?token=t`;
    problem = null;
    commands = [];
    events = [];
    eventsFail = false;
    record = {
      path: PAGE,
      round: 1,
      state: "open",
      line: null,
      keepOpen: false,
      viewOnly: false,
      sequence: 1,
    };
    vi.spyOn(window, "close").mockImplementation(() => {});
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        if (url === "/api/tab-windows/poll") {
          const next = commands;
          commands = [];
          return Response.json({
            commands: next,
            queue: { count: 0, releaseAt: null },
            pages: { [PAGE]: record },
            pageAnswerTimeoutMs: ANSWER_TIMEOUT_MS,
          });
        }
        if (url === "/api/tabs/metadata") {
          return Response.json({
            documents: [
              {
                path: PAGE,
                backend,
                round: record.round,
                title: "Page",
                blocking: false,
              },
            ],
          });
        }
        if (url === "/api/page-check") return Response.json({ problem });
        if (url === "/api/page-round/event") {
          if (eventsFail) throw new TypeError("Failed to fetch");
          events.push(body);
          if (body.type === "finish") setRecord("saving");
          if (body.type === "finish-failed") {
            setRecord("not-saved", { line: body.reason });
          }
          return Response.json({ page: record });
        }
        return Response.json({}, { status: 404 });
      }),
    );
    vi.stubGlobal("localStorage", createMemoryStorage());
    window.localStorage.setItem("roughdraft:tab-panel", "hidden");
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    window.history.replaceState(null, "", "/");
  });

  const find = <T extends Element = HTMLElement>(testId: string) =>
    container.querySelector<T>(`[data-testid="${testId}"]`);
  const frame = () => find<HTMLIFrameElement>(`tab-window-frame-${PAGE}`);
  const button = () => find<HTMLButtonElement>(`html-tab-finish-${PAGE}`);
  const status = () => find(`html-tab-status-${PAGE}`)?.textContent;
  const tab = () => find(`tab-window-tab-${PAGE}`);

  async function advance(ms: number) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  }
  /** Long enough for the next poll to bring what the server recorded. */
  const nextPoll = () => advance(1500);

  async function open(...paths: string[]) {
    const params = new URLSearchParams({ window: "w1" });
    for (const path of paths.length > 0 ? paths : [PAGE]) {
      params.append("tab", path);
    }
    window.history.replaceState(null, "", `/tabs?${params}`);
    await act(async () => root.render(<TabWindow />));
    await advance(0);
    const target = frame()?.contentWindow;
    return target ? vi.spyOn(target, "postMessage") : null;
  }

  async function fromPage(
    data: unknown,
    {
      origin = PAGE_ORIGIN,
      source = frame()?.contentWindow ?? null,
    }: { origin?: string; source?: Window | null } = {},
  ) {
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent("message", { data, origin, source }),
      );
    });
    await advance(0);
  }

  const ready = (change = {}) => ({
    type: "roughdraft:page-ready",
    version: 1,
    canFinish: true,
    ...change,
  });

  async function press() {
    await act(async () => button()?.click());
    await advance(0);
  }

  it("shows the finish button and the hint once the page is ready", async () => {
    const posted = await open();
    expect(button()).toBeNull();

    await fromPage(ready({ canFinish: false, hint: "2 questions left" }));

    expect(posted).toHaveBeenCalledWith(
      { type: "roughdraft:host-ready", version: 1 },
      PAGE_ORIGIN,
    );
    expect(button()?.textContent).toBe("I'm done");
    expect(button()?.disabled).toBe(true);
    expect(find(`html-tab-hint-${PAGE}`)?.textContent).toBe("2 questions left");

    await fromPage(ready());
    expect(button()?.disabled).toBe(false);
    expect(find(`html-tab-hint-${PAGE}`)).toBeNull();
  });

  it("goes from saving to saved, and closes after the pause", async () => {
    const posted = await open(PAGE, NOTES);
    await fromPage(ready());

    await press();
    expect(posted).toHaveBeenLastCalledWith(
      { type: "roughdraft:finish" },
      PAGE_ORIGIN,
    );
    expect(events).toEqual([{ path: PAGE, round: 1, type: "finish" }]);
    expect(button()?.disabled).toBe(true);
    expect(status()).toBe("Saving…");

    setRecord("saved", { line: "3 choices stored." });
    await nextPoll();
    expect(status()).toBe("Saved. 3 choices stored.");
    expect(button()).toBeNull();
    // The reviewer sees the line: the next document waits.
    expect(tab()?.getAttribute("data-active")).toBe("true");

    await advance(REVIEW_CLOSE_DELAY_MS - 100);
    expect(tab()).not.toBeNull();
    await advance(200);
    expect(tab()).toBeNull();
    expect(events).toHaveLength(1);
  });

  it.each([
    ["partly-saved", {}, "Partly saved: 1 of 3 applied"],
    ["saved", { keepOpen: true }, "Saved. 1 of 3 applied"],
    ["saved", { viewOnly: true }, "Saved. 1 of 3 applied"],
  ] as const)("stays open when %s %o", async (state, change, line) => {
    setRecord(state, { line: "1 of 3 applied", ...change });
    const posted = await open();
    await fromPage(ready());
    await advance(REVIEW_CLOSE_DELAY_MS * 3);

    expect(status()).toBe(line);
    expect(button()).toBeNull();
    // The page still hides its own button.
    expect(posted).toHaveBeenCalledWith(
      { type: "roughdraft:host-ready", version: 1 },
      PAGE_ORIGIN,
    );
  });

  it("shows why it was not saved and lets the reviewer try again", async () => {
    await open();
    await fromPage(ready());
    await press();

    await fromPage({ type: "roughdraft:finish-failed", reason: "disk full." });

    expect(events.at(-1)).toMatchObject({
      type: "finish-failed",
      reason: "disk full.",
    });
    expect(status()).toBe("Not saved: disk full. Try again");
    expect(button()?.disabled).toBe(false);
    await advance(REVIEW_CLOSE_DELAY_MS * 2);
    expect(tab()).not.toBeNull();

    await press();
    expect(status()).toBe("Saving…");
  });

  it("asks the page to finish only once for a double click", async () => {
    const posted = await open();
    await fromPage(ready());

    // Roughdraft has not answered the first press when the second one comes.
    act(() => button()?.click());
    act(() => button()?.click());
    await advance(0);

    expect(events.map((event) => event.type)).toEqual(["finish"]);
    expect(
      posted?.mock.calls.filter(
        ([message]) => message.type === "roughdraft:finish",
      ),
    ).toHaveLength(1);
  });

  it("does not ask the page to finish when Roughdraft cannot record it", async () => {
    const posted = await open();
    await fromPage(ready());
    eventsFail = true;

    await press();

    expect(status()).toBe("Not saved: Roughdraft does not answer. Try again");
    expect(posted).not.toHaveBeenCalledWith(
      { type: "roughdraft:finish" },
      PAGE_ORIGIN,
    );
  });

  it("gives up on a silent page only after the last sign of work", async () => {
    await open();
    await fromPage(ready());
    await press();
    // The server never settles it here: the tab's own timer is the last resort.
    for (let i = 0; i < 4; i += 1) {
      await advance(ANSWER_TIMEOUT_MS);
      await fromPage({ type: "roughdraft:working" });
    }
    expect(status()).toBe("Saving…");

    await advance(ANSWER_TIMEOUT_MS + 5100);
    expect(status()).toBe("Not saved: no answer from the page. Try again");

    setRecord("saved");
    await nextPoll();
    expect(status()).toBe("Saved.");
  });

  it.each([
    ["another origin", { origin: "https://evil.example" }],
    ["a frame inside the page", { source: window }],
  ])("ignores messages from %s", async (_name, sender) => {
    const posted = await open();

    await fromPage(ready(), sender);

    expect(button()).toBeNull();
    expect(posted).not.toHaveBeenCalled();
  });

  it("does not believe a page that says it was saved", async () => {
    await open();
    await fromPage(ready());

    await fromPage({ type: "roughdraft:saved" });
    await fromPage({ type: "roughdraft:result", state: "saved" });

    expect(events).toEqual([]);
    expect(button()?.disabled).toBe(false);
  });

  it("records a page the reviewer closes, not one closed by a command", async () => {
    await open(PAGE, NOTES);
    commands = [{ type: "close", path: PAGE }];
    await nextPoll();
    expect(tab()).toBeNull();
    expect(events).toEqual([]);

    commands = [{ type: "add", tabs: [{ path: PAGE }] }];
    await nextPoll();
    await act(async () => find(`tab-window-close-${PAGE}`)?.click());
    await advance(0);
    expect(tab()).toBeNull();
    expect(events).toEqual([{ path: PAGE, round: 1, type: "dismissed" }]);
  });

  it("loads the page again for a new round, also while the last one closes", async () => {
    await open(PAGE, NOTES);
    setRecord("saved");
    await nextPoll();
    const old = frame();

    setRecord("open", { round: 2 });
    await nextPoll();
    await advance(REVIEW_CLOSE_DELAY_MS * 2);

    expect(tab()).not.toBeNull();
    expect(frame()).not.toBeNull();
    expect(frame()).not.toBe(old);
  });

  it("brings back a page that closed itself while it was opened again without focus", async () => {
    setRecord("saved");
    await open(PAGE, NOTES);
    await advance(REVIEW_CLOSE_DELAY_MS + 100);
    expect(tab()).toBeNull();

    setRecord("open", { round: 2 });
    commands = [{ type: "refresh", path: PAGE }];
    await nextPoll();
    expect(tab()).not.toBeNull();
    expect(tab()?.getAttribute("data-active")).toBe("false");
  });

  it("says when the page's server cannot show it, and tries again", async () => {
    problem = "The page's server does not answer.";
    await open();

    expect(frame()).toBeNull();
    expect(find(`html-tab-problem-${PAGE}`)?.textContent).toContain(problem);

    problem = null;
    await act(async () => find(`html-tab-retry-${PAGE}`)?.click());
    await advance(0);
    expect(frame()?.getAttribute("src")).toBe(backend);
  });

  it("checks the server again when the page is opened again", async () => {
    problem = "The page's server does not answer.";
    await open();
    problem = null;

    commands = [{ type: "refresh", path: PAGE }];
    await nextPoll();
    await advance(0);
    const shown = frame();
    expect(shown).not.toBeNull();

    // A page that is shown is not taken away, marks and all.
    problem = "The page's server does not answer.";
    commands = [{ type: "focus", path: PAGE }];
    await nextPoll();
    await advance(0);
    expect(frame()).toBe(shown);
  });

  it("lets the page keep its origin, open popups and write the clipboard", async () => {
    await open();

    expect(frame()?.getAttribute("sandbox")?.split(" ")).toEqual(
      expect.arrayContaining(["allow-same-origin", "allow-popups"]),
    );
    expect(frame()?.getAttribute("allow")).toContain("clipboard-write");
  });
});

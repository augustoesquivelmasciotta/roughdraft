import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type PageRoundChange, PageRoundStore } from "./page-rounds.js";

describe("the record of an HTML page's rounds", () => {
  let dir: string;
  let page: string;
  let now: number;
  let store: PageRoundStore;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "roughdraft-rounds-"));
    page = path.join(dir, "x.html");
    now = Date.parse("2026-12-24T10:00:00.000Z");
    store = newStore();
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const newStore = () =>
    new PageRoundStore(path.join(dir, "state"), { now: () => now });
  const expectOk = (change: PageRoundChange) => {
    if (!change.ok) throw new Error(change.error);
    return change.view;
  };
  const finish = () => expectOk(store.apply(page, 1, { type: "finish" }));

  it("keeps a round through finish, a restart and the page server's result", () => {
    expect(store.open(page)).toMatchObject({ round: 1, state: "open" });
    expect(finish().state).toBe("saving");

    const restarted = newStore();
    now += 1_000;
    expectOk(
      restarted.report(page, {
        state: "saved",
        line: " 3 tasks\ncreated ",
        answerFile: "/tmp/a.json",
      }),
    );

    expect(store.get(page)).toMatchObject({
      round: 1,
      state: "saved",
      line: "3 tasks created",
      answerFile: "/tmp/a.json",
      at: "2026-12-24T10:00:01.000Z",
    });
    expect(fs.readdirSync(dir)).toEqual(["state"]);
  });

  it("goes on with an unfinished round, shows a finished one, and adds one only when asked", () => {
    store.open(page);
    expect(store.open(page)).toMatchObject({ round: 1, viewOnly: false });

    expectOk(store.report(page, { state: "partly-saved", line: "1 failed" }));
    expect(store.open(page)).toMatchObject({
      round: 1,
      state: "partly-saved",
      viewOnly: true,
    });

    expect(store.open(page, { newRound: true })).toMatchObject({
      round: 2,
      state: "open",
      line: null,
      viewOnly: false,
    });
  });

  it("records a closed unfinished tab as dismissed, and open brings the same round back", () => {
    store.open(page);
    expectOk(store.apply(page, 1, { type: "dismissed" }));
    expect(store.get(page)?.state).toBe("dismissed");

    expect(store.open(page)).toMatchObject({ round: 1, state: "open" });
  });

  it("does not turn a finished round into a dismissed one", () => {
    store.open(page);
    expectOk(store.report(page, { state: "partly-saved" }));
    expectOk(store.apply(page, 1, { type: "dismissed" }));
    expect(store.get(page)?.state).toBe("partly-saved");
  });

  it("gives up 30 s after the last sign of life, and a late result still counts", () => {
    store.open(page);
    finish();
    now += 25_000;
    expectOk(store.apply(page, 1, { type: "working" }));
    now += 29_000;
    expect(store.get(page)?.state).toBe("saving");
    now += 1_000;
    expect(store.get(page)).toMatchObject({
      state: "not-saved",
      line: "no answer from the page",
      at: "2026-12-24T10:00:55.000Z",
    });

    // A page that is only slow is saving again.
    expectOk(store.apply(page, 1, { type: "working" }));
    expect(store.get(page)?.state).toBe("saving");
    now += 60_000;
    expectOk(store.report(page, { state: "saved" }));
    expect(store.get(page)?.state).toBe("saved");
  });

  it("lets the result decide when the tab closes while the answer is on its way", () => {
    store.open(page);
    finish();
    expectOk(store.apply(page, 1, { type: "dismissed" }));
    expect(store.get(page)?.state).toBe("saving");

    now += 30_000;
    expect(store.get(page)?.state).toBe("dismissed");
    expectOk(store.report(page, { state: "saved" }));
    expect(store.get(page)?.state).toBe("saved");
  });

  it("still takes the result of a finished page that was closed after the wait gave up", () => {
    store.open(page);
    finish();
    now += 30_000;
    expect(store.get(page)?.state).toBe("not-saved");
    expectOk(store.apply(page, 1, { type: "dismissed" }));

    expectOk(store.report(page, { state: "saved", line: "3 tasks" }));
    expect(store.get(page)).toMatchObject({ state: "saved", line: "3 tasks" });
  });

  it("returns to the button after a failed send, with the reason", () => {
    store.open(page);
    finish();
    expectOk(
      store.apply(page, 1, { type: "finish-failed", reason: "Pick a date" }),
    );
    expect(store.get(page)).toMatchObject({
      state: "not-saved",
      line: "Pick a date",
    });
    expect(finish()).toMatchObject({ state: "saving", line: null });
  });

  it("refuses a result with no round to take it", () => {
    const refused = (state: "saved" | "not-saved") => {
      const change = store.report(page, { state });
      return change.ok ? null : change.error;
    };
    expect(refused("saved")).toContain("No review of");
    store.open(page);
    store.apply(page, 1, { type: "dismissed" });
    expect(refused("saved")).toContain("closed without finishing");
    store.open(page);
    store.report(page, { state: "partly-saved" });
    expect(refused("not-saved")).toContain("already stored");
    store.report(page, { state: "saved" });
    expect(refused("saved")).toContain("already saved");
  });

  it("refuses a finish from a tab that shows an earlier round", () => {
    store.open(page);
    store.open(page, { newRound: true });
    expect(store.apply(page, 1, { type: "finish" })).toEqual({
      ok: false,
      error: "The page is on round 2",
    });
  });

  describe("waiting", () => {
    const wait = (afterSequence?: number) =>
      store.wait({ path: page, afterSequence, timeoutMs: 0 });

    it("returns only what ends after it started, unless it starts from 0", async () => {
      store.open(page);
      store.report(page, { state: "saved", line: "ok" });

      expect((await wait()).end).toBeNull();
      expect((await wait(0)).end).toMatchObject({ state: "saved", line: "ok" });
    });

    it("picks up between two polls what ended in the gap", async () => {
      store.open(page);
      const { sequence } = await wait();
      store.apply(page, 1, { type: "dismissed" });
      expect((await wait(sequence)).end).toMatchObject({ state: "dismissed" });
    });

    it("ends once when the save fails after the reviewer closed the tab", async () => {
      const { sequence } = store.open(page);
      finish();
      store.apply(page, 1, { type: "dismissed" });
      expectOk(store.report(page, { state: "not-saved", line: "disk full" }));
      const { end } = await wait(sequence);
      expect(end).toMatchObject({ state: "dismissed", line: "disk full" });

      // The page's server may try again: the same news does not end a wait.
      expectOk(store.report(page, { state: "not-saved", line: "disk full" }));
      expect((await wait(end?.sequence)).end).toBeNull();
      expectOk(store.report(page, { state: "saved" }));
      expect((await wait(end?.sequence)).end?.state).toBe("saved");
    });

    it("does not end on a failed save", async () => {
      const { sequence } = store.open(page);
      finish();
      store.report(page, { state: "not-saved", line: "disk full" });
      expect((await wait(sequence)).end).toBeNull();
    });
  });
});

/**
 * The record of each HTML page's review: which round it is on and how that
 * round ended.
 *
 * A page has its own server, which stores the answer and applies what it can.
 * That server alone reports `saved` and `partly-saved` (`roughdraft result`);
 * the tab window reports what the reviewer did. The record holds no answers,
 * only the state, one line and the path of the answer file. It lives in the
 * server's state directory, one file per page path, so `x.md` and `x.html`
 * never share one and nothing is written next to the page.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const PAGE_ROUNDS_DIR = "page-rounds";

/** With nothing heard for this long after a finish, nobody is answering. */
export const PAGE_ANSWER_TIMEOUT_MS = 30_000;
export const PAGE_ANSWER_TIMEOUT_ENV = "ROUGHDRAFT_PAGE_ANSWER_TIMEOUT_MS";

const NO_ANSWER_LINE = "no answer from the page";
const MAX_LINE_LENGTH = 300;
const WAIT_CHECK_MS = 500;
const MAX_WAIT_MS = 300_000;

export type PageResultState = "saved" | "partly-saved" | "not-saved";
export type PageRoundState = "open" | "saving" | "dismissed" | PageResultState;

export interface PageRound {
  round: number;
  state: PageRoundState;
  /** The result line, or why it was not saved. */
  line: string | null;
  answerFile: string | null;
  /** When the state last changed. */
  at: string;
  openedAt: string;
  /** The tab stays open after `saved`. */
  keepOpen: boolean;
}

/** How a round ended: what `watch` returns. */
export interface PageRoundEnd {
  path: string;
  round: number;
  state: "saved" | "partly-saved" | "dismissed";
  line: string | null;
  answerFile: string | null;
  at: string;
  sequence: number;
}

interface PageRecord {
  path: string;
  /** Counts state changes and never goes back, also across restarts. */
  sequence: number;
  current: PageRound;
  history: PageRound[];
  lastEnd: PageRoundEnd | null;
  /** The finished round was opened again, to look at it. */
  viewOnly: boolean;
  /** Last sign of life while saving: the finish, or the page's `working`. */
  activityAt: string | null;
  /** The reviewer closed the tab after sending, before any result came. */
  closedWhileSaving: boolean;
  /** `not-saved` only because nothing was heard. */
  noAnswer: boolean;
}

/** What the API and the tab window see of a record. */
export interface PageRoundView extends PageRound {
  path: string;
  sequence: number;
  viewOnly: boolean;
}

export type PageRoundEvent =
  | { type: "finish" }
  | { type: "working" }
  | { type: "finish-failed"; reason: string | null }
  | { type: "dismissed" };

export type PageRoundChange =
  | { ok: true; view: PageRoundView }
  | { ok: false; error: string };

export function isPageResultState(value: unknown): value is PageResultState {
  return value === "saved" || value === "partly-saved" || value === "not-saved";
}

export function isFinishedPageState(state: PageRoundState): boolean {
  return state === "saved" || state === "partly-saved";
}

export function resolvePageAnswerTimeoutMs(
  env: NodeJS.ProcessEnv = process.env,
): number {
  const configured = Number(env[PAGE_ANSWER_TIMEOUT_ENV]);
  return Number.isFinite(configured) && configured > 0
    ? configured
    : PAGE_ANSWER_TIMEOUT_MS;
}

function normalize(pagePath: string): string {
  return path.resolve(pagePath).normalize("NFC");
}

function cleanLine(value: string | null | undefined): string | null {
  const line = value?.replace(/\s+/g, " ").trim();
  return line ? line.slice(0, MAX_LINE_LENGTH) : null;
}

export interface PageRoundStoreOptions {
  answerTimeoutMs?: number;
  now?: () => number;
}

export class PageRoundStore {
  readonly answerTimeoutMs: number;
  private readonly dir: string;
  private readonly now: () => number;

  constructor(stateDir: string, options: PageRoundStoreOptions = {}) {
    this.dir = path.join(stateDir, PAGE_ROUNDS_DIR);
    this.answerTimeoutMs = options.answerTimeoutMs ?? PAGE_ANSWER_TIMEOUT_MS;
    this.now = options.now ?? Date.now;
  }

  get(pagePath: string): PageRoundView | null {
    const record = this.load(pagePath);
    return record ? view(record) : null;
  }

  /** Every page with a record, read without writing (the CLI has no server). */
  list(): PageRoundView[] {
    let files: string[];
    try {
      files = fs.readdirSync(this.dir);
    } catch {
      return [];
    }
    return files
      .filter((name) => name.endsWith(".json"))
      .flatMap((name) => {
        const record = this.read(path.join(this.dir, name));
        return record ? [view(this.settle(record))] : [];
      });
  }

  /**
   * The page is being opened. An unfinished round goes on, a dismissed one is
   * open again, and a finished one is only shown. Only `newRound` adds one.
   */
  open(pagePath: string, options: { newRound?: boolean } = {}): PageRoundView {
    const record = this.load(pagePath);
    const at = new Date(this.now()).toISOString();
    if (!record || options.newRound) {
      return this.save({
        path: normalize(pagePath),
        sequence: (record?.sequence ?? 0) + 1,
        current: {
          round: (record?.current.round ?? 0) + 1,
          state: "open",
          line: null,
          answerFile: null,
          at,
          openedAt: at,
          keepOpen: false,
        },
        history: record ? [...record.history, record.current] : [],
        lastEnd: record?.lastEnd ?? null,
        viewOnly: false,
        activityAt: null,
        closedWhileSaving: false,
        noAnswer: false,
      });
    }
    if (isFinishedPageState(record.current.state)) {
      return this.save({ ...record, viewOnly: true });
    }
    if (record.current.state === "dismissed") {
      return this.save(moveTo(record, "open", { at }));
    }
    return this.save({ ...record, closedWhileSaving: false });
  }

  /** What the tab window saw. It can never report a page as saved. */
  apply(
    pagePath: string,
    round: number,
    event: PageRoundEvent,
  ): PageRoundChange {
    const record = this.load(pagePath);
    if (!record) return { ok: false, error: "This page has no review open" };
    const { state } = record.current;
    if (record.current.round !== round) {
      return {
        ok: false,
        error: `The page is on round ${record.current.round}`,
      };
    }
    if (isFinishedPageState(state)) {
      // Closing a finished tab is not a dismissal.
      return event.type === "finish"
        ? { ok: false, error: `Round ${round} is already finished` }
        : { ok: true, view: view(record) };
    }
    const at = new Date(this.now()).toISOString();

    if (event.type === "finish") {
      return this.accept(moveTo(record, "saving", { at, activityAt: at }));
    }
    if (event.type === "working") {
      if (state === "saving") {
        return this.accept({ ...record, activityAt: at });
      }
      // Slower than the timeout, but there after all.
      return state === "not-saved" && record.noAnswer
        ? this.accept(moveTo(record, "saving", { at, activityAt: at }))
        : { ok: true, view: view(record) };
    }
    if (event.type === "finish-failed") {
      return state === "saving"
        ? this.accept(
            moveTo(record, "not-saved", { at, line: cleanLine(event.reason) }),
          )
        : { ok: true, view: view(record) };
    }
    // The answer was sent before the tab closed: its result decides, and
    // `settle` records the dismissal when none comes.
    return state === "saving"
      ? this.accept({ ...record, closedWhileSaving: true })
      : this.accept({
          ...moveTo(record, "dismissed", { at }),
          // The answer was sent, only its result is late: it still counts.
          closedWhileSaving: record.noAnswer || record.closedWhileSaving,
        });
  }

  /** What the page's own server says became of the answer. */
  report(
    pagePath: string,
    result: {
      state: PageResultState;
      line?: string | null;
      answerFile?: string | null;
      keepOpen?: boolean;
    },
  ): PageRoundChange {
    const record = this.load(pagePath);
    if (!record) {
      return {
        ok: false,
        error: `No review of ${normalize(pagePath)} is open in Roughdraft`,
      };
    }
    const { state, round } = record.current;
    if (state === "saved") {
      return { ok: false, error: `Round ${round} is already saved` };
    }
    if (state === "partly-saved" && result.state === "not-saved") {
      return {
        ok: false,
        error: `Round ${round} is partly saved: its answer is already stored`,
      };
    }
    if (state === "dismissed" && !record.closedWhileSaving) {
      return {
        ok: false,
        error: `Round ${round} was closed without finishing`,
      };
    }
    if (record.closedWhileSaving && result.state === "not-saved") {
      // Nothing was stored and no tab is left to try again in: the reviewer
      // left without finishing, and whoever waits has to know.
      return state === "dismissed"
        ? { ok: true, view: view(record) }
        : this.accept({
            ...moveTo(record, "dismissed", {
              at: new Date(this.now()).toISOString(),
              line: cleanLine(result.line),
            }),
            closedWhileSaving: true,
          });
    }
    return this.accept({
      ...moveTo(record, result.state, {
        at: new Date(this.now()).toISOString(),
        line: cleanLine(result.line),
        answerFile: result.answerFile ?? null,
        keepOpen: result.keepOpen === true,
      }),
      viewOnly: false,
    });
  }

  /**
   * Waits for a round to end after `afterSequence` (left out: from now on).
   * Sequence 0 means "also one that already finished".
   */
  async wait(options: {
    path: string;
    afterSequence?: number;
    timeoutMs?: number;
    signal?: AbortSignal;
  }): Promise<{ end: PageRoundEnd | null; sequence: number }> {
    const deadline =
      this.now() + Math.min(options.timeoutMs ?? MAX_WAIT_MS, MAX_WAIT_MS);
    const first = this.load(options.path);
    if (
      options.afterSequence === 0 &&
      first?.lastEnd &&
      isFinishedPageState(first.current.state)
    ) {
      return { end: first.lastEnd, sequence: first.sequence };
    }
    const after = options.afterSequence || (first?.sequence ?? 0);
    while (true) {
      const record = this.load(options.path);
      const sequence = record?.sequence ?? 0;
      if (record?.lastEnd && record.lastEnd.sequence > after) {
        return { end: record.lastEnd, sequence };
      }
      const remaining = deadline - this.now();
      if (remaining <= 0 || options.signal?.aborted) {
        return { end: null, sequence };
      }
      await new Promise((resolve) =>
        setTimeout(resolve, Math.min(WAIT_CHECK_MS, remaining)),
      );
    }
  }

  // --- internals ---

  /** Turns a wait nobody answered into its outcome. */
  private settle(record: PageRecord): PageRecord {
    if (record.current.state !== "saving" || !record.activityAt) return record;
    const since = Date.parse(record.activityAt);
    if (this.now() - since < this.answerTimeoutMs) return record;
    const at = new Date(since + this.answerTimeoutMs).toISOString();
    return record.closedWhileSaving
      ? { ...moveTo(record, "dismissed", { at }), closedWhileSaving: true }
      : {
          ...moveTo(record, "not-saved", { at, line: NO_ANSWER_LINE }),
          noAnswer: true,
        };
  }

  private load(pagePath: string): PageRecord | null {
    const record = this.read(this.fileFor(pagePath));
    if (!record) return null;
    const settled = this.settle(record);
    if (settled !== record) this.save(settled);
    return settled;
  }

  private accept(record: PageRecord): PageRoundChange {
    return { ok: true, view: this.save(record) };
  }

  private save(record: PageRecord): PageRoundView {
    const file = this.fileFor(record.path);
    const temp = `${file}.${process.pid}.tmp`;
    fs.mkdirSync(this.dir, { recursive: true });
    fs.writeFileSync(temp, `${JSON.stringify(record, null, 2)}\n`, {
      mode: 0o600,
    });
    fs.renameSync(temp, file);
    return view(record);
  }

  private read(file: string): PageRecord | null {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as PageRecord;
      return typeof parsed?.path === "string" &&
        typeof parsed.sequence === "number" &&
        typeof parsed.current?.round === "number" &&
        typeof parsed.current.state === "string"
        ? parsed
        : null;
    } catch {
      return null;
    }
  }

  private fileFor(pagePath: string): string {
    const hash = crypto
      .createHash("sha256")
      .update(normalize(pagePath))
      .digest("hex");
    return path.join(this.dir, `${hash.slice(0, 32)}.json`);
  }
}

function moveTo(
  record: PageRecord,
  state: PageRoundState,
  change: {
    at: string;
    line?: string | null;
    answerFile?: string | null;
    keepOpen?: boolean;
    activityAt?: string;
  },
): PageRecord {
  const sequence = record.sequence + 1;
  const current: PageRound = {
    ...record.current,
    state,
    at: change.at,
    line: change.line ?? null,
    answerFile: change.answerFile ?? null,
    keepOpen: change.keepOpen ?? false,
  };
  return {
    ...record,
    sequence,
    current,
    lastEnd:
      state === "saved" || state === "partly-saved" || state === "dismissed"
        ? {
            path: record.path,
            round: current.round,
            state,
            line: current.line,
            answerFile: current.answerFile,
            at: current.at,
            sequence,
          }
        : record.lastEnd,
    activityAt: change.activityAt ?? null,
    closedWhileSaving: false,
    noAnswer: false,
  };
}

function view(record: PageRecord): PageRoundView {
  return {
    ...record.current,
    path: record.path,
    sequence: record.sequence,
    viewOnly: record.viewOnly,
  };
}

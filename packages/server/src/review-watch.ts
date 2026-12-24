/**
 * Waiting for "Done Reviewing" without a single never-ending request.
 *
 * Node's fetch (undici) gives up when response headers take longer than
 * 300 s, and the server caps any wait at 300 s. Long reviews are therefore
 * waited on with a series of bounded long-polls: each one asks the server to
 * answer within `MAX_REVIEW_POLL_SECONDS`, and the next one continues from the
 * event sequence the previous one reported, so no event is missed between
 * polls. Transient connection failures (for example a server restart) are
 * retried for a while instead of ending the wait. The first poll after a
 * failure answers at once, so a restarted server (a new `instanceId`, whose
 * event sequence starts over) is noticed before a long poll waits on a
 * cursor that means nothing to it.
 */

/** Longest single wait, safely below undici's 300 s headers timeout. */
export const MAX_REVIEW_POLL_SECONDS = 240;

/** Extra time a poll may take before the client gives up on it. */
const POLL_GRACE_SECONDS = 30;

/**
 * Backoff between retries after a failed poll; the last delay repeats. Kept
 * short: while the CLI is between retries the restarted server has no
 * watcher, and an "I'm done" in that gap is not delivered.
 */
const RETRY_DELAYS_MS = [1_000, 2_000, 3_000];

/** Give up after this long without a successful poll, unless told otherwise. */
const DEFAULT_FAILURE_WINDOW_MS = 120_000;

/**
 * When an overall timeout is set, a poll that has not answered this long after
 * the deadline is a hung connection: the server answers a poll at its own
 * timeout, so waiting longer cannot help. Without it a stuck socket kept the
 * watcher alive for the whole poll grace (30 s) and then another round.
 */
const DEADLINE_HANG_SLACK_MS = 1_500;

/** How often the wall clock is compared with the deadline during a poll. */
const WATCHDOG_INTERVAL_MS = 1_000;

export interface ReviewWatchTarget {
  projectPath: string;
  path: string;
  batchWindowSeconds: number;
  /** Also wake on `comment.added` events (new reviewer comments and replies). */
  includeComments?: boolean;
}

export interface ReviewWatchPayload {
  events?: unknown[];
  timedOut?: boolean;
  nextSequence?: number;
  instanceId?: string;
  [key: string]: unknown;
}

export interface WaitForReviewEventsOptions {
  fetchImpl: typeof fetch;
  serverUrl: string | URL;
  target: ReviewWatchTarget;
  /** Overall wait in seconds; omitted means wait until the review is done. */
  timeoutSeconds?: number;
  /** Start from events that already happened after this sequence. */
  afterSequence?: number;
  /** Ignore events that happened before the wait started (default). */
  fromNow?: boolean;
  headers?: Record<string, string>;
  /** How long the server may stay unreachable before the wait gives up. */
  failureWindowMs?: number;
  /**
   * Aborts the wait. The error thrown is a ReviewWatchServerChangedError
   * carrying the signal's reason (a string or an Error message).
   */
  signal?: AbortSignal;
  /** Sequences are kept on disk: a restarted server goes on counting. */
  durableSequence?: boolean;
  /** A server restart (a new instanceId) ends the wait instead of continuing. */
  failOnRestart?: boolean;
  /** Called once when a poll first fails to reach the server. */
  onConnectionLost?: () => void;
  /** Called when a poll succeeds again after a lost connection. */
  onReconnected?: () => void;
  now?: () => number;
  sleep?: (milliseconds: number) => Promise<void>;
}

function defaultSleep(milliseconds: number) {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, milliseconds);
  });
}

class ReviewWatchHttpError extends Error {}

/**
 * The server stopped answering mid-wait and did not come back within the
 * failure window. Callers report it as `disconnected` instead of crashing.
 */
export class ReviewWatchConnectionLostError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = "ReviewWatchConnectionLostError";
  }
}

/**
 * The server this wait was bound to is no longer the one serving it: it
 * restarted, or the caller (a watchdog on the state file) told the wait to
 * stop. The message says why and is meant to be shown as is.
 */
export class ReviewWatchServerChangedError extends Error {
  /** True when the server answered as a different instance (a restart). */
  readonly restarted: boolean;

  constructor(message: string, options: { restarted?: boolean } = {}) {
    super(message);
    this.name = "ReviewWatchServerChangedError";
    this.restarted = options.restarted ?? false;
  }
}

function abortReasonMessage(signal: AbortSignal): string {
  const reason: unknown = signal.reason;
  if (reason instanceof Error) return reason.message;
  if (typeof reason === "string" && reason.length > 0) return reason;
  return "The wait was aborted.";
}

export async function waitForReviewEvents(
  options: WaitForReviewEventsOptions,
): Promise<ReviewWatchPayload> {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? defaultSleep;
  const deadline =
    options.timeoutSeconds === undefined
      ? null
      : now() + options.timeoutSeconds * 1000;
  let fromNow = options.fromNow ?? true;
  let afterSequence = options.afterSequence ?? 0;
  let failingSince: number | null = null;
  let failures = 0;
  const failureWindowMs = options.failureWindowMs ?? DEFAULT_FAILURE_WINDOW_MS;
  let knownInstanceId: string | null = null;
  let reprime = false;

  while (true) {
    const remainingSeconds =
      deadline === null
        ? Number.POSITIVE_INFINITY
        : Math.max(0, (deadline - now()) / 1000);
    // The first poll of a durable record only reads where it stands, so that
    // a restart during the wait cannot hide what changed meanwhile.
    const pollSeconds =
      reprime || (options.durableSequence && fromNow)
        ? 0
        : Math.min(MAX_REVIEW_POLL_SECONDS, remainingSeconds);
    const body = {
      ...options.target,
      timeoutSeconds: pollSeconds,
      fromNow,
      ...(fromNow ? {} : { afterSequence }),
    };

    if (options.signal?.aborted) {
      throw new ReviewWatchServerChangedError(
        abortReasonMessage(options.signal),
      );
    }

    let payload: ReviewWatchPayload;
    const poll = new AbortController();
    const onCallerAbort = () => poll.abort(options.signal?.reason);
    options.signal?.addEventListener("abort", onCallerAbort, { once: true });
    // A poll never outlives the overall deadline by more than the slack: a
    // hung connection ends the wait instead of holding the process.
    const pollBudgetMs =
      deadline === null
        ? (pollSeconds + POLL_GRACE_SECONDS) * 1000
        : Math.min(
            (pollSeconds + POLL_GRACE_SECONDS) * 1000,
            remainingSeconds * 1000 + DEADLINE_HANG_SLACK_MS,
          );
    const budgetTimer = setTimeout(
      () => poll.abort(new Error("The server did not answer the poll.")),
      pollBudgetMs,
    );
    // Timers do not run while the machine sleeps; the wall clock does. This
    // catches a wait that outlived its deadline across a sleep.
    const watchdog =
      deadline !== null && options.now === undefined
        ? setInterval(() => {
            if (Date.now() >= deadline + DEADLINE_HANG_SLACK_MS) {
              poll.abort(new Error("The server did not answer the poll."));
            }
          }, WATCHDOG_INTERVAL_MS)
        : null;
    try {
      const response = await options.fetchImpl(
        new URL("/api/review-events/watch", options.serverUrl),
        {
          method: "POST",
          headers: { "Content-Type": "application/json", ...options.headers },
          body: JSON.stringify(body),
          signal: poll.signal,
        },
      );
      if (!response.ok) {
        throw new ReviewWatchHttpError(
          `Failed to watch review events: ${response.status}`,
        );
      }
      payload = (await response.json()) as ReviewWatchPayload;
    } catch (error) {
      // An HTTP error status is an answer from the server, not a lost
      // connection: report it instead of retrying.
      if (error instanceof ReviewWatchHttpError) throw error;
      if (options.signal?.aborted) {
        throw new ReviewWatchServerChangedError(
          abortReasonMessage(options.signal),
        );
      }

      if (failingSince === null) {
        failingSince = now();
        options.onConnectionLost?.();
      }
      const deadlinePassed = deadline !== null && now() >= deadline;
      if (deadlinePassed || now() - failingSince >= failureWindowMs) {
        throw new ReviewWatchConnectionLostError(error);
      }

      const delay =
        RETRY_DELAYS_MS[Math.min(failures, RETRY_DELAYS_MS.length - 1)] ??
        1_000;
      failures += 1;
      reprime = true;
      // Never sleep past the deadline: a retry delay must not stretch a
      // short --timeout.
      const untilDeadline =
        deadline === null
          ? delay
          : Math.max(0, Math.min(delay, deadline - now()));
      await sleep(untilDeadline);
      continue;
    } finally {
      clearTimeout(budgetTimer);
      if (watchdog !== null) clearInterval(watchdog);
      options.signal?.removeEventListener("abort", onCallerAbort);
    }

    if (failingSince !== null) options.onReconnected?.();
    failingSince = null;
    failures = 0;
    const wasReprime = reprime;
    reprime = false;

    const instanceId =
      typeof payload.instanceId === "string" ? payload.instanceId : null;
    if (instanceId !== null) {
      const restarted =
        knownInstanceId !== null && instanceId !== knownInstanceId;
      knownInstanceId = instanceId;
      if (restarted && options.failOnRestart) {
        throw new ReviewWatchServerChangedError(
          "The server restarted during the wait.",
          { restarted: true },
        );
      }
      if (restarted && !fromNow && !options.durableSequence) {
        // The poll was filtered with the old server's cursor. Every event
        // the new server has happened after the restart, so after this
        // wait began: take them all.
        afterSequence = 0;
        continue;
      }
    }

    if (!payload.timedOut) return payload;
    // A quick poll after a reconnect found nothing yet: move the cursor as
    // after any empty poll and keep waiting.
    if (!wasReprime && deadline !== null && now() >= deadline) return payload;

    if (typeof payload.nextSequence === "number") {
      const latestSequence = payload.nextSequence - 1;
      // A server that restarted counts events from 1 again: replay
      // everything it has seen since, instead of skipping those events.
      afterSequence =
        !fromNow && latestSequence < afterSequence ? 0 : latestSequence;
      fromNow = false;
    }
  }
}

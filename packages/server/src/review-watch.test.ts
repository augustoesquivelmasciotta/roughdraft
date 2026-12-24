import { describe, expect, it } from "vitest";
import {
  MAX_REVIEW_POLL_SECONDS,
  ReviewWatchConnectionLostError,
  ReviewWatchServerChangedError,
  waitForReviewEvents,
} from "./review-watch";

const target = {
  projectPath: "/project",
  path: "draft.md",
  batchWindowSeconds: 0,
};

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function connectionReset(): TypeError {
  return new TypeError("fetch failed", {
    cause: Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }),
  });
}

/**
 * Scripted server: each call consumes the next scripted answer and records
 * the request body. Time only moves through the injected clock.
 */
function scriptedServer(
  answers: Array<
    | { timedOut: true; nextSequence: number; instanceId?: string }
    | { events: unknown[]; nextSequence: number; instanceId?: string }
    | "reset"
    | number
  >,
) {
  const bodies: Array<Record<string, unknown>> = [];
  let clock = 0;
  const fetchImpl: typeof fetch = async (_input, init) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    bodies.push(body);
    const answer = answers.shift();
    if (answer === undefined) throw new Error("Unexpected extra request");
    if (answer === "reset") throw connectionReset();
    if (typeof answer === "number") return jsonResponse({}, answer);
    if ("timedOut" in answer) {
      clock += Number(body.timeoutSeconds) * 1000;
      return jsonResponse({ events: [], ...answer });
    }
    return jsonResponse({ timedOut: false, ...answer });
  };

  return {
    bodies,
    fetchImpl,
    now: () => clock,
    sleep: async (milliseconds: number) => {
      clock += milliseconds;
    },
  };
}

describe("waitForReviewEvents", () => {
  it("does not lose what a durable record gained while the server was away", async () => {
    // A page's round: a poll "from now" sees only what changes after it.
    let sequence = 3;
    let calls = 0;
    let clock = 0;
    const payload = await waitForReviewEvents({
      fetchImpl: async (_input, init) => {
        const body = JSON.parse(String(init?.body));
        const after = body.fromNow ? sequence : body.afterSequence;
        calls += 1;
        if (calls > 5) throw new Error("The result was missed");
        if (Number(body.timeoutSeconds) > 0 && sequence === 3) {
          // The server restarts, and the result is recorded before this
          // wait is back.
          sequence = 4;
          throw connectionReset();
        }
        clock += Number(body.timeoutSeconds) * 1000;
        const events = sequence > after ? [{ sequence }] : [];
        return jsonResponse({
          events,
          timedOut: events.length === 0,
          nextSequence: sequence + 1,
        });
      },
      serverUrl: "http://localhost:7480",
      target,
      durableSequence: true,
      timeoutSeconds: 600,
      now: () => clock,
      sleep: async (milliseconds) => {
        clock += milliseconds;
      },
    });

    expect(payload.events).toEqual([{ sequence: 4 }]);
  });

  it("keeps waiting across a dropped connection and resumes from the last sequence", async () => {
    const server = scriptedServer([
      { timedOut: true, nextSequence: 4 },
      "reset",
      { events: [{ sequence: 4 }], nextSequence: 5 },
    ]);

    const payload = await waitForReviewEvents({
      fetchImpl: server.fetchImpl,
      serverUrl: "http://localhost:7480",
      target,
      now: server.now,
      sleep: server.sleep,
    });

    expect(payload.events).toEqual([{ sequence: 4 }]);
    expect(server.bodies.map((body) => body.afterSequence)).toEqual([
      undefined,
      3,
      3,
    ]);
    expect(
      server.bodies.every(
        (body) => Number(body.timeoutSeconds) <= MAX_REVIEW_POLL_SECONDS,
      ),
    ).toBe(true);
  });

  it("replays from the start when the server restarted and counts sequences again", async () => {
    const server = scriptedServer([
      { timedOut: true, nextSequence: 9 },
      // After a restart the server's next sequence is lower than ours.
      { timedOut: true, nextSequence: 2 },
      { events: [{ sequence: 1 }], nextSequence: 2 },
    ]);

    const payload = await waitForReviewEvents({
      fetchImpl: server.fetchImpl,
      serverUrl: "http://localhost:7480",
      target,
      now: server.now,
      sleep: server.sleep,
    });

    expect(payload.events).toEqual([{ sequence: 1 }]);
    expect(server.bodies.map((body) => body.afterSequence)).toEqual([
      undefined,
      8,
      0,
    ]);
  });

  it("reports an HTTP error instead of retrying it", async () => {
    const server = scriptedServer([404]);

    await expect(
      waitForReviewEvents({
        fetchImpl: server.fetchImpl,
        serverUrl: "http://localhost:7480",
        target,
        now: server.now,
        sleep: server.sleep,
      }),
    ).rejects.toThrow("Failed to watch review events: 404");
    expect(server.bodies).toHaveLength(1);
  });

  it("gives up when the server stays unreachable", async () => {
    const server = scriptedServer(Array.from({ length: 50 }, () => "reset"));

    await expect(
      waitForReviewEvents({
        fetchImpl: server.fetchImpl,
        serverUrl: "http://localhost:7480",
        target,
        now: server.now,
        sleep: server.sleep,
      }),
    ).rejects.toThrow("fetch failed");
    expect(server.bodies.length).toBeGreaterThan(1);
    expect(server.bodies.length).toBeLessThan(50);
  });
});

describe("waitForReviewEvents connection loss", () => {
  it("reports a lost server as ReviewWatchConnectionLostError after the failure window", async () => {
    const server = scriptedServer(Array.from({ length: 50 }, () => "reset"));
    const lost: string[] = [];

    const failure = waitForReviewEvents({
      fetchImpl: server.fetchImpl,
      serverUrl: "http://localhost:7480",
      target,
      failureWindowMs: 5_000,
      onConnectionLost: () => lost.push("lost"),
      now: server.now,
      sleep: server.sleep,
    });

    await expect(failure).rejects.toBeInstanceOf(
      ReviewWatchConnectionLostError,
    );
    expect(lost).toEqual(["lost"]);
    // 1 s + 2 s + 3 s of backoff passes a 5 s window after four polls.
    expect(server.bodies).toHaveLength(4);
  });

  it("tells the caller when the server answers again", async () => {
    const server = scriptedServer([
      { timedOut: true, nextSequence: 1 },
      "reset",
      "reset",
      { events: [{ sequence: 1 }], nextSequence: 2 },
    ]);
    const calls: string[] = [];

    await waitForReviewEvents({
      fetchImpl: server.fetchImpl,
      serverUrl: "http://localhost:7480",
      target,
      onConnectionLost: () => calls.push("lost"),
      onReconnected: () => calls.push("back"),
      now: server.now,
      sleep: server.sleep,
    });

    expect(calls).toEqual(["lost", "back"]);
  });
});

describe("waitForReviewEvents across a server restart", () => {
  it("asks the restarted server at once and replays everything it has seen", async () => {
    const server = scriptedServer([
      { timedOut: true, nextSequence: 6, instanceId: "first" },
      "reset",
      // The quick poll after the reconnect, answered by the new server.
      { timedOut: true, nextSequence: 1, instanceId: "second" },
      { events: [{ sequence: 1 }], nextSequence: 2, instanceId: "second" },
    ]);

    const payload = await waitForReviewEvents({
      fetchImpl: server.fetchImpl,
      serverUrl: "http://localhost:7480",
      target,
      now: server.now,
      sleep: server.sleep,
    });

    expect(payload.events).toEqual([{ sequence: 1 }]);
    expect(server.bodies.map((body) => body.afterSequence)).toEqual([
      undefined,
      5,
      5,
      0,
    ]);
    expect(server.bodies[2]?.timeoutSeconds).toBe(0);
  });

  it("does not return events the stale cursor let through on the new server", async () => {
    const server = scriptedServer([
      { timedOut: true, nextSequence: 2, instanceId: "first" },
      "reset",
      { events: [{ sequence: 3 }], nextSequence: 4, instanceId: "second" },
      {
        events: [{ sequence: 1 }, { sequence: 2 }, { sequence: 3 }],
        nextSequence: 4,
        instanceId: "second",
      },
    ]);

    const payload = await waitForReviewEvents({
      fetchImpl: server.fetchImpl,
      serverUrl: "http://localhost:7480",
      target,
      now: server.now,
      sleep: server.sleep,
    });

    expect(payload.events).toEqual([
      { sequence: 1 },
      { sequence: 2 },
      { sequence: 3 },
    ]);
  });

  it("keeps its cursor when the same server answers again", async () => {
    const server = scriptedServer([
      { timedOut: true, nextSequence: 4, instanceId: "same" },
      "reset",
      { timedOut: true, nextSequence: 4, instanceId: "same" },
      { events: [{ sequence: 4 }], nextSequence: 5, instanceId: "same" },
    ]);

    const payload = await waitForReviewEvents({
      fetchImpl: server.fetchImpl,
      serverUrl: "http://localhost:7480",
      target,
      now: server.now,
      sleep: server.sleep,
    });

    expect(payload.events).toEqual([{ sequence: 4 }]);
    expect(server.bodies.map((body) => body.afterSequence)).toEqual([
      undefined,
      3,
      3,
      3,
    ]);
    expect(server.bodies[2]?.timeoutSeconds).toBe(0);
    expect(Number(server.bodies[3]?.timeoutSeconds)).toBeGreaterThan(0);
  });

  it("retries a lost server at least every three seconds", async () => {
    const server = scriptedServer([
      { timedOut: true, nextSequence: 1 },
      ...Array.from({ length: 8 }, () => "reset" as const),
      { events: [{ sequence: 1 }], nextSequence: 2 },
    ]);
    const delays: number[] = [];

    await waitForReviewEvents({
      fetchImpl: server.fetchImpl,
      serverUrl: "http://localhost:7480",
      target,
      now: server.now,
      sleep: async (milliseconds) => {
        delays.push(milliseconds);
        await server.sleep(milliseconds);
      },
    });

    expect(Math.max(...delays)).toBeLessThanOrEqual(3_000);
  });
});

describe("a watch always ends (real clock)", () => {
  async function elapsed(run: () => Promise<unknown>) {
    const started = Date.now();
    const outcome = await run().then(
      (value) => ({ value }),
      (error: unknown) => ({ error }),
    );
    return { ms: Date.now() - started, ...outcome };
  }

  it("ends near --timeout when the server accepts the request and never answers", async () => {
    // A hung connection: the request only ends when it is aborted.
    const fetchImpl: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(init.signal?.reason),
        );
      });

    const result = await elapsed(() =>
      waitForReviewEvents({
        fetchImpl,
        serverUrl: "http://localhost:1",
        target,
        timeoutSeconds: 1,
        failureWindowMs: 0,
      }),
    );

    expect("error" in result && result.error).toBeInstanceOf(
      ReviewWatchConnectionLostError,
    );
    // Without the deadline slack this waited out the 30 s poll grace.
    expect(result.ms).toBeLessThan(3_000);
  });

  it("ends near --timeout when the server is unreachable, even with a reconnect window", async () => {
    const fetchImpl: typeof fetch = async () => {
      throw connectionReset();
    };

    const result = await elapsed(() =>
      waitForReviewEvents({
        fetchImpl,
        serverUrl: "http://localhost:1",
        target,
        timeoutSeconds: 1,
        failureWindowMs: 120_000,
      }),
    );

    expect("error" in result && result.error).toBeInstanceOf(
      ReviewWatchConnectionLostError,
    );
    // The retry delay (1 s, then 2 s, then 3 s) is cut at the deadline.
    expect(result.ms).toBeLessThan(2_500);
  });

  it("ends at once when the first poll cannot reach the server and there is no reconnect window", async () => {
    const fetchImpl: typeof fetch = async () => {
      throw connectionReset();
    };

    const result = await elapsed(() =>
      waitForReviewEvents({
        fetchImpl,
        serverUrl: "http://localhost:1",
        target,
        timeoutSeconds: 60,
        failureWindowMs: 0,
      }),
    );

    expect("error" in result && result.error).toBeInstanceOf(
      ReviewWatchConnectionLostError,
    );
    expect(result.ms).toBeLessThan(1_000);
  });

  it("ends with the caller's reason when the signal aborts a poll in flight", async () => {
    const fetchImpl: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(init.signal?.reason),
        );
      });
    const controller = new AbortController();
    setTimeout(() => controller.abort("server.json changed"), 50);

    const result = await elapsed(() =>
      waitForReviewEvents({
        fetchImpl,
        serverUrl: "http://localhost:1",
        target,
        signal: controller.signal,
        failureWindowMs: 120_000,
      }),
    );

    expect("error" in result && result.error).toBeInstanceOf(
      ReviewWatchServerChangedError,
    );
    expect(("error" in result && (result.error as Error).message) || "").toBe(
      "server.json changed",
    );
    expect(result.ms).toBeLessThan(1_000);
  });

  it("ends when the answering server is a different instance and failOnRestart is set", async () => {
    const { fetchImpl, now, sleep } = scriptedServer([
      { timedOut: true, nextSequence: 1, instanceId: "first" },
      { timedOut: true, nextSequence: 1, instanceId: "second" },
    ]);

    await expect(
      waitForReviewEvents({
        fetchImpl,
        serverUrl: "http://localhost:1",
        target,
        timeoutSeconds: 1_000,
        failOnRestart: true,
        now,
        sleep,
      }),
    ).rejects.toMatchObject({
      name: "ReviewWatchServerChangedError",
      restarted: true,
    });
  });
});

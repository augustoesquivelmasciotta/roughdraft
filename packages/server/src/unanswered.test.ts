import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runCli } from "./cli";
import { TickStore } from "./ticks";
import { findUnansweredComments, scanUnanswered } from "./unanswered";

const NOW = Date.parse("2026-12-20T12:00:00.000Z");

function document(body: string, comments: string): string {
  return `${body}\n\n---\ncomments:\n${comments}\n`;
}

function entry(
  id: string,
  by: string,
  at: string,
  re?: string,
  body = "",
): string {
  return [
    `  ${id}:`,
    ...(body ? [`    body: ${body}`] : []),
    `    by: ${by}`,
    `    at: "${at}"`,
    ...(re ? [`    re: ${re}`] : []),
  ].join("\n");
}

describe("findUnansweredComments", () => {
  const find = (markdown: string) =>
    findUnansweredComments(markdown, { path: "/d.md", now: NOW });

  it("lists a reviewer comment with no reply, with its age and anchor", () => {
    const markdown = document(
      "Keep {==the claim==}{>>Why this?<<}{#c1} here.",
      entry("c1", "user", "2026-12-20T11:30:00.000Z"),
    );

    expect(find(markdown)).toEqual([
      expect.objectContaining({
        path: "/d.md",
        id: "c1",
        kind: "comment",
        author: "user",
        ageMinutes: 30,
        anchor: "the claim",
        text: "Why this?",
      }),
    ]);
  });

  it("does not list a comment an agent replied to", () => {
    const markdown = document(
      "Keep {==the claim==}{>>Why this?<<}{#c1} here.\n\n{>>Because.<<}{#c2}",
      [
        entry("c1", "user", "2026-12-20T11:00:00.000Z"),
        entry("c2", "AI", "2026-12-20T11:05:00.000Z", "c1"),
      ].join("\n"),
    );

    expect(find(markdown)).toEqual([]);
  });

  it("lists a reviewer reply that follows the agent's answer (nested thread)", () => {
    const markdown = document(
      [
        "Keep {==the claim==}{>>Why this?<<}{#c1} here.",
        "{>>Because.<<}{#c2}",
        "{>>Not good enough.<<}{#c3}",
      ].join("\n"),
      [
        entry("c1", "user", "2026-12-20T11:00:00.000Z"),
        entry("c2", "AI", "2026-12-20T11:05:00.000Z", "c1"),
        entry("c3", "user", "2026-12-20T11:10:00.000Z", "c2"),
      ].join("\n"),
    );

    const waiting = find(markdown);

    expect(waiting.map((item) => item.id)).toEqual(["c3"]);
    expect(waiting[0]).toMatchObject({
      kind: "reply",
      ageMinutes: 50,
      // A reply is anchored where its thread is.
      anchor: "the claim",
    });
  });

  it("counts an agent reply to the thread root as answering an earlier reviewer reply", () => {
    const markdown = document(
      [
        "Keep {==the claim==}{>>Why this?<<}{#c1} here.",
        "{>>And this too.<<}{#c2}",
        "{>>Both done.<<}{#c3}",
      ].join("\n"),
      [
        entry("c1", "user", "2026-12-20T11:00:00.000Z"),
        entry("c2", "user", "2026-12-20T11:05:00.000Z", "c1"),
        entry("c3", "AI", "2026-12-20T11:10:00.000Z", "c1"),
      ].join("\n"),
    );

    expect(find(markdown)).toEqual([]);
  });

  it("lists a reviewer reply that came after the agent's last reply on the root", () => {
    const markdown = document(
      [
        "Keep {==the claim==}{>>Why this?<<}{#c1} here.",
        "{>>Because.<<}{#c2}",
        "{>>Still no.<<}{#c3}",
      ].join("\n"),
      [
        entry("c1", "user", "2026-12-20T11:00:00.000Z"),
        entry("c2", "AI", "2026-12-20T11:05:00.000Z", "c1"),
        entry("c3", "user", "2026-12-20T11:10:00.000Z", "c1"),
      ].join("\n"),
    );

    expect(find(markdown).map((item) => item.id)).toEqual(["c3"]);
  });

  it("treats only by=user as the reviewer by default; other authors are agents", () => {
    const markdown = document(
      "A {==b==}{>>x<<}{#c1} and {==d==}{>>y<<}{#c2}.",
      [
        entry("c1", "user", "2026-12-20T11:00:00.000Z"),
        entry("c2", "AI", "2026-12-20T11:01:00.000Z"),
      ].join("\n"),
    );

    expect(find(markdown).map((item) => item.id)).toEqual(["c1"]);
  });

  it("does not list an agent comment, whatever the label", () => {
    for (const label of ["AI", "agent", "claude", "Claude", "Study Hub"]) {
      const markdown = document(
        "A {==b==}{>>x<<}{#c1} c.",
        entry("c1", `"${label}"`, "2026-12-20T11:00:00.000Z"),
      );
      expect(find(markdown), label).toEqual([]);
    }
  });

  it("counts a reply by any agent label as an answer", () => {
    for (const label of ["AI", "agent", "claude", "Claude", "Study Hub"]) {
      const markdown = document(
        "A {==b==}{>>x<<}{#c1} c.\n\n{>>Done.<<}{#c2}",
        [
          entry("c1", "user", "2026-12-20T11:00:00.000Z"),
          entry("c2", `"${label}"`, "2026-12-20T11:05:00.000Z", "c1"),
        ].join("\n"),
      );
      expect(find(markdown), label).toEqual([]);
    }
  });

  it("lists a reviewer reply that follows an answer by an agent label", () => {
    for (const label of ["agent", "Claude", "Study Hub"]) {
      const markdown = document(
        "A {==b==}{>>x<<}{#c1} c.\n\n{>>Done.<<}{#c2}\n\n{>>No.<<}{#c3}",
        [
          entry("c1", "user", "2026-12-20T11:00:00.000Z"),
          entry("c2", `"${label}"`, "2026-12-20T11:05:00.000Z", "c1"),
          entry("c3", "user", "2026-12-20T11:10:00.000Z", "c2"),
        ].join("\n"),
      );
      expect(
        find(markdown).map((item) => item.id),
        label,
      ).toEqual(["c3"]);
    }
  });

  it("lists a thread once, through its newest reviewer entry", () => {
    const markdown = document(
      "A {==b==}{>>x<<}{#c1} c.\n\n{>>more<<}{#c2}\n\n{>>again<<}{#c3}",
      [
        entry("c1", "user", "2026-12-20T11:00:00.000Z"),
        entry("c2", "user", "2026-12-20T11:05:00.000Z", "c1"),
        entry("c3", "user", "2026-12-20T11:10:00.000Z", "c1"),
      ].join("\n"),
    );

    expect(find(markdown).map((item) => item.id)).toEqual(["c3"]);
  });

  it("does not list a thread whose newest entry is the agent's, even when the agent opened it", () => {
    const markdown = document(
      "A {==b==}{>>x<<}{#c1} c.\n\n{>>ok<<}{#c2}\n\n{>>noted<<}{#c3}",
      [
        entry("c1", "claude", "2026-12-20T11:00:00.000Z"),
        entry("c2", "user", "2026-12-20T11:05:00.000Z", "c1"),
        entry("c3", "Study Hub", "2026-12-20T11:10:00.000Z", "c1"),
      ].join("\n"),
    );

    expect(find(markdown)).toEqual([]);
  });

  it("lists a reviewer reply to an agent-opened thread", () => {
    const markdown = document(
      "A {==b==}{>>x<<}{#c1} c.\n\n{>>why<<}{#c2}",
      [
        entry("c1", "agent", "2026-12-20T11:00:00.000Z"),
        entry("c2", "user", "2026-12-20T11:05:00.000Z", "c1"),
      ].join("\n"),
    );

    expect(find(markdown).map((item) => item.id)).toEqual(["c2"]);
  });

  it("follows file order when the entries have no time", () => {
    const withAgentLast = [
      'A {==b==}{>>x<<}{id="c1" by="user"} c.',
      '{>>Done.<<}{id="c2" by="agent" re="c1"}',
    ].join("\n");
    const withUserLast = [
      'A {==b==}{>>x<<}{id="c1" by="agent"} c.',
      '{>>Why?<<}{id="c2" by="user" re="c1"}',
    ].join("\n");

    expect(find(withAgentLast)).toEqual([]);
    expect(find(withUserLast).map((item) => item.id)).toEqual(["c2"]);
  });

  it("counts a comment with no author as the reviewer", () => {
    const markdown = 'A {==b==}{>>x<<}{id="c1"} c.\n';

    expect(find(markdown).map((item) => item.id)).toEqual(["c1"]);
  });

  it("takes the reviewer list from options, replacing the default", () => {
    const markdown = document(
      "A {==b==}{>>x<<}{#c1} and {==d==}{>>y<<}{#c2}.",
      [
        entry("c1", "user", "2026-12-20T11:00:00.000Z"),
        entry("c2", "Augusto", "2026-12-20T11:01:00.000Z"),
      ].join("\n"),
    );

    expect(
      findUnansweredComments(markdown, {
        path: "/d.md",
        now: NOW,
        reviewers: ["augusto"],
      }).map((item) => item.id),
    ).toEqual(["c2"]);
    expect(
      findUnansweredComments(markdown, {
        path: "/d.md",
        now: NOW,
        reviewers: ["user", "Augusto"],
      }).map((item) => item.id),
    ).toEqual(["c1", "c2"]);
  });

  it("skips resolved threads", () => {
    const markdown = [
      'A {==b==}{>>x<<}{id="c1" by="user" at="2026-12-20T11:00:00.000Z" status="resolved"} c.',
      "",
    ].join("\n");

    expect(find(markdown)).toEqual([]);
  });

  it("reports a comment without a time as unknown age", () => {
    const markdown = 'A {==b==}{>>x<<}{id="c1" by="user"} c.\n';

    expect(find(markdown)).toEqual([
      expect.objectContaining({ id: "c1", at: null, ageMinutes: null }),
    ]);
  });
});

describe("findUnansweredComments: suggestions", () => {
  const find = (markdown: string) =>
    findUnansweredComments(markdown, { path: "/d.md", now: NOW });

  const withSuggestions = (
    body: string,
    suggestions: string,
    comments = "",
  ): string =>
    [
      body,
      "",
      "---",
      ...(comments ? ["comments:", comments] : []),
      "suggestions:",
      suggestions,
      "",
    ].join("\n");

  it("lists a reviewer suggestion with no reply", () => {
    const markdown = withSuggestions(
      "Add {++one example++}{#s1} here.",
      entry("s1", "user", "2026-12-20T11:00:00.000Z"),
    );

    expect(find(markdown)).toEqual([
      expect.objectContaining({
        id: "s1",
        kind: "suggestion",
        author: "user",
        ageMinutes: 60,
        text: "one example",
      }),
    ]);
  });

  it("lists a deletion and a substitution too", () => {
    const markdown = withSuggestions(
      "Drop {--this--}{#s1} and {~~old~>new~~}{#s2}.",
      [
        entry("s1", "user", "2026-12-20T11:00:00.000Z"),
        entry("s2", "user", "2026-12-20T11:01:00.000Z"),
      ].join("\n"),
    );

    expect(find(markdown).map((item) => [item.id, item.kind])).toEqual([
      ["s1", "suggestion"],
      ["s2", "suggestion"],
    ]);
  });

  it("does not list a suggestion an agent replied to (re=)", () => {
    const markdown = withSuggestions(
      "Add {++one example++}{#s1} here.\n\n{>>Done.<<}{#c1}",
      entry("s1", "user", "2026-12-20T11:00:00.000Z"),
      entry("c1", "AI", "2026-12-20T11:05:00.000Z", "s1"),
    );

    expect(find(markdown)).toEqual([]);
  });

  it("lists a suggestion again when the reviewer answers the agent's reply", () => {
    const markdown = withSuggestions(
      "Add {++one example++}{#s1} here.\n\n{>>Done.<<}{#c1}\n{>>Not that.<<}{#c2}",
      entry("s1", "user", "2026-12-20T11:00:00.000Z"),
      [
        entry("c1", "AI", "2026-12-20T11:05:00.000Z", "s1"),
        entry("c2", "user", "2026-12-20T11:10:00.000Z", "c1"),
      ].join("\n"),
    );

    expect(find(markdown).map((item) => [item.id, item.kind])).toEqual([
      ["c2", "reply"],
    ]);
  });

  it("does not list an agent's suggestion", () => {
    const markdown = withSuggestions(
      "Add {++one example++}{#s1} here.",
      entry("s1", "AI", "2026-12-20T11:00:00.000Z"),
    );

    expect(find(markdown)).toEqual([]);
  });

  it("does not list a suggestion that was resolved, accepted or rejected", () => {
    for (const status of ["resolved", "accepted", "rejected"]) {
      const markdown = withSuggestions(
        "Add {++one example++}{#s1} here.",
        `${entry("s1", "user", "2026-12-20T11:00:00.000Z")}\n    status: ${status}`,
      );

      expect(find(markdown), status).toEqual([]);
    }
  });

  it("counts a suggestion with no author as the reviewer's", () => {
    const markdown = withSuggestions(
      "Add {++one example++}{#s1} here.",
      '  s1:\n    at: "2026-12-20T11:00:00.000Z"',
    );

    expect(find(markdown)).toHaveLength(1);
  });
});

describe("findUnansweredComments: ticks", () => {
  const TICK_AT = "2026-12-20T11:00:00.000Z";
  const tick = (itemText: string, at = TICK_AT) => ({
    path: "/d.md",
    itemText,
    at,
    by: "user" as const,
  });
  const find = (markdown: string, ticks = [tick("Ship it")]) =>
    findUnansweredComments(markdown, { path: "/d.md", now: NOW, ticks });

  it("lists a recorded tick whose item is still ticked", () => {
    expect(find("- [x] Ship it\n- [ ] Other\n")).toEqual([
      expect.objectContaining({
        id: expect.stringMatching(/^tick:[0-9a-f]{8}$/),
        kind: "tick",
        author: "user",
        at: TICK_AT,
        ageMinutes: 60,
        anchor: "Ship it",
      }),
    ]);
  });

  it("gives the same id to the same item text", () => {
    const first = find("- [x] Ship it\n")[0]?.id;
    const second = find("intro\n\n- [x] Ship it\n")[0]?.id;

    expect(first).toBe(second);
  });

  it("does not list a tick whose item was unticked", () => {
    expect(find("- [ ] Ship it\n")).toEqual([]);
  });

  it("does not list a tick whose item is gone from the file", () => {
    expect(find("- [x] Something else\n")).toEqual([]);
  });

  it("does not list a tick an agent answered inside the item, after it", () => {
    const markdown = [
      "- [x] Ship it",
      "  - note {>>Shipped.<<}{#c1}",
      "",
      "---",
      "comments:",
      entry("c1", "AI", "2026-12-20T11:05:00.000Z"),
      "",
    ].join("\n");

    expect(find(markdown)).toEqual([]);
  });

  it("still lists a tick when the agent entry is older than the tick or outside the item", () => {
    const older = [
      "- [x] Ship it {>>Earlier.<<}{#c1}",
      "",
      "---",
      "comments:",
      entry("c1", "AI", "2026-12-20T10:00:00.000Z"),
      "",
    ].join("\n");
    const outside = [
      "- [x] Ship it",
      "- [ ] Other {>>Elsewhere.<<}{#c1}",
      "",
      "---",
      "comments:",
      entry("c1", "AI", "2026-12-20T11:05:00.000Z"),
      "",
    ].join("\n");

    expect(find(older)).toHaveLength(1);
    expect(find(outside)).toHaveLength(1);
  });

  it("lists nothing for checked boxes that were never recorded", () => {
    const markdown = "- [x] Old checklist\n- [x] Another\n";

    expect(find(markdown, [])).toEqual([]);
  });

  it("lists ticks and comments together in file order", () => {
    const markdown = [
      "- [x] Ship it",
      "",
      "A {==b==}{>>x<<}{#c1} c.",
      "",
      "---",
      "comments:",
      entry("c1", "user", "2026-12-20T10:00:00.000Z"),
      "",
    ].join("\n");

    expect(find(markdown).map((item) => item.kind)).toEqual([
      "tick",
      "comment",
    ]);
  });
});

describe("scanUnanswered", () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "roughdraft-unanswered-"));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const WAITING = document(
    "A {==b==}{>>x<<}{#c1} c.",
    entry("c1", "user", "2026-12-20T10:00:00.000Z"),
  );

  it("scans directories recursively for .md files and skips hidden and vendored ones", () => {
    fs.mkdirSync(path.join(dir, "a", "b"), { recursive: true });
    fs.mkdirSync(path.join(dir, ".hidden"));
    fs.mkdirSync(path.join(dir, "node_modules"));
    fs.writeFileSync(path.join(dir, "top.md"), WAITING);
    fs.writeFileSync(path.join(dir, "a", "b", "deep.md"), WAITING);
    fs.writeFileSync(path.join(dir, "a", "notes.txt"), WAITING);
    fs.writeFileSync(path.join(dir, ".hidden", "no.md"), WAITING);
    fs.writeFileSync(path.join(dir, "node_modules", "no.md"), WAITING);

    const { comments, problems } = scanUnanswered([dir], { now: NOW });

    expect(problems).toEqual([]);
    expect(comments.map((item) => path.relative(dir, item.path))).toEqual([
      path.join("a", "b", "deep.md"),
      "top.md",
    ]);
  });

  it("filters by --older-than in minutes", () => {
    fs.writeFileSync(path.join(dir, "d.md"), WAITING);

    expect(
      scanUnanswered([dir], { now: NOW, olderThanMinutes: 120 }).comments,
    ).toHaveLength(1);
    expect(
      scanUnanswered([dir], { now: NOW, olderThanMinutes: 121 }).comments,
    ).toHaveLength(0);
  });

  it("reports a missing path and keeps scanning the rest", () => {
    fs.writeFileSync(path.join(dir, "d.md"), WAITING);

    const { comments, problems } = scanUnanswered(
      [path.join(dir, "missing.md"), path.join(dir, "d.md")],
      { now: NOW },
    );

    expect(comments).toHaveLength(1);
    expect(problems).toEqual([
      `Path not found: ${path.join(dir, "missing.md")}`,
    ]);
  });

  it("reads the ticks the server recorded from the state dir, with no server", () => {
    const file = path.join(dir, "d.md");
    const stateDir = path.join(dir, "state");
    fs.writeFileSync(file, "- [ ] Ship it\n- [ ] Keep\n");
    TickStore.forStateDir(stateDir).recordFromSave(
      file,
      "- [ ] Ship it\n- [ ] Keep\n",
      "- [x] Ship it\n- [ ] Keep\n",
      "2026-12-20T11:00:00.000Z",
    );

    expect(scanUnanswered([dir], { now: NOW, stateDir }).comments).toEqual([]);

    fs.writeFileSync(file, "- [x] Ship it\n- [ ] Keep\n");
    const waiting = scanUnanswered([dir], { now: NOW, stateDir }).comments;
    expect(waiting).toEqual([
      expect.objectContaining({ kind: "tick", path: file, anchor: "Ship it" }),
    ]);
    expect(
      scanUnanswered([dir], { now: NOW, stateDir, olderThanMinutes: 61 })
        .comments,
    ).toEqual([]);

    fs.writeFileSync(path.join(dir, "moved-decidido.md"), "- [x] Ship it\n");
    fs.writeFileSync(file, "- [ ] Keep\n");
    expect(scanUnanswered([file], { now: NOW, stateDir }).comments).toEqual([]);
  });

  it("lists nothing for ticked boxes when no tick was ever recorded", () => {
    fs.writeFileSync(path.join(dir, "d.md"), "- [x] Old\n- [x] Older\n");

    expect(
      scanUnanswered([dir], { now: NOW, stateDir: path.join(dir, "state") })
        .comments,
    ).toEqual([]);
  });
});

describe("roughdraft unanswered", () => {
  let dir: string;
  let logs: string[];
  let errors: string[];
  let requests: number;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "roughdraft-unanswered-cli-"));
    logs = [];
    errors = [];
    requests = 0;
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // Anything that touched a server would show up here and fail the test.
  const deps = () => ({
    env: { ...process.env, ROUGHDRAFT_STATE_DIR: path.join(dir, "state") },
    cwd: dir,
    fetchImpl: (async () => {
      requests += 1;
      throw new Error("no server expected");
    }) as typeof fetch,
    spawnServerProcess: () => {
      throw new Error("must not start a server");
    },
    resolveUpdateStatus: async () => ({
      packageName: "roughdraft",
      currentVersion: "0.1.0",
      latestVersion: "0.1.0",
      updateAvailable: false,
      updateCommand: "",
    }),
    log: (message: string) => logs.push(message),
    error: (message: string) => errors.push(message),
  });

  it("prints a JSON array, exits 0 and never touches a server", async () => {
    fs.writeFileSync(
      path.join(dir, "d.md"),
      document(
        "A {==b==}{>>x<<}{#c1} c.",
        entry("c1", "user", "2026-12-20T10:00:00.000Z"),
      ),
    );

    const exitCode = await runCli(["unanswered", dir, "--json"], deps());

    expect(exitCode).toBe(0);
    const parsed = JSON.parse(logs.join("\n")) as Array<{ id: string }>;
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatchObject({
      path: path.join(dir, "d.md"),
      id: "c1",
      anchor: "b",
    });
    expect(requests).toBe(0);
  });

  it("prints a line per comment, defaults to the current directory and exits 0 when nothing waits", async () => {
    fs.writeFileSync(path.join(dir, "d.md"), "# Nothing here\n");

    expect(await runCli(["unanswered"], deps())).toBe(0);
    expect(logs).toEqual(["No unanswered comments."]);

    logs.length = 0;
    fs.writeFileSync(
      path.join(dir, "d.md"),
      document(
        "A {==b==}{>>x<<}{#c1} c.",
        entry("c1", "user", "2026-12-20T10:00:00.000Z"),
      ),
    );
    expect(await runCli(["unanswered"], deps())).toBe(0);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatch(/^d\.md {2}c1 {2}.+ on "b"$/);
  });

  it("takes --reviewer (repeatable) from the command line", async () => {
    fs.writeFileSync(
      path.join(dir, "d.md"),
      document(
        "A {==b==}{>>x<<}{#c1} and {==d==}{>>y<<}{#c2}.",
        [
          entry("c1", "user", "2026-12-20T10:00:00.000Z"),
          entry("c2", "Augusto", "2026-12-20T10:01:00.000Z"),
        ].join("\n"),
      ),
    );
    const ids = async (extra: string[]) => {
      logs.length = 0;
      await runCli(["unanswered", dir, "--json", ...extra], deps());
      return (JSON.parse(logs.join("\n")) as Array<{ id: string }>).map(
        (item) => item.id,
      );
    };

    expect(await ids([])).toEqual(["c1"]);
    expect(await ids(["--reviewer", "Augusto"])).toEqual(["c2"]);
    expect(await ids(["--reviewer=user", "--reviewer", "Augusto"])).toEqual([
      "c1",
      "c2",
    ]);
  });

  it("lists a suggestion and a recorded tick, with --state-dir, in JSON", async () => {
    const file = path.join(dir, "d.md");
    const stateDir = path.join(dir, "ticks-state");
    fs.writeFileSync(
      file,
      [
        "Add {++one example++}{#s1} here.",
        "",
        "- [x] Ship it",
        "",
        "---",
        "suggestions:",
        entry("s1", "user", "2026-12-20T10:00:00.000Z"),
        "",
      ].join("\n"),
    );
    TickStore.forStateDir(stateDir).recordFromSave(
      file,
      "- [ ] Ship it\n",
      "- [x] Ship it\n",
      "2026-12-20T10:30:00.000Z",
    );

    expect(
      await runCli(
        ["unanswered", dir, "--json", "--state-dir", stateDir],
        deps(),
      ),
    ).toBe(0);
    const parsed = JSON.parse(logs.join("\n")) as Array<{
      id: string;
      kind: string;
      anchor: string;
    }>;
    expect(parsed.map((item) => item.kind)).toEqual(["suggestion", "tick"]);
    expect(parsed[1]).toMatchObject({ anchor: "Ship it" });

    logs.length = 0;
    await runCli(["unanswered", dir, "--json"], deps());
    expect(
      (JSON.parse(logs.join("\n")) as Array<{ kind: string }>).map(
        (item) => item.kind,
      ),
    ).toEqual(["suggestion"]);
  });

  it("exits 0 with a message on stderr for a missing path", async () => {
    const exitCode = await runCli(
      ["unanswered", path.join(dir, "nope.md"), "--json"],
      deps(),
    );

    expect(exitCode).toBe(0);
    expect(JSON.parse(logs.join("\n"))).toEqual([]);
    expect(errors).toEqual([`Path not found: ${path.join(dir, "nope.md")}`]);
  });
});

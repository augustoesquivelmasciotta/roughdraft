import { describe, expect, it } from "vitest";
import { appendRoughdraftReply } from "../../rfm/src/index";
import { findOutsideReplies, graftReplies } from "../src/live-replies";

const base = `# Cards

Intro paragraph.{>>Is this right?<<}{#c1}

---
comments:
  c1:
    by: user
    at: "2026-11-30T10:00:00.000Z"
`;

const reply = (markdown: string, id: string, parentId = "c1") =>
  appendRoughdraftReply(markdown, {
    id,
    parentId,
    message: `Answer ${id}`,
    at: "2026-11-30T10:05:00.000Z",
  });

const find = (disk: string, known = [base], takenIds: string[] = []) =>
  findOutsideReplies({ disk, known, takenIds });

describe("findOutsideReplies", () => {
  it("returns a new agent reply, which grafted gives the file's text", () => {
    const disk = reply(base, "c2");

    const found = find(disk);

    expect(found.replies).toMatchObject([{ id: "c2", parentId: "c1" }]);
    expect(graftReplies(base, found.replies)).toBe(disk);
  });

  it("returns a reply to a reply of the same write", () => {
    const found = find(reply(reply(base, "c2"), "c3", "c2"));

    expect(found.replies.map((item) => item.id)).toEqual(["c2", "c3"]);
  });

  it("orders two replies of one thread as they were written", () => {
    const inline = `Text.{>>Why?<<}{id="c1" by="user" at="2026-11-30T10:00:00.000Z"}\n`;
    const answer = (markdown: string, id: string, minute: number) =>
      appendRoughdraftReply(markdown, {
        id,
        parentId: "c1",
        message: `Answer ${id}`,
        at: `2026-11-30T10:0${minute}:00.000Z`,
      });
    const disk = answer(answer(inline, "c2", 1), "c3", 2);

    const found = find(disk, [inline]);

    expect(graftReplies(inline, found.replies)).toBe(disk);
  });

  it("returns nothing the page already has", () => {
    const disk = reply(base, "c2");

    expect(find(disk, [disk]).replies).toEqual([]);
  });

  it("ignores a reply someone else wrote", () => {
    const disk = appendRoughdraftReply(base, {
      parentId: "c1",
      message: "Mine",
      author: "Nora",
    });

    expect(find(disk).replies).toEqual([]);
  });

  it("keeps the same page id for a reply that had to move", () => {
    // The page holds c2 (a comment being typed), so the reply becomes c3.
    const first = find(reply(base, "c2"), [base], ["c2"]);
    expect(first.replies.map((item) => item.id)).toEqual(["c3"]);
    const withReply = graftReplies(base, first.replies);

    // The next write, which knows nothing of that, adds c3 to the file.
    const second = find(
      reply(reply(base, "c2"), "c3", "c2"),
      [withReply],
      ["c2", "c3"],
    );

    expect(second.replies).toMatchObject([{ id: "c4", parentId: "c3" }]);
  });
});

describe("graftReplies", () => {
  const [shown] = find(reply(base, "c2")).replies;

  it("adds a reply once", () => {
    const once = graftReplies(base, [shown as NonNullable<typeof shown>]);

    expect(graftReplies(once, [shown as NonNullable<typeof shown>])).toBe(once);
  });

  it("does not bring back a reply the reviewer deleted", () => {
    const deleted = `${base}deleted:
  - id: c2
    by: AI
    deletedAt: "2026-11-30T10:07:00.000Z"
    body: Answer c2
`;

    expect(graftReplies(deleted, [shown as NonNullable<typeof shown>])).toBe(
      deleted,
    );
  });
});

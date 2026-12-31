import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "./index";

describe("what the user changed by hand", () => {
  let projectDir: string;
  let homeDir: string;
  let filePath: string;
  let app: ReturnType<typeof createApp>["app"];

  beforeEach(() => {
    projectDir = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "roughdraft-hand-")),
    );
    homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "roughdraft-home-"));
    filePath = path.join(projectDir, "plan.md");
    fs.writeFileSync(filePath, doc("One.", "Two."));
    app = startServer();
  });

  afterEach(() => {
    fs.rmSync(projectDir, { recursive: true, force: true });
    fs.rmSync(homeDir, { recursive: true, force: true });
  });

  const doc = (...paragraphs: string[]) =>
    `# Plan\n\n${paragraphs.join("\n\n")}\n`;
  const startServer = () =>
    createApp({ homeDir, staticDirPath: projectDir }).app;
  const target = () => ({ projectPath: projectDir, path: "plan.md" });
  /** A save of the page with the user at it; it says what they have seen. */
  const userSaves = (content: string) =>
    request(app)
      .put("/api/markdown-file")
      .query(target())
      .send({ content, seen: { content, colored: content } });
  const agentWrites = (content: string) => fs.writeFileSync(filePath, content);
  const done = () =>
    request(app).post("/api/review-events").query(target()).send({});
  const edits = async (all = false) =>
    (
      await request(app)
        .get("/api/hand-edits")
        .query({ ...target(), ...(all ? { all: "true" } : {}) })
    ).body.edits.map((edit: { oldText: string; newText: string }) => [
      edit.oldText,
      edit.newText,
    ]);

  it("leaves out what an agent wrote, before and between the user's saves", async () => {
    agentWrites(doc("One.", "Two.", "Three, by the agent."));
    await userSaves(doc("One, mine.", "Two.", "Three, by the agent."));
    agentWrites(doc("One, mine.", "Two, by the agent.", "Three."));
    await userSaves(doc("One, mine.", "Two, by the agent.", "Three.", "Four."));

    expect(await edits()).toEqual([
      ["One.", "One, mine."],
      ["", "Four."],
    ]);
  });

  it("shows one edit for a block saved many times as it was typed", async () => {
    await userSaves(doc("One.", "Two.", "N"));
    await userSaves(doc("One, r.", "Two.", "New par"));
    await userSaves(doc("One, reworded.", "Two.", "New paragraph."));

    expect(await edits()).toEqual([
      ["One.", "One, reworded."],
      ["", "New paragraph."],
    ]);
  });

  it("forgets an edit the user took back", async () => {
    await userSaves(doc("One, wrong.", "Two."));
    await userSaves(doc("One.", "Two."));

    expect(await edits()).toEqual([]);
  });

  it("counts a suggestion once it is in the text, and an agent's browser never", async () => {
    await userSaves(doc("One{++ more++}{#s1}.", "Two."));
    expect(await edits()).toEqual([]);

    await userSaves(doc("One more.", "Two."));
    await request(app)
      .put("/api/markdown-file")
      .query(target())
      .send({ content: doc("One more.", "Two, by a robot.") });
    expect(await edits()).toEqual([["One.", "One more."]]);
  });

  it("hands the round's edits over with Done Reviewing and still lists them after", async () => {
    await userSaves(doc("One, first round.", "Two."));
    const completed = await done();
    expect(completed.body.event.handEdits).toMatchObject([
      { kind: "changed", newText: "One, first round." },
    ]);

    // Pressing it again with nothing new does not lose them.
    expect((await done()).body.event.handEdits).toEqual([]);
    app = startServer();
    expect(await edits()).toEqual([["One.", "One, first round."]]);

    await userSaves(doc("One, first round.", "Two, second."));
    await done();
    await userSaves(doc("One, first round.", "Two, second.", "Third."));
    expect(await edits()).toEqual([
      ["Two.", "Two, second."],
      ["", "Third."],
    ]);
    expect(await edits(true)).toHaveLength(3);
  });

  it("drops the edits the user discarded", async () => {
    await request(app).get("/api/markdown-file").query(target());
    await userSaves(doc("One, wrong.", "Two."));
    await request(app)
      .post("/api/review-round/restore")
      .query(target())
      .send({ seen: true });

    expect(await edits()).toEqual([]);
  });
});

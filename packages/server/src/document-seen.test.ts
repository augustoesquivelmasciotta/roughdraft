import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "./index";

describe("the document as the reader last saw it", () => {
  let projectDir: string;
  let homeDir: string;
  let filePath: string;
  let app: ReturnType<typeof createApp>["app"];

  const V1 = "# Draft\n\nOne.\n";
  const V2 = "# Draft\n\nOne.\n\nTwo, from the agent.\n";
  const V3 = "# Draft\n\nOne.\n\nTwo, from the agent.\n\nThree.\n";

  beforeEach(() => {
    projectDir = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "roughdraft-seen-")),
    );
    homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "roughdraft-home-"));
    filePath = path.join(projectDir, "draft.md");
    fs.writeFileSync(filePath, V1);
    app = startServer();
  });

  afterEach(() => {
    fs.rmSync(projectDir, { recursive: true, force: true });
    fs.rmSync(homeDir, { recursive: true, force: true });
  });

  const startServer = () =>
    createApp({ homeDir, staticDirPath: projectDir }).app;
  const target = () => ({ projectPath: projectDir, path: "draft.md" });
  const load = () => request(app).get("/api/markdown-file").query(target());
  const baseline = async (since?: string) =>
    (
      await request(app)
        .get("/api/document-baseline")
        .query({ ...target(), ...(since ? { since } : {}) })
    ).body.content as string;
  const see = (content: string, colored: string) =>
    request(app)
      .put("/api/document-seen")
      .query(target())
      .send({ seen: { content, colored } });

  it("starts from the text of the first open, with nothing to color", async () => {
    await load();
    expect(await baseline("last-seen")).toBe(V1);
    expect(await baseline()).toBe(V1);
  });

  it("keeps an outside edit new through any number of reads", async () => {
    await load();
    fs.writeFileSync(filePath, V2);

    for (let read = 0; read < 3; read += 1) {
      await load();
      await request(app).get("/api/document-seen").query(target());
      expect(await baseline()).toBe(V1);
    }
  });

  it("compares the next load with the text of the load that was seen", async () => {
    await load();
    fs.writeFileSync(filePath, V2);
    await see(V2, V1);

    expect(await baseline("last-seen")).toBe(V2);
    // The page that load is on still shows its colors, and so does the default.
    expect(await baseline()).toBe(V1);

    // An edit nobody has loaded yet is what comes up next.
    fs.writeFileSync(filePath, V3);
    expect(await baseline()).toBe(V2);
  });

  it("does not take a comment for a change the reader has not seen", async () => {
    await load();
    await see(V2, V1);
    fs.writeFileSync(filePath, V2.replace("One.", "One.{>>Why?<<}"));

    expect(await baseline()).toBe(V1);
  });

  it("marks what is on disk as seen when no text is given", async () => {
    await load();
    fs.writeFileSync(filePath, V2);

    const marked = await request(app).put("/api/document-seen").query(target());

    expect(marked.status).toBe(200);
    expect(await baseline()).toBe(V2);
  });

  it("takes the reader's own edits in with their save, and only then", async () => {
    await load();
    const save = (content: string, seen?: object) =>
      request(app)
        .put("/api/markdown-file")
        .query(target())
        .send({ content, seen });

    await save(V2);
    expect(await baseline("last-seen")).toBe(V1);

    await save(V3, { content: V3, colored: V3 });
    expect(await baseline("last-seen")).toBe(V3);
  });

  it("does not record a save the server refused", async () => {
    await load();
    await request(app)
      .put("/api/markdown-file")
      .query(target())
      .send({
        content: V3,
        expectedVersion: "stale",
        seen: { content: V3, colored: V3 },
      })
      .expect(409);

    expect(await baseline("last-seen")).toBe(V1);
  });

  it("Done Reviewing starts a clean round, keeping a change the page had not loaded", async () => {
    await load();
    fs.writeFileSync(filePath, V2);
    await request(app)
      .post("/api/review-events")
      .send({ ...target(), seen: { content: V1 } })
      .expect(201);
    expect(await baseline()).toBe(V1);

    // From outside the page there is no text on screen to go by.
    await request(app).post("/api/review-events").send(target()).expect(201);
    expect(await baseline()).toBe(V2);
  });

  it("restores the start of the round whatever was seen since", async () => {
    await load();
    fs.writeFileSync(filePath, V2);
    await see(V2, V1);
    fs.writeFileSync(filePath, V3);
    await see(V3, V2);
    expect(await baseline("last-review")).toBe(V1);

    await request(app)
      .post("/api/review-round/restore")
      .send({ ...target(), seen: true })
      .expect(200);

    expect(fs.readFileSync(filePath, "utf-8")).toBe(V1);
    expect(await baseline()).toBe(V1);
  });

  it("survives a server restart", async () => {
    await load();
    fs.writeFileSync(filePath, V2);
    await see(V2, V1);

    app = startServer();

    expect(await baseline("last-seen")).toBe(V2);
    expect(await baseline()).toBe(V1);
  });

  it("starts a document opened before this was kept from its last review", async () => {
    await load();
    fs.rmSync(path.join(homeDir, ".roughdraft", "state", "document-seen"), {
      recursive: true,
    });
    app = startServer();
    fs.writeFileSync(filePath, V2);

    expect(await baseline()).toBe(V1);
  });
});

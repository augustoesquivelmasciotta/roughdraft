import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "./index";

describe("createApp", () => {
  let projectDir: string;
  let homeDir: string;
  const serverRoot = path.resolve(
    fileURLToPath(new URL("../../..", import.meta.url)),
  );

  beforeEach(() => {
    projectDir = fs.mkdtempSync(path.join(os.tmpdir(), "roughdraft-server-"));
    homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "roughdraft-home-"));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(projectDir, { recursive: true, force: true });
    fs.rmSync(homeDir, { recursive: true, force: true });
  });

  it("serves the app for client routes when installed under a dot directory", async () => {
    // The fork installs under ~/.local; send() refuses an absolute path with a
    // dot segment, so /tabs, /preview and the rest answered 404.
    const staticDir = path.join(projectDir, ".local", "dist");
    fs.mkdirSync(staticDir, { recursive: true });
    fs.writeFileSync(path.join(staticDir, "index.html"), "<html>app</html>");
    const { app } = createApp({ homeDir, staticDirPath: staticDir });

    for (const route of ["/tabs?window=w1", "/preview", "/anything"]) {
      const response = await request(app).get(route);
      expect(response.status, route).toBe(200);
      expect(response.text).toContain("app");
    }
  });

  it("creates a markdown page on disk", async () => {
    const { app } = createApp({
      homeDir,
      staticDirPath: projectDir,
    });

    const response = await request(app)
      .post("/api/pages")
      .send({ title: "Draft", projectPath: projectDir });

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({
      id: "untitled-1",
      title: "Draft",
      content: "# Draft\n",
    });
    expect(response.body.version).toEqual(expect.any(String));

    const filePath = path.join(projectDir, "untitled-1.md");
    expect(fs.readFileSync(filePath, "utf-8")).toBe("# Draft\n");
  });

  it("reads nested markdown files inside the project", async () => {
    const nestedDir = path.join(projectDir, "notes");
    fs.mkdirSync(nestedDir, { recursive: true });
    fs.writeFileSync(path.join(nestedDir, "draft.md"), "# Nested draft\n");

    const { app } = createApp({
      homeDir,
      staticDirPath: projectDir,
    });

    const response = await request(app).get("/api/markdown-file").query({
      projectPath: projectDir,
      path: "notes/draft.md",
    });

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      id: "notes/draft",
      title: "Nested draft",
      content: "# Nested draft\n",
    });
    expect(response.body.version).toEqual(expect.any(String));
  });

  it("lists, updates, and deletes page-backed markdown files", async () => {
    fs.writeFileSync(path.join(projectDir, "alpha.md"), "# Alpha\n");

    const { app } = createApp({
      homeDir,
      staticDirPath: projectDir,
    });

    const listResponse = await request(app).get("/api/pages").query({
      projectPath: projectDir,
    });
    expect(listResponse.status).toBe(200);
    expect(listResponse.body).toEqual([
      { id: "alpha", title: "Alpha", content: "# Alpha\n" },
    ]);

    const readResponse = await request(app).get("/api/pages/alpha").query({
      projectPath: projectDir,
    });
    expect(readResponse.status).toBe(200);
    expect(readResponse.body).toEqual({
      id: "alpha",
      title: "Alpha",
      content: "# Alpha\n",
    });

    const updateResponse = await request(app)
      .put("/api/pages/alpha")
      .query({ projectPath: projectDir })
      .send({ content: "# Beta\n" });
    expect(updateResponse.status).toBe(200);
    expect(updateResponse.body).toEqual({
      id: "alpha",
      title: "Beta",
      content: "# Beta\n",
    });
    expect(fs.readFileSync(path.join(projectDir, "alpha.md"), "utf-8")).toBe(
      "# Beta\n",
    );

    const deleteResponse = await request(app).delete("/api/pages/alpha").query({
      projectPath: projectDir,
    });
    expect(deleteResponse.status).toBe(200);
    expect(deleteResponse.body).toEqual({ ok: true });
    expect(fs.existsSync(path.join(projectDir, "alpha.md"))).toBe(false);
  });

  it("saves a markdown file when the expected version matches", async () => {
    fs.writeFileSync(path.join(projectDir, "draft.md"), "# Original\n");

    const { app } = createApp({
      homeDir,
      staticDirPath: projectDir,
    });

    const readResponse = await request(app).get("/api/markdown-file").query({
      projectPath: projectDir,
      path: "draft.md",
    });

    const saveResponse = await request(app)
      .put("/api/markdown-file")
      .query({ projectPath: projectDir, path: "draft.md" })
      .send({
        content: "# Saved\n",
        expectedVersion: readResponse.body.version,
      });

    expect(saveResponse.status).toBe(200);
    expect(saveResponse.body).toMatchObject({
      id: "draft",
      title: "Saved",
      content: "# Saved\n",
    });
    expect(saveResponse.body.version).toEqual(expect.any(String));
    expect(fs.readFileSync(path.join(projectDir, "draft.md"), "utf-8")).toBe(
      "# Saved\n",
    );
  });

  it("rejects stale markdown-file writes", async () => {
    const nestedDir = path.join(projectDir, "notes");
    fs.mkdirSync(nestedDir, { recursive: true });
    fs.writeFileSync(path.join(nestedDir, "draft.md"), "# Original\n");

    const { app } = createApp({
      homeDir,
      staticDirPath: projectDir,
    });

    const readResponse = await request(app).get("/api/markdown-file").query({
      projectPath: projectDir,
      path: "notes/draft.md",
    });

    fs.writeFileSync(path.join(nestedDir, "draft.md"), "# External change\n");

    const staleWriteResponse = await request(app)
      .put("/api/markdown-file")
      .query({
        projectPath: projectDir,
        path: "notes/draft.md",
      })
      .send({
        content: "# Roughdraft change\n",
        expectedVersion: readResponse.body.version,
      });

    expect(staleWriteResponse.status).toBe(409);
    expect(staleWriteResponse.body).toMatchObject({
      error: "Markdown file changed on disk",
      current: {
        id: "notes/draft",
        title: "External change",
        content: "# External change\n",
      },
    });
    expect(staleWriteResponse.body.current.version).toEqual(expect.any(String));
    expect(fs.readFileSync(path.join(nestedDir, "draft.md"), "utf-8")).toBe(
      "# External change\n",
    );
  });

  it("rejects stale markdown-file writes when file metadata is unchanged", async () => {
    const filePath = path.join(projectDir, "draft.md");
    const fixedTimestamp = new Date("2026-01-01T00:00:00.000Z");
    fs.writeFileSync(filePath, "# Original\n");
    fs.utimesSync(filePath, fixedTimestamp, fixedTimestamp);

    const { app } = createApp({
      homeDir,
      staticDirPath: projectDir,
    });

    const readResponse = await request(app).get("/api/markdown-file").query({
      projectPath: projectDir,
      path: "draft.md",
    });

    fs.writeFileSync(filePath, "# External\n");
    fs.utimesSync(filePath, fixedTimestamp, fixedTimestamp);

    const staleWriteResponse = await request(app)
      .put("/api/markdown-file")
      .query({
        projectPath: projectDir,
        path: "draft.md",
      })
      .send({
        content: "# Roughdraft\n",
        expectedVersion: readResponse.body.version,
      });

    expect(staleWriteResponse.status).toBe(409);
    expect(staleWriteResponse.body).toMatchObject({
      error: "Markdown file changed on disk",
      current: {
        id: "draft",
        title: "External",
        content: "# External\n",
      },
    });
    expect(fs.readFileSync(filePath, "utf-8")).toBe("# External\n");
  });

  it("rejects markdown-file reads outside the project directory", async () => {
    const { app } = createApp({
      homeDir,
      staticDirPath: projectDir,
    });

    const response = await request(app).get("/api/markdown-file").query({
      projectPath: projectDir,
      path: "../secrets.md",
    });

    expect(response.status).toBe(404);
    expect(response.body).toEqual({ error: "Markdown file not found" });
  });

  it("accepts review completed events for a markdown file inside the project", async () => {
    fs.writeFileSync(
      path.join(projectDir, "draft.md"),
      [
        "# Draft",
        "",
        'Needs {==support==}{>>Add a source<<}{id="c1" by="user" at="2026-04-28T12:00:00.000Z"}.',
      ].join("\n"),
    );
    const { app } = createApp({
      homeDir,
      staticDirPath: projectDir,
    });

    const response = await request(app).post("/api/review-events").send({
      projectPath: projectDir,
      path: "draft.md",
      overallComment: "Please address the risk section.",
    });

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({
      delivered: false,
      event: {
        type: "review.completed",
        documentPath: path.join(projectDir, "draft.md"),
        projectPath: projectDir,
        relativePath: "draft.md",
        sequence: 1,
        overallComment: "Please address the risk section.",
        summary: {
          comments: 2,
          replies: 0,
          suggestions: 0,
          unresolved: 2,
        },
      },
    });
    expect(response.body.event.version).toEqual(expect.any(String));
    expect(response.body.event.createdAt).toEqual(expect.any(String));
  });

  it("persists an overall review comment as document-level YAML feedback before emitting the event", async () => {
    const filePath = path.join(projectDir, "draft.md");
    fs.writeFileSync(
      filePath,
      [
        "# Draft",
        "",
        "Needs {==support==}{>>Add a source<<}{#c1}.",
        "",
        "---",
        "comments:",
        "  c1:",
        "    by: user",
        '    at: "2026-04-28T12:00:00.000Z"',
        "workflow:",
        "  owner: editorial",
        "",
      ].join("\n"),
    );
    const { app } = createApp({
      homeDir,
      staticDirPath: projectDir,
    });

    const response = await request(app).post("/api/review-events").send({
      projectPath: projectDir,
      path: "draft.md",
      overallComment: "Please address the risk section.",
    });

    const saved = fs.readFileSync(filePath, "utf-8");
    expect(response.status).toBe(201);
    expect(saved).toContain("workflow:\n  owner: editorial");
    expect(saved).toContain("  c1:");
    expect(saved).toContain("  c2:");
    expect(saved).toContain("    body: Please address the risk section.");
    expect(saved).toContain("    by: user");
    expect(response.body.event.summary).toMatchObject({
      comments: 2,
      replies: 0,
      suggestions: 0,
      unresolved: 2,
    });
  });

  it("omits whitespace-only overall comments from review events", async () => {
    fs.writeFileSync(path.join(projectDir, "draft.md"), "# Draft\n");
    const { app } = createApp({
      homeDir,
      staticDirPath: projectDir,
    });

    const response = await request(app).post("/api/review-events").send({
      projectPath: projectDir,
      path: "draft.md",
      overallComment: "   \n\t  ",
    });

    expect(response.status).toBe(201);
    expect(response.body.event).not.toHaveProperty("overallComment");
  });

  it("rejects over-limit overall comments", async () => {
    fs.writeFileSync(path.join(projectDir, "draft.md"), "# Draft\n");
    const { app } = createApp({
      homeDir,
      staticDirPath: projectDir,
    });

    const response = await request(app)
      .post("/api/review-events")
      .send({
        projectPath: projectDir,
        path: "draft.md",
        overallComment: "x".repeat(4001),
      });

    expect(response.status).toBe(400);
    expect(response.body).toEqual({
      error: "overallComment must be 4000 characters or fewer",
    });
  });

  it("writes an ok status file next to the document when a review completes", async () => {
    fs.mkdirSync(path.join(projectDir, "revisiones"));
    fs.writeFileSync(path.join(projectDir, "revisiones", "foo.md"), "# Foo\n");
    const { app } = createApp({ homeDir, staticDirPath: projectDir });

    const response = await request(app)
      .post("/api/review-events")
      .send({ projectPath: projectDir, path: "revisiones/foo.md" });

    expect(response.status).toBe(201);
    const statusPath = path.join(projectDir, "revisiones", "foo-status.json");
    const status = JSON.parse(fs.readFileSync(statusPath, "utf-8"));
    expect(status).toEqual({
      ok: true,
      at: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
      event: "review.completed",
      done: true,
      doneReason: "threads-cleared",
    });
    expect(fs.readdirSync(path.join(projectDir, "revisiones"))).toEqual([
      "foo-status.json",
      "foo.md",
    ]);
  });

  const OPEN_THREAD_DRAFT = [
    "# Draft",
    "",
    'Needs {==support==}{>>Add a source<<}{id="c1" by="user" at="2026-04-28T12:00:00.000Z"}.',
  ].join("\n");

  it("reports a done-signal on the review event when the overall comment says done", async () => {
    fs.writeFileSync(path.join(projectDir, "draft.md"), OPEN_THREAD_DRAFT);
    const { app } = createApp({ homeDir, staticDirPath: projectDir });

    const response = await request(app).post("/api/review-events").send({
      projectPath: projectDir,
      path: "draft.md",
      overallComment: "Done, thanks!",
    });

    expect(response.status).toBe(201);
    expect(response.body.event).toMatchObject({
      overallComment: "Done, thanks!",
      done: true,
      doneReason: "overall-comment",
      summary: { unresolved: 2 },
    });
  });

  it("reports a done-signal on the review event when every thread is cleared", async () => {
    fs.writeFileSync(
      path.join(projectDir, "draft.md"),
      [
        "# Draft",
        "",
        'Needs {==support==}{>>Add a source<<}{id="c1" by="user" at="2026-04-28T12:00:00.000Z" status="resolved"}.',
      ].join("\n"),
    );
    const { app } = createApp({ homeDir, staticDirPath: projectDir });

    const response = await request(app)
      .post("/api/review-events")
      .send({ projectPath: projectDir, path: "draft.md" });

    expect(response.status).toBe(201);
    expect(response.body.event).toMatchObject({
      done: true,
      doneReason: "threads-cleared",
      summary: { comments: 1, unresolved: 0 },
    });
  });

  it("reports no done-signal when threads stay open and the overall comment is feedback", async () => {
    fs.writeFileSync(path.join(projectDir, "draft.md"), OPEN_THREAD_DRAFT);
    const { app } = createApp({ homeDir, staticDirPath: projectDir });

    const response = await request(app).post("/api/review-events").send({
      projectPath: projectDir,
      path: "draft.md",
      overallComment: "Please address the risk section.",
    });

    expect(response.status).toBe(201);
    expect(response.body.event).toMatchObject({
      done: false,
      doneReason: null,
    });
  });

  it("writes the same done decision into the status file as the event carries", async () => {
    fs.writeFileSync(path.join(projectDir, "draft.md"), OPEN_THREAD_DRAFT);
    const { app } = createApp({ homeDir, staticDirPath: projectDir });
    const statusPath = path.join(projectDir, "draft-status.json");

    const feedback = await request(app).post("/api/review-events").send({
      projectPath: projectDir,
      path: "draft.md",
      overallComment: "Tighten the intro.",
    });
    expect(feedback.body.event).toMatchObject({ done: false });
    expect(JSON.parse(fs.readFileSync(statusPath, "utf-8"))).toMatchObject({
      ok: true,
      done: false,
      doneReason: null,
    });

    const done = await request(app).post("/api/review-events").send({
      projectPath: projectDir,
      path: "draft.md",
      overallComment: "Listo",
    });
    expect(done.body.event).toMatchObject({
      done: true,
      doneReason: "overall-comment",
    });
    expect(JSON.parse(fs.readFileSync(statusPath, "utf-8"))).toMatchObject({
      ok: true,
      done: true,
      doneReason: "overall-comment",
    });
  });

  it("does not list or serve the status file as a markdown document", async () => {
    fs.writeFileSync(path.join(projectDir, "foo.md"), "# Foo\n");
    const { app } = createApp({ homeDir, staticDirPath: projectDir });
    await request(app)
      .post("/api/review-events")
      .send({ projectPath: projectDir, path: "foo.md" });

    const response = await request(app)
      .get("/api/markdown-file")
      .query({ projectPath: projectDir, path: "foo-status.json" });
    expect(response.status).toBe(404);
  });

  it("writes an error status file when the document cannot be saved", async () => {
    const filePath = path.join(projectDir, "foo.md");
    fs.writeFileSync(filePath, "# Foo\n");
    // Not chmod: root ignores file permissions, so the save would succeed.
    const writeFileSync = fs.writeFileSync;
    vi.spyOn(fs, "writeFileSync").mockImplementation((target, ...rest) => {
      if (target === filePath) {
        throw Object.assign(new Error("EACCES: permission denied"), {
          code: "EACCES",
        });
      }
      writeFileSync(target, ...rest);
    });
    const { app } = createApp({ homeDir, staticDirPath: projectDir });

    const response = await request(app).post("/api/review-events").send({
      projectPath: projectDir,
      path: "foo.md",
      overallComment: "Please fix.",
    });

    expect(response.status).toBe(500);
    const status = JSON.parse(
      fs.readFileSync(path.join(projectDir, "foo-status.json"), "utf-8"),
    );
    expect(status).toEqual({
      ok: false,
      stage: "save-document",
      cause: expect.stringContaining("EACCES"),
      at: expect.any(String),
    });
  });

  describe("review round snapshot", () => {
    const open = (app: ReturnType<typeof createApp>["app"]) =>
      request(app)
        .get("/api/markdown-file")
        .query({ projectPath: projectDir, path: "draft.md" });
    const save = (app: ReturnType<typeof createApp>["app"], content: string) =>
      request(app)
        .put("/api/markdown-file")
        .query({ projectPath: projectDir, path: "draft.md" })
        .send({ content });
    const round = (app: ReturnType<typeof createApp>["app"]) =>
      request(app)
        .get("/api/review-round")
        .query({ projectPath: projectDir, path: "draft.md" });
    const restore = (app: ReturnType<typeof createApp>["app"]) =>
      request(app)
        .post("/api/review-round/restore")
        .send({ projectPath: projectDir, path: "draft.md" });

    it("restores the document as it was when it was opened, through a real save and load", async () => {
      const filePath = path.join(projectDir, "draft.md");
      fs.writeFileSync(filePath, "# Draft\n\nOriginal.\n");
      const { app } = createApp({ homeDir, staticDirPath: projectDir });

      await open(app);
      expect((await round(app)).body.changed).toBe(false);

      await save(app, "# Draft\n\nEdited by the reviewer.\n");
      expect((await round(app)).body.changed).toBe(true);

      const restored = await restore(app);
      expect(restored.status).toBe(200);
      expect(restored.body.content).toBe("# Draft\n\nOriginal.\n");
      expect(fs.readFileSync(filePath, "utf-8")).toBe("# Draft\n\nOriginal.\n");
      expect((await round(app)).body.changed).toBe(false);

      // The live view reloads from what is on disk now.
      const reopened = await open(app);
      expect(reopened.body.content).toBe("# Draft\n\nOriginal.\n");
    });

    it("keeps the snapshot across a server restart", async () => {
      const filePath = path.join(projectDir, "draft.md");
      fs.writeFileSync(filePath, "# Draft\n\nOriginal.\n");
      const first = createApp({ homeDir, staticDirPath: projectDir });
      await open(first.app);
      await save(first.app, "# Draft\n\nEdited.\n");

      const second = createApp({ homeDir, staticDirPath: projectDir });
      // Opening again must not take the edited text as the round start.
      await open(second.app);
      expect((await round(second.app)).body.changed).toBe(true);
      await restore(second.app);
      expect(fs.readFileSync(filePath, "utf-8")).toBe("# Draft\n\nOriginal.\n");
    });

    it("starts a new round after a review completes", async () => {
      const filePath = path.join(projectDir, "draft.md");
      fs.writeFileSync(filePath, "# Draft\n\nOriginal.\n");
      const { app } = createApp({ homeDir, staticDirPath: projectDir });
      await open(app);
      await save(app, "# Draft\n\nRound one edit.\n");

      await request(app)
        .post("/api/review-events")
        .send({ projectPath: projectDir, path: "draft.md" });
      expect((await round(app)).body.changed).toBe(false);

      await save(app, "# Draft\n\nRound two edit.\n");
      await restore(app);
      expect(fs.readFileSync(filePath, "utf-8")).toBe(
        "# Draft\n\nRound one edit.\n",
      );
    });

    it("answers 404 when restoring a file that was never opened", async () => {
      fs.writeFileSync(path.join(projectDir, "draft.md"), "# Draft\n");
      const { app } = createApp({ homeDir, staticDirPath: projectDir });
      expect((await restore(app)).status).toBe(404);
    });
  });

  it("rejects review events without a projectPath", async () => {
    const { app } = createApp({
      homeDir,
      staticDirPath: projectDir,
    });

    const response = await request(app)
      .post("/api/review-events")
      .send({ path: "draft.md" });

    expect(response.status).toBe(400);
    expect(response.body).toEqual({ error: "projectPath is required" });
  });

  it("rejects review events outside the project", async () => {
    const outsideFile = path.join(homeDir, "outside.md");
    fs.writeFileSync(outsideFile, "# Outside\n");
    const { app } = createApp({
      homeDir,
      staticDirPath: projectDir,
    });

    const response = await request(app)
      .post("/api/review-events")
      .send({ projectPath: projectDir, path: "../outside.md" });

    expect(response.status).toBe(404);
    expect(response.body).toEqual({ error: "Markdown file not found" });
  });

  it("returns retained review events to watchers", async () => {
    fs.writeFileSync(path.join(projectDir, "draft.md"), "# Draft\n");
    const { app } = createApp({
      homeDir,
      staticDirPath: projectDir,
    });

    const emitted = await request(app)
      .post("/api/review-events")
      .send({ projectPath: projectDir, path: "draft.md" });
    const watchResponse = await request(app)
      .post("/api/review-events/watch")
      .send({
        projectPath: projectDir,
        path: "draft.md",
        fromNow: false,
        timeoutSeconds: 1,
        batchWindowSeconds: 0,
      });

    expect(emitted.body.delivered).toBe(false);
    expect(watchResponse.status).toBe(200);
    expect(watchResponse.body).toMatchObject({
      timedOut: false,
      events: [
        {
          type: "review.completed",
          documentPath: path.join(projectDir, "draft.md"),
          relativePath: "draft.md",
        },
      ],
    });
  });

  it("reports active review watchers for a markdown file", async () => {
    fs.writeFileSync(path.join(projectDir, "draft.md"), "# Draft\n");
    const { app } = createApp({
      homeDir,
      staticDirPath: projectDir,
    });

    const waiting = request(app).post("/api/review-events/watch").send({
      projectPath: projectDir,
      path: "draft.md",
      timeoutSeconds: 1,
      batchWindowSeconds: 0,
    });
    const waitingPromise = waiting.then((response) => response);
    await new Promise((resolve) => setTimeout(resolve, 10));

    const statusResponse = await request(app)
      .get("/api/review-events/status")
      .query({ projectPath: projectDir, path: "draft.md" });

    expect(statusResponse.status).toBe(200);
    expect(statusResponse.body).toMatchObject({
      watching: true,
      watcherCount: 1,
      documentPath: path.join(projectDir, "draft.md"),
    });

    await request(app)
      .post("/api/review-events")
      .send({ projectPath: projectDir, path: "draft.md" });
    await waitingPromise;
  });

  it("rejects page ids that resolve outside the project directory", async () => {
    const outsideName = `${path.basename(projectDir)}-secret`;
    const outsideFilePath = path.join(
      path.dirname(projectDir),
      `${outsideName}.md`,
    );
    fs.writeFileSync(outsideFilePath, "# Secret\n");

    try {
      const { app } = createApp({
        homeDir,
        staticDirPath: projectDir,
      });
      const traversalPath = `/api/pages/${encodeURIComponent(`../${outsideName}`)}`;

      const readResponse = await request(app).get(traversalPath).query({
        projectPath: projectDir,
      });
      const updateResponse = await request(app)
        .put(traversalPath)
        .query({
          projectPath: projectDir,
        })
        .send({ content: "# Updated\n" });
      const deleteResponse = await request(app).delete(traversalPath).query({
        projectPath: projectDir,
      });

      expect(readResponse.status).toBe(404);
      expect(readResponse.body).toEqual({ error: "Page not found" });
      expect(updateResponse.status).toBe(404);
      expect(updateResponse.body).toEqual({ error: "Page not found" });
      expect(deleteResponse.status).toBe(404);
      expect(deleteResponse.body).toEqual({ error: "Page not found" });
      expect(fs.readFileSync(outsideFilePath, "utf-8")).toBe("# Secret\n");
    } finally {
      fs.rmSync(outsideFilePath, { force: true });
    }
  });

  it("requires projectPath on project-backed routes", async () => {
    const { app } = createApp({
      homeDir,
      staticDirPath: projectDir,
    });

    const response = await request(app).get("/api/pages");

    expect(response.status).toBe(400);
    expect(response.body).toEqual({ error: "projectPath is required" });
  });

  it("reports neutral server status without an active project", async () => {
    const { app } = createApp({
      homeDir,
      staticDirPath: projectDir,
      port: 4312,
    });

    const response = await request(app).get("/api/status");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      backend: "local-files",
      pid: process.pid,
      port: 4312,
      serverRoot,
      instanceId: expect.any(String),
      stateless: true,
      documents: [],
      capabilities: {
        projectPathRequired: true,
        fileSystemBrowsing: true,
        remoteDocuments: true,
        remoteDocumentTokenRequired: false,
      },
    });
    expect(response.body).not.toHaveProperty("projectDir");
  });

  it("reports update status from npm metadata", async () => {
    const packageJsonPath = path.join(projectDir, "package.json");
    fs.writeFileSync(
      packageJsonPath,
      JSON.stringify({ name: "roughdraft", version: "0.1.0" }),
    );

    const { app } = createApp({
      homeDir,
      staticDirPath: projectDir,
      packageJsonPath,
      fetchImpl: async () =>
        new Response(JSON.stringify({ version: "0.2.0" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    });

    const response = await request(app).get("/api/update-status");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      packageName: "roughdraft",
      currentVersion: "0.1.0",
      latestVersion: "0.2.0",
      updateAvailable: true,
      updateCommand: "npm i -g roughdraft@latest",
    });
  });

  it("lists directories from the home directory when no path is provided", async () => {
    fs.mkdirSync(path.join(homeDir, "docs"));

    const { app } = createApp({
      homeDir,
      staticDirPath: projectDir,
    });

    const response = await request(app).get("/api/directories");

    expect(response.status).toBe(200);
    expect(response.body.path).toBe(homeDir);
    expect(response.body.directories).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "docs",
          path: path.join(homeDir, "docs"),
        }),
      ]),
    );
  });

  it("lists markdown files and directories for the file picker", async () => {
    fs.mkdirSync(path.join(homeDir, "docs"));
    fs.writeFileSync(path.join(homeDir, "draft.md"), "# Draft\n");
    fs.writeFileSync(path.join(homeDir, "ignored.txt"), "Nope\n");

    const { app } = createApp({
      homeDir,
      staticDirPath: projectDir,
    });

    const response = await request(app).get("/api/fs/list");

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      path: homeDir,
      displayPath: "~",
      parentPath: null,
    });
    expect(response.body.directories).toEqual([
      {
        name: "docs",
        path: path.join(homeDir, "docs"),
        kind: "directory",
      },
    ]);
    expect(response.body.files).toEqual([
      {
        name: "draft.md",
        path: path.join(homeDir, "draft.md"),
        kind: "file",
      },
    ]);
  });

  it("returns project tree paths with directories before files", async () => {
    fs.mkdirSync(path.join(projectDir, "notes", "nested"), {
      recursive: true,
    });
    fs.writeFileSync(path.join(projectDir, "zeta.md"), "# Zeta\n");
    fs.writeFileSync(path.join(projectDir, "notes", "alpha.md"), "# Alpha\n");

    const { app } = createApp({
      homeDir,
      staticDirPath: projectDir,
    });

    const response = await request(app).get("/api/file-tree").query({
      projectPath: projectDir,
    });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      paths: ["notes/", "notes/nested/", "notes/alpha.md", "zeta.md"],
    });
  });

  it("opens and creates project directories", async () => {
    const createdDir = path.join(projectDir, "created", "workspace");

    const { app } = createApp({
      homeDir,
      staticDirPath: projectDir,
      port: 4321,
    });

    const openResponse = await request(app)
      .post("/api/project/open")
      .send({ path: projectDir });
    expect(openResponse.status).toBe(200);
    expect(openResponse.body).toEqual({
      backend: "local-files",
      projectDir,
      port: 4321,
    });

    const createResponse = await request(app)
      .post("/api/project/create")
      .send({ path: createdDir });
    expect(createResponse.status).toBe(201);
    expect(createResponse.body).toEqual({
      backend: "local-files",
      projectDir: createdDir,
      port: 4321,
    });
    expect(fs.statSync(createdDir).isDirectory()).toBe(true);
  });

  it("reports an undelivered open request when no matching window is listening", async () => {
    const { app } = createApp({
      homeDir,
      staticDirPath: projectDir,
      port: 4312,
    });

    const response = await request(app)
      .post("/api/open-request")
      .send({
        path: path.join(projectDir, "draft.md"),
        url: "http://localhost:4312/?path=/tmp/draft.md",
      });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ delivered: false });
  });

  // Why: a browser allows 6 connections per server, shared by every tab. Event
  // streams held open by each tab used them all up, so a save request from a
  // fourth Orca tab waited forever. Tabs poll with short requests instead.
  describe("tabs that hold no long-lived connection", () => {
    it("reports a markdown file's version for polling", async () => {
      const filePath = path.join(projectDir, "draft.md");
      fs.writeFileSync(filePath, "# Draft\n");
      const { app } = createApp({ homeDir, staticDirPath: projectDir });
      const query = { projectPath: projectDir, path: "draft.md" };

      const page = await request(app).get("/api/markdown-file").query(query);
      const first = await request(app)
        .get("/api/markdown-file/version")
        .query(query);

      expect(first.status).toBe(200);
      expect(first.body).toEqual({
        path: "draft.md",
        exists: true,
        version: page.body.version,
      });

      fs.writeFileSync(filePath, "# Draft edited on disk\n");
      const second = await request(app)
        .get("/api/markdown-file/version")
        .query(query);

      expect(second.body.exists).toBe(true);
      expect(second.body.version).not.toBe(first.body.version);

      fs.rmSync(filePath);
      const removed = await request(app)
        .get("/api/markdown-file/version")
        .query(query);

      expect(removed.status).toBe(200);
      expect(removed.body).toEqual({
        path: "draft.md",
        exists: false,
        version: null,
      });
    });

    it("delivers an open request to the tab that polls for the path", async () => {
      const { app } = createApp({ homeDir, staticDirPath: projectDir });
      const target = path.join(projectDir, "draft.md");
      const url = "http://localhost:4312/?path=/tmp/draft.md";

      const idle = await request(app)
        .get("/api/open-requests/poll")
        .query({ path: target, clientId: "tab-1" });
      expect(idle.status).toBe(200);
      expect(idle.body).toEqual({ requests: [] });

      const sent = await request(app)
        .post("/api/open-request")
        .send({ path: target, url });
      expect(sent.body).toEqual({ delivered: true });

      const polled = await request(app)
        .get("/api/open-requests/poll")
        .query({ path: target, clientId: "tab-1" });
      expect(polled.body).toEqual({
        requests: [{ path: target, url, label: null }],
      });

      const drained = await request(app)
        .get("/api/open-requests/poll")
        .query({ path: target, clientId: "tab-1" });
      expect(drained.body).toEqual({ requests: [] });
    });

    it("matches an open request across NFC and NFD spellings of the path", async () => {
      const { app } = createApp({ homeDir, staticDirPath: projectDir });
      const url = "http://localhost:4312/?path=/tmp/draft.md";

      await request(app)
        .get("/api/open-requests/poll")
        .query({ path: "/tmp/\u00c1reas/draft.md", clientId: "tab-1" });
      const sent = await request(app)
        .post("/api/open-request")
        .send({ path: "/tmp/A\u0301reas/draft.md", url });

      expect(sent.body).toEqual({ delivered: true });
    });

    it("does not deliver to a tab that stopped polling", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        const { app } = createApp({ homeDir, staticDirPath: projectDir });
        const target = path.join(projectDir, "draft.md");

        await request(app)
          .get("/api/open-requests/poll")
          .query({ path: target, clientId: "tab-1" });
        vi.advanceTimersByTime(60_000);
        const sent = await request(app)
          .post("/api/open-request")
          .send({ path: target, url: "http://localhost:4312/" });

        expect(sent.body).toEqual({ delivered: false });
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe("open document record", () => {
    it("lists each polling tab's document with its timestamps on /api/status", async () => {
      const { app } = createApp({ homeDir, staticDirPath: projectDir });
      const documentPath = path.join(projectDir, "draft.md");
      fs.writeFileSync(documentPath, "# Draft\n");
      const before = Date.now();

      await request(app)
        .get("/api/open-requests/poll")
        .query({ path: documentPath, clientId: "tab-1" });
      await request(app)
        .get("/api/open-requests/poll")
        .query({ clientId: "home-tab" });

      const status = await request(app).get("/api/status");

      expect(status.body.documents).toEqual([
        {
          path: documentPath,
          sessionLabel: null,
          openedAt: expect.any(String),
          lastSavedAt: null,
        },
      ]);
      expect(
        Date.parse(status.body.documents[0].openedAt),
      ).toBeGreaterThanOrEqual(before - 1000);
    });

    it("stamps the last save on the tab that has the saved document open", async () => {
      const { app } = createApp({ homeDir, staticDirPath: projectDir });
      const documentPath = path.join(projectDir, "draft.md");
      const otherPath = path.join(projectDir, "other.md");
      fs.writeFileSync(documentPath, "# Draft\n");
      fs.writeFileSync(otherPath, "# Other\n");
      await request(app)
        .get("/api/open-requests/poll")
        .query({ path: documentPath, clientId: "tab-1" });
      await request(app)
        .get("/api/open-requests/poll")
        .query({ path: otherPath, clientId: "tab-2" });

      const before = Date.now();
      const saved = await request(app)
        .put("/api/markdown-file")
        .query({ projectPath: projectDir, path: "draft.md" })
        .send({ content: "# Saved\n" });
      expect(saved.status).toBe(200);

      const status = await request(app).get("/api/status");
      const documents = status.body.documents as Array<{
        path: string;
        lastSavedAt: string | null;
      }>;
      const draft = documents.find((entry) => entry.path === documentPath);
      const other = documents.find((entry) => entry.path === otherPath);
      expect(Date.parse(draft?.lastSavedAt ?? "")).toBeGreaterThanOrEqual(
        before - 1000,
      );
      expect(other?.lastSavedAt).toBeNull();
    });

    it("keeps the label a tab polls with and takes the label of a delivered open request", async () => {
      const { app } = createApp({ homeDir, staticDirPath: projectDir });
      const documentPath = path.join(projectDir, "draft.md");
      const poll = (label?: string) =>
        request(app)
          .get("/api/open-requests/poll")
          .query({
            path: documentPath,
            clientId: "tab-1",
            ...(label ? { label } : {}),
          });
      await poll("plan-review");
      const labels = async () =>
        (await request(app).get("/api/status")).body.documents.map(
          (entry: { sessionLabel: string | null }) => entry.sessionLabel,
        );
      expect(await labels()).toEqual(["plan-review"]);

      const sent = await request(app).post("/api/open-request").send({
        path: documentPath,
        url: "http://localhost:4312/?label=spec-edit",
        label: "spec-edit",
      });

      expect(sent.body).toEqual({ delivered: true });
      expect(await labels()).toEqual(["spec-edit"]);
      expect((await poll("spec-edit")).body).toEqual({
        requests: [
          {
            path: documentPath,
            url: "http://localhost:4312/?label=spec-edit",
            label: "spec-edit",
          },
        ],
      });
    });

    it("drops a tab that stopped polling from the record", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        const { app } = createApp({ homeDir, staticDirPath: projectDir });
        await request(app)
          .get("/api/open-requests/poll")
          .query({ path: path.join(projectDir, "draft.md"), clientId: "t" });
        vi.advanceTimersByTime(60_000);

        const status = await request(app).get("/api/status");

        expect(status.body.documents).toEqual([]);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe("closing the Orca tab that shows a page", () => {
    const pageUrl = "http://localhost:7373/?path=%2Frepo%2Fplan.md";

    function fakeOrca(tabs: Array<{ browserPageId: string; url: string }>) {
      const calls: string[][] = [];
      return {
        calls,
        orca: {
          command: "orca",
          run: async (_command: string, args: string[]) => {
            calls.push(args);
            const result =
              args[1] === "list"
                ? {
                    tabs: tabs.map((tab) => ({
                      ...tab,
                      active: false,
                      loadError: null,
                    })),
                  }
                : { closed: true };
            return {
              exitCode: 0,
              stdout: JSON.stringify({ ok: true, result }),
              stderr: "",
            };
          },
        },
      };
    }

    it("closes the Orca tab showing the page", async () => {
      const orca = fakeOrca([{ browserPageId: "page-plan", url: pageUrl }]);
      const { app } = createApp({
        homeDir,
        staticDirPath: projectDir,
        orca: orca.orca,
      });

      const response = await request(app)
        .post("/api/orca/close-tab")
        .send({ url: pageUrl });

      expect(response.status).toBe(200);
      expect(response.body).toEqual({ closed: true });
      expect(orca.calls.at(-1)).toEqual([
        "tab",
        "close",
        "--page",
        "page-plan",
        "--json",
      ]);
    });

    it("reports when no Orca tab shows the page", async () => {
      const orca = fakeOrca([]);
      const { app } = createApp({
        homeDir,
        staticDirPath: projectDir,
        orca: orca.orca,
      });

      const response = await request(app)
        .post("/api/orca/close-tab")
        .send({ url: pageUrl });

      expect(response.body).toEqual({ closed: false });
    });

    it("refuses URLs that are not Roughdraft documents without asking Orca", async () => {
      const orca = fakeOrca([]);
      const { app } = createApp({
        homeDir,
        staticDirPath: projectDir,
        orca: orca.orca,
      });

      const response = await request(app)
        .post("/api/orca/close-tab")
        .send({ url: "https://example.com/" });

      expect(response.status).toBe(400);
      expect(orca.calls).toEqual([]);
    });

    it("never runs the real Orca CLI when ROUGHDRAFT_ORCA=0", async () => {
      // A stand-in CLI that leaves a mark if anything runs it.
      const marker = path.join(homeDir, "orca-was-run");
      const fakeCli = path.join(homeDir, "fake-orca.sh");
      fs.writeFileSync(fakeCli, `#!/bin/sh\ntouch "${marker}"\n`);
      fs.chmodSync(fakeCli, 0o755);
      vi.stubEnv("ROUGHDRAFT_ORCA", "0");
      vi.stubEnv("ORCA_CLI_COMMAND", fakeCli);
      try {
        const { app } = createApp({ homeDir, staticDirPath: projectDir });

        const response = await request(app)
          .post("/api/orca/close-tab")
          .send({ url: pageUrl });

        expect(response.body).toEqual({ closed: false });
        expect(fs.existsSync(marker)).toBe(false);
      } finally {
        vi.unstubAllEnvs();
      }
    });
  });

  it("serves a local file of a project that lives under a dot directory", async () => {
    // Review documents live in ~/.claude/revisiones; their images must load.
    const dotProject = path.join(projectDir, ".claude");
    fs.mkdirSync(dotProject, { recursive: true });
    fs.writeFileSync(path.join(dotProject, "image.txt"), "dot asset\n");
    const { app } = createApp({ homeDir, staticDirPath: projectDir });

    const response = await request(app)
      .get("/api/files")
      .query({ projectPath: dotProject, path: "image.txt" });
    expect(response.status).toBe(200);
    expect(response.text).toBe("dot asset\n");
  });

  it.each([
    ["demo.mp4", "video/mp4"],
    ["demo.MOV", "video/quicktime"],
    ["demo.webm", "video/webm"],
  ])("serves %s as %s and answers Range requests so a player can seek", async (name, contentType) => {
    const bytes = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
    fs.mkdirSync(path.join(projectDir, "clips"), { recursive: true });
    fs.writeFileSync(path.join(projectDir, "clips", name), bytes);
    const { app } = createApp({ homeDir, staticDirPath: projectDir });
    const query = { projectPath: projectDir, path: `clips/${name}` };

    const whole = await request(app).get("/api/files").query(query);
    expect(whole.status).toBe(200);
    expect(whole.headers["content-type"]).toContain(contentType);
    expect(whole.headers["accept-ranges"]).toBe("bytes");

    const part = await request(app)
      .get("/api/files")
      .query(query)
      .set("Range", "bytes=10-19")
      .buffer(true)
      .parse((res, done) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => done(null, Buffer.concat(chunks)));
      });
    expect(part.status).toBe(206);
    expect(part.headers["content-range"]).toBe("bytes 10-19/256");
    expect(part.headers["content-length"]).toBe("10");
    expect(part.headers["content-type"]).toContain(contentType);
    expect(Buffer.from(part.body).equals(bytes.subarray(10, 20))).toBe(true);

    const tail = await request(app)
      .get("/api/files")
      .query(query)
      .set("Range", "bytes=250-");
    expect(tail.status).toBe(206);
    expect(tail.headers["content-range"]).toBe("bytes 250-255/256");

    const outside = await request(app)
      .get("/api/files")
      .query(query)
      .set("Range", "bytes=900-999");
    expect(outside.status).toBe(416);
  });

  it("answers 404 for a video that is missing", async () => {
    const { app } = createApp({ homeDir, staticDirPath: projectDir });

    const response = await request(app)
      .get("/api/files")
      .query({ projectPath: projectDir, path: "clips/gone.mp4" });
    expect(response.status).toBe(404);
  });

  it("serves local files and stores uploaded assets inside the project", async () => {
    fs.writeFileSync(path.join(projectDir, "image.txt"), "asset text\n");

    const { app } = createApp({
      homeDir,
      staticDirPath: projectDir,
    });

    const fileResponse = await request(app).get("/api/files").query({
      projectPath: projectDir,
      path: "image.txt",
    });
    expect(fileResponse.status).toBe(200);
    expect(fileResponse.text).toBe("asset text\n");

    const assetResponse = await request(app)
      .post("/api/assets")
      .send({
        projectPath: projectDir,
        filename: "My Sketch.png",
        mimeType: "image/png",
        dataBase64: Buffer.from("png bytes").toString("base64"),
      });

    expect(assetResponse.status).toBe(201);
    expect(assetResponse.body).toMatchObject({
      markdownPath: "./.roughdraft-assets/My-Sketch.png",
      mimeType: "image/png",
    });
    expect(assetResponse.body.previewUrl).toContain("/api/files?");
    expect(
      fs.readFileSync(
        path.join(projectDir, ".roughdraft-assets", "My-Sketch.png"),
        "utf-8",
      ),
    ).toBe("png bytes");
  });

  it("advertises remote-document support in the status capabilities", async () => {
    const { app } = createApp({ homeDir, staticDirPath: projectDir });
    const response = await request(app).get("/api/status");
    expect(response.status).toBe(200);
    expect(response.body.capabilities).toMatchObject({
      remoteDocuments: true,
    });
  });

  it("registers a remote document session and returns it on GET", async () => {
    const { app } = createApp({ homeDir, staticDirPath: projectDir });
    const sessionId = "session-1";

    const register = await request(app).post("/api/remote-document").send({
      sessionId,
      originPath: "/work/draft.md",
      content: "# hello\n",
    });

    expect(register.status).toBe(201);
    expect(register.body).toMatchObject({
      id: sessionId,
      version: expect.any(String),
      viewerUrl: expect.stringContaining(`/?session=${sessionId}`),
    });

    const fetchResponse = await request(app).get(
      `/api/remote-document/${sessionId}`,
    );
    expect(fetchResponse.status).toBe(200);
    expect(fetchResponse.body).toMatchObject({
      id: sessionId,
      originPath: "/work/draft.md",
      content: "# hello\n",
      version: register.body.version,
    });
  });

  it("rejects remote-document register without required fields", async () => {
    const { app } = createApp({ homeDir, staticDirPath: projectDir });
    const response = await request(app)
      .post("/api/remote-document")
      .send({ sessionId: "x" });
    expect(response.status).toBe(400);
  });

  it("rejects a remote-document register with a duplicate session id", async () => {
    const { app } = createApp({ homeDir, staticDirPath: projectDir });
    await request(app).post("/api/remote-document").send({
      sessionId: "dup",
      originPath: "/a.md",
      content: "a",
    });

    const second = await request(app).post("/api/remote-document").send({
      sessionId: "dup",
      originPath: "/b.md",
      content: "b",
    });
    expect(second.status).toBe(409);
  });

  it("returns 404 for unknown remote document sessions", async () => {
    const { app } = createApp({ homeDir, staticDirPath: projectDir });
    const get = await request(app).get("/api/remote-document/missing");
    expect(get.status).toBe(404);

    const put = await request(app)
      .put("/api/remote-document/missing")
      .send({ content: "x" });
    expect(put.status).toBe(404);
  });

  it("requires a bearer token on remote-document JSON routes when a token is configured", async () => {
    const { app } = createApp({
      homeDir,
      staticDirPath: projectDir,
      remoteDocumentToken: "secret-token",
    });

    const noToken = await request(app).post("/api/remote-document").send({
      sessionId: "auth-1",
      originPath: "/work/a.md",
      content: "x",
    });
    expect(noToken.status).toBe(401);

    const wrongToken = await request(app)
      .post("/api/remote-document")
      .set("Authorization", "Bearer wrong-token")
      .send({
        sessionId: "auth-1",
        originPath: "/work/a.md",
        content: "x",
      });
    expect(wrongToken.status).toBe(401);

    const queryToken = await request(app)
      .post("/api/remote-document")
      .query({ token: "secret-token" })
      .send({
        sessionId: "auth-1",
        originPath: "/work/a.md",
        content: "x",
      });
    expect(queryToken.status).toBe(401);

    const ok = await request(app)
      .post("/api/remote-document")
      .set("Authorization", "Bearer secret-token")
      .send({
        sessionId: "auth-1",
        originPath: "/work/a.md",
        content: "x",
      });
    expect(ok.status).toBe(201);

    const getWithQueryToken = await request(app)
      .get("/api/remote-document/auth-1")
      .query({ token: "secret-token" });
    expect(getWithQueryToken.status).toBe(401);

    const getWithHeader = await request(app)
      .get("/api/remote-document/auth-1")
      .set("Authorization", "Bearer secret-token");
    expect(getWithHeader.status).toBe(200);

    const putWithQueryToken = await request(app)
      .put("/api/remote-document/auth-1")
      .query({ token: "secret-token" })
      .send({ content: "mutated" });
    expect(putWithQueryToken.status).toBe(401);

    const unchanged = await request(app)
      .get("/api/remote-document/auth-1")
      .set("Authorization", "Bearer secret-token");
    expect(unchanged.body.content).toBe("x");
  });

  it("accepts ?token= query for the SSE endpoint when a token is configured", async () => {
    const { app } = createApp({
      homeDir,
      staticDirPath: projectDir,
      remoteDocumentToken: "secret-token",
    });

    await request(app)
      .post("/api/remote-document")
      .set("Authorization", "Bearer secret-token")
      .send({ sessionId: "sse-auth", originPath: "/a.md", content: "x" });

    const server = app.listen(0);
    try {
      const port = (server.address() as AddressInfo).port;

      const noToken = await fetch(
        `http://127.0.0.1:${port}/api/remote-document/sse-auth/events?role=viewer`,
      );
      expect(noToken.status).toBe(401);

      const queryToken = await fetch(
        `http://127.0.0.1:${port}/api/remote-document/sse-auth/events?role=viewer&token=secret-token`,
      );
      expect(queryToken.status).toBe(200);
      await queryToken.body?.cancel();
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("advertises whether a remote-document token is required in /api/status", async () => {
    const noTokenApp = createApp({ homeDir, staticDirPath: projectDir });
    const noTokenStatus = await request(noTokenApp.app).get("/api/status");
    expect(noTokenStatus.body.capabilities.remoteDocumentTokenRequired).toBe(
      false,
    );

    const tokenApp = createApp({
      homeDir,
      staticDirPath: projectDir,
      remoteDocumentToken: "secret-token",
    });
    const tokenStatus = await request(tokenApp.app).get("/api/status");
    expect(tokenStatus.body.capabilities.remoteDocumentTokenRequired).toBe(
      true,
    );
  });

  it("returns 503 when PUT lands with no active CLI session listener", async () => {
    // The browser's save is meaningless if no CLI is connected to receive it
    // and write to disk. Surfacing 503 (instead of silently 200-ing) prevents
    // the browser from believing a save succeeded that never reached disk.
    const { app } = createApp({ homeDir, staticDirPath: projectDir });
    await request(app).post("/api/remote-document").send({
      sessionId: "s2",
      originPath: "/draft.md",
      content: "v1",
    });

    const update = await request(app).put("/api/remote-document/s2").send({
      content: "v2",
    });

    expect(update.status).toBe(503);

    // The session content stays on the bumped version so a reconnect-then-fetch
    // sees the saved bytes, but the browser knows the round-trip to disk failed.
    const fetched = await request(app).get("/api/remote-document/s2");
    expect(fetched.body.content).toBe("v2");
  });

  it("returns 409 with current state when expectedVersion is stale", async () => {
    const { app } = createApp({ homeDir, staticDirPath: projectDir });
    const register = await request(app).post("/api/remote-document").send({
      sessionId: "s3",
      originPath: "/a.md",
      content: "v1",
    });

    // First PUT bumps the version to "v2" (returns 503 because no SSE listener,
    // but the in-memory content and version are still updated).
    await request(app).put("/api/remote-document/s3").send({
      content: "v2",
      expectedVersion: register.body.version,
    });

    const conflict = await request(app).put("/api/remote-document/s3").send({
      content: "v-bad",
      expectedVersion: register.body.version,
    });

    expect(conflict.status).toBe(409);
    expect(conflict.body.current).toMatchObject({
      id: "s3",
      content: "v2",
    });
  });

  it("returns 404 when opening SSE for an unknown session", async () => {
    const { app } = createApp({ homeDir, staticDirPath: projectDir });
    const response = await request(app).get("/api/remote-document/nope/events");
    expect(response.status).toBe(404);
  });

  it("delivers a save event over SSE when the session content is updated", async () => {
    const { app } = createApp({ homeDir, staticDirPath: projectDir });
    const server = app.listen(0);
    try {
      const port = (server.address() as AddressInfo).port;
      const sessionId = "sse-delivers";

      const register = await fetch(
        `http://127.0.0.1:${port}/api/remote-document`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            sessionId,
            originPath: "/draft.md",
            content: "before",
          }),
        },
      );
      expect(register.status).toBe(201);

      const events = await fetch(
        `http://127.0.0.1:${port}/api/remote-document/${sessionId}/events`,
      );
      expect(events.status).toBe(200);
      const reader = events.body?.getReader();
      if (!reader) throw new Error("Expected SSE body");

      const decoder = new TextDecoder();
      const readChunk = async () => {
        const { value, done } = await reader.read();
        if (done) return "";
        return decoder.decode(value);
      };

      const connected = await readChunk();
      expect(connected).toContain("event: connected");

      const update = await fetch(
        `http://127.0.0.1:${port}/api/remote-document/${sessionId}`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ content: "after" }),
        },
      );
      expect(update.status).toBe(200);

      let saveChunk = "";
      while (!saveChunk.includes("event: save")) {
        saveChunk += await readChunk();
      }
      expect(saveChunk).toContain('"content":"after"');

      reader.cancel();
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
  describe("live comment events", () => {
    const BASE = [
      "# Draft",
      "",
      "Keep {==the claim==}{>>Why this?<<}{#c1} here.",
      "",
      "---",
      "comments:",
      "  c1:",
      "    by: user",
      '    at: "2026-11-28T10:00:00.000Z"',
      "",
    ].join("\n");
    const C1_AT = '    at: "2026-11-28T10:00:00.000Z"\n';

    function setup() {
      fs.writeFileSync(path.join(projectDir, "draft.md"), BASE);
      const { app } = createApp({ homeDir, staticDirPath: projectDir });
      const save = (content: string) =>
        request(app)
          .put("/api/markdown-file")
          .query({ projectPath: projectDir, path: "draft.md" })
          .send({ content });
      const retainedCommentEvents = async () => {
        const response = await request(app)
          .post("/api/review-events/watch")
          .send({
            projectPath: projectDir,
            path: "draft.md",
            fromNow: false,
            includeComments: true,
            timeoutSeconds: 0,
            batchWindowSeconds: 0,
          });
        return response.body.events as Array<{
          type: string;
          comments: Array<{
            id: string;
            kind: string;
            parentId: string | null;
          }>;
        }>;
      };
      return { app, save, retainedCommentEvents };
    }

    it("emits one comment.added event for a new reviewer comment and a new reply", async () => {
      const { save, retainedCommentEvents } = setup();

      await save(
        BASE.replace(
          "here.",
          "here and {==more==}{>>Cut this<<}{#c2}.",
        ).replace(
          C1_AT,
          `${C1_AT}  c2:\n    by: user\n    at: "2026-11-28T10:05:00.000Z"\n`,
        ),
      );
      await save(
        BASE.replace(
          C1_AT,
          `${C1_AT}  c3:\n    body: Actually keep it\n    by: user\n    at: "2026-11-28T10:06:00.000Z"\n    re: c1\n`,
        ),
      );

      const events = await retainedCommentEvents();
      expect(events.map((event) => event.type)).toEqual([
        "comment.added",
        "comment.added",
      ]);
      expect(events[0]?.comments).toMatchObject([
        { id: "c2", kind: "comment", parentId: null },
      ]);
      expect(events[1]?.comments).toMatchObject([
        { id: "c3", kind: "reply", parentId: "c1" },
      ]);
    });

    it("does not emit for agent items, suggestions, edits or unchanged saves", async () => {
      const { save, retainedCommentEvents } = setup();

      await save(
        BASE.replace(
          C1_AT,
          `${C1_AT}  c2:\n    body: Done\n    by: AI\n    at: "2026-11-28T10:05:00.000Z"\n    re: c1\n`,
        ),
      );
      await save(
        `${BASE.replace("here.", "here {~~old~>new~~}{#s1}.")}suggestions:\n  s1:\n    by: user\n    at: "2026-11-28T10:05:00.000Z"\n`,
      );
      await save(BASE.replace("Why this?", "Why this, exactly?"));
      await save(BASE);

      expect(await retainedCommentEvents()).toEqual([]);
    });

    it("wakes a comments watcher but not a plain one", async () => {
      const { app, save } = setup();
      const watch = (extra: Record<string, unknown>) =>
        request(app)
          .post("/api/review-events/watch")
          .send({
            projectPath: projectDir,
            path: "draft.md",
            timeoutSeconds: 1,
            batchWindowSeconds: 0,
            ...extra,
          })
          .then((response) => response.body);
      const commentsWatch = watch({ includeComments: true });
      const plainWatch = watch({});
      await new Promise((resolve) => setTimeout(resolve, 20));

      await save(
        BASE.replace(
          "here.",
          "here and {==more==}{>>Cut this<<}{#c2}.",
        ).replace(
          C1_AT,
          `${C1_AT}  c2:\n    by: user\n    at: "2026-11-28T10:05:00.000Z"\n`,
        ),
      );

      expect(await commentsWatch).toMatchObject({
        timedOut: false,
        events: [{ type: "comment.added" }],
      });
      expect(await plainWatch).toMatchObject({ timedOut: true, events: [] });
    });

    it("returns a comment saved between two comments watches on the second one, once", async () => {
      const { app, save } = setup();
      const watch = (extra: Record<string, unknown> = {}) =>
        request(app)
          .post("/api/review-events/watch")
          .send({
            projectPath: projectDir,
            path: "draft.md",
            timeoutSeconds: 0,
            batchWindowSeconds: 0,
            includeComments: true,
            ...extra,
          })
          .then((response) => response.body);
      await watch();
      await save(
        BASE.replace(
          "here.",
          "here and {==more==}{>>Cut this<<}{#c2}.",
        ).replace(
          C1_AT,
          `${C1_AT}  c2:\n    by: user\n    at: "2026-11-28T10:05:00.000Z"\n`,
        ),
      );

      const second = await watch();
      const third = await watch();
      const explicit = await watch({ fromNow: false, afterSequence: 0 });

      expect(second.events).toMatchObject([
        { type: "comment.added", comments: [{ id: "c2" }] },
      ]);
      expect(third.events).toEqual([]);
      expect(explicit.events).toHaveLength(1);
    });

    it("keeps reporting a watcher for the grace period after a comments watcher returns", async () => {
      const { app, save } = setup();
      const watching = request(app)
        .post("/api/review-events/watch")
        .send({
          projectPath: projectDir,
          path: "draft.md",
          timeoutSeconds: 5,
          batchWindowSeconds: 0,
          includeComments: true,
        })
        .then((response) => response.body);
      await new Promise((resolve) => setTimeout(resolve, 20));
      await save(
        BASE.replace(
          "here.",
          "here and {==more==}{>>Cut this<<}{#c2}.",
        ).replace(
          C1_AT,
          `${C1_AT}  c2:\n    by: user\n    at: "2026-11-28T10:05:00.000Z"\n`,
        ),
      );
      await watching;

      const status = await request(app)
        .get("/api/review-events/status")
        .query({ projectPath: projectDir, path: "draft.md" });

      expect(status.body).toMatchObject({ watching: true, watcherCount: 1 });
    });
  });
});

describe("tab window routes", () => {
  let homeDir: string;
  let stateDir: string;
  let opened: Array<{ url: string; orcaTarget: unknown }>;

  function makeApp(orca?: {
    command: string;
    run: (
      command: string,
      args: string[],
    ) => Promise<{ exitCode: number; stdout: string; stderr: string }>;
  }) {
    return createApp({
      homeDir,
      stateDir,
      port: 7373,
      tabBatchMinutes: 120,
      staticDirPath: homeDir,
      ...(orca ? { orca } : {}),
      openTabWindow: async (windowRequest) => {
        opened.push(windowRequest);
        return true;
      },
    });
  }

  beforeEach(() => {
    homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "roughdraft-tabs-home-"));
    stateDir = path.join(homeDir, "state");
    opened = [];
  });

  afterEach(() => {
    fs.rmSync(homeDir, { recursive: true, force: true });
  });

  it("opens the first document in a window, queues the second, and lists both", async () => {
    const { app, dispose } = makeApp();
    try {
      const first = await request(app)
        .post("/api/tabs/open")
        .send({ tabs: [{ path: "/docs/a.md", label: "plan" }] });
      expect(first.status).toBe(200);
      expect(first.body.results).toEqual([
        {
          path: "/docs/a.md",
          status: "open-window",
          windowId: first.body.windowId,
        },
      ]);
      expect(first.body.url).toBe(
        `/tabs?window=${first.body.windowId}&tab=%2Fdocs%2Fa.md&active=%2Fdocs%2Fa.md`,
      );

      const second = await request(app)
        .post("/api/tabs/open")
        .send({ tabs: [{ path: "/docs/b.md" }] });
      expect(second.body.results[0]).toMatchObject({
        path: "/docs/b.md",
        status: "queued",
      });
      expect(typeof second.body.results[0].releaseAt).toBe("string");

      const listing = await request(app).get("/api/tabs");
      expect(listing.body.queue.items).toMatchObject([{ path: "/docs/b.md" }]);
      expect(listing.body.queue.releaseAt).toBe(
        second.body.results[0].releaseAt,
      );
      expect(listing.body.windows).toMatchObject([
        { id: first.body.windowId, pending: true },
      ]);
    } finally {
      dispose();
    }
  });

  it("answers a window's poll with its commands and the queue", async () => {
    const { app, dispose } = makeApp();
    try {
      const first = await request(app)
        .post("/api/tabs/open")
        .send({ tabs: [{ path: "/docs/a.md" }] });
      const windowId = first.body.windowId;
      const tab = {
        path: "/docs/a.md",
        label: null,
        active: true,
        done: false,
        openThreads: 1,
      };
      const idle = await request(app)
        .post("/api/tab-windows/poll")
        .send({ windowId, tabs: [tab] });
      expect(idle.body).toEqual({
        commands: [],
        queue: { count: 0, releaseAt: expect.any(String) },
      });

      await request(app)
        .post("/api/tabs/open")
        .send({ tabs: [{ path: "/docs/b.md", since: "HEAD~1" }], now: true });
      await request(app).post("/api/tabs/focus").send({ path: "/docs/a.md" });
      const poll = await request(app)
        .post("/api/tab-windows/poll")
        .send({ windowId, tabs: [tab] });
      expect(poll.body.commands).toEqual([
        {
          type: "add",
          tabs: [{ path: "/docs/b.md", label: null, since: "HEAD~1" }],
        },
        { type: "focus", path: "/docs/a.md" },
      ]);
    } finally {
      dispose();
    }
  });

  it("closes a tab or drops a queued document", async () => {
    const { app, dispose } = makeApp();
    try {
      const first = await request(app)
        .post("/api/tabs/open")
        .send({ tabs: [{ path: "/docs/a.md" }] });
      await request(app)
        .post("/api/tab-windows/poll")
        .send({
          windowId: first.body.windowId,
          tabs: [
            {
              path: "/docs/a.md",
              label: null,
              active: true,
              done: false,
              openThreads: 0,
            },
          ],
        });
      await request(app)
        .post("/api/tabs/open")
        .send({ tabs: [{ path: "/docs/b.md" }] });

      const closeTab = await request(app)
        .post("/api/tabs/close")
        .send({ path: "/docs/a.md" });
      expect(closeTab.body).toMatchObject({ closed: true, from: "window" });
      const dropQueued = await request(app)
        .post("/api/tabs/close")
        .send({ path: "/docs/b.md" });
      expect(dropQueued.body).toEqual({ closed: true, from: "queue" });
      const missing = await request(app)
        .post("/api/tabs/focus")
        .send({ path: "/docs/zzz.md" });
      expect(missing.body).toEqual({ focused: false });
    } finally {
      dispose();
    }
  });

  it("releases the queue and returns the window to open, or opens it itself", async () => {
    const { app, dispose } = makeApp();
    try {
      await request(app)
        .post("/api/tabs/open")
        .send({ tabs: [{ path: "/docs/a.md" }] });
      await request(app)
        .post("/api/tabs/open")
        .send({
          tabs: [{ path: "/docs/b.md" }],
          orcaTarget: { command: "orca", worktree: "id:w" },
        });
      // No window ever polled: the pending window expires after 30 s.
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(Date.now() + 60_000);
      try {
        const release = await request(app).post("/api/tabs/release").send({});
        expect(release.body.released).toBe(1);
        expect(release.body.url).toContain("tab=%2Fdocs%2Fb.md");
        expect(opened).toEqual([]);

        // The window the release returned is never opened: it expires too.
        vi.setSystemTime(Date.now() + 60_000);
        await request(app)
          .post("/api/tabs/open")
          .send({
            tabs: [{ path: "/docs/c.md" }],
            now: true,
            orcaTarget: { command: "orca", worktree: "id:w" },
            open: true,
          });
        expect(opened).toEqual([
          {
            url: expect.stringMatching(
              /^http:\/\/localhost:7373\/tabs\?window=.+tab=%2Fdocs%2Fc\.md/,
            ),
            orcaTarget: { command: "orca", worktree: "id:w" },
          },
        ]);
      } finally {
        vi.useRealTimers();
      }
    } finally {
      dispose();
    }
  });

  it("keeps the queue across a server restart", async () => {
    const first = makeApp();
    try {
      await request(first.app)
        .post("/api/tabs/open")
        .send({ tabs: [{ path: "/docs/a.md" }] });
      await request(first.app)
        .post("/api/tabs/open")
        .send({ tabs: [{ path: "/docs/b.md" }] });
    } finally {
      first.dispose();
    }

    const restarted = createApp({
      homeDir,
      stateDir,
      restoreTabQueue: true,
      staticDirPath: homeDir,
      openTabWindow: async () => true,
    });
    try {
      const listing = await request(restarted.app).get("/api/tabs");
      expect(listing.body.queue.items).toMatchObject([{ path: "/docs/b.md" }]);
      expect(listing.body.queue.releaseAt).toEqual(expect.any(String));
    } finally {
      restarted.dispose();
    }
  });

  it("reports a plain single-document page as single-page", async () => {
    const { app, dispose } = makeApp();
    try {
      await request(app)
        .get("/api/open-requests/poll")
        .query({ clientId: "plain", path: "/docs/a.md" });

      const response = await request(app)
        .post("/api/tabs/open")
        .send({ tabs: [{ path: "/docs/a.md" }] });

      expect(response.body.results).toEqual([
        { path: "/docs/a.md", status: "single-page" },
      ]);
      expect(response.body.url).toBeUndefined();
    } finally {
      dispose();
    }
  });

  it("rejects requests with no path", async () => {
    const { app, dispose } = makeApp();
    try {
      expect(
        (await request(app).post("/api/tabs/open").send({ tabs: [] })).status,
      ).toBe(400);
      expect((await request(app).post("/api/tabs/focus").send({})).status).toBe(
        400,
      );
      expect(
        (await request(app).post("/api/tab-windows/poll").send({})).status,
      ).toBe(400);
    } finally {
      dispose();
    }
  });

  describe("a caller inside an Orca worktree", () => {
    const callerTarget = { command: "orca", worktree: "id:B" };

    /** Answers `orca tab list` with whatever `shown` holds when asked. */
    function fakeWorktreeOrca() {
      const calls: string[][] = [];
      const shown: Array<{ browserPageId: string; url: string }> = [];
      return {
        calls,
        shown,
        orca: {
          command: "orca",
          run: async (_command: string, args: string[]) => {
            calls.push(args);
            const result =
              args[1] === "list"
                ? {
                    tabs: shown.map((tab) => ({
                      ...tab,
                      active: false,
                      loadError: null,
                    })),
                  }
                : { switched: true };
            return {
              exitCode: 0,
              stdout: JSON.stringify({ ok: true, result }),
              stderr: "",
            };
          },
        },
      };
    }

    /** Opens /docs/a.md from outside Orca and makes its window live. */
    async function openLiveWindow(app: ReturnType<typeof makeApp>["app"]) {
      const first = await request(app)
        .post("/api/tabs/open")
        .send({ tabs: [{ path: "/docs/a.md" }] });
      const windowId = first.body.windowId as string;
      await request(app)
        .post("/api/tab-windows/poll")
        .send({
          windowId,
          tabs: [
            {
              path: "/docs/a.md",
              label: null,
              active: true,
              done: false,
              openThreads: 0,
            },
          ],
        });
      return windowId;
    }

    it("opens a window in the caller's worktree when the live window is elsewhere", async () => {
      const fake = fakeWorktreeOrca();
      const { app, dispose } = makeApp(fake.orca);
      try {
        const liveWindow = await openLiveWindow(app);
        const response = await request(app)
          .post("/api/tabs/open")
          .send({
            tabs: [{ path: "/docs/b.md" }],
            now: true,
            orcaTarget: callerTarget,
          });
        expect(response.body.results[0].status).toBe("open-window");
        expect(response.body.url).toEqual(expect.any(String));
        expect(response.body.windowId).not.toBe(liveWindow);
      } finally {
        dispose();
      }
    });

    it("does not count a document as shown when its window is in another worktree", async () => {
      const fake = fakeWorktreeOrca();
      const { app, dispose } = makeApp(fake.orca);
      try {
        const liveWindow = await openLiveWindow(app);
        const response = await request(app)
          .post("/api/tabs/open")
          .send({
            tabs: [{ path: "/docs/a.md" }],
            now: true,
            orcaTarget: callerTarget,
          });
        expect(response.body.results[0].status).toBe("open-window");
        expect(response.body.url).toEqual(expect.any(String));
        expect(response.body.windowId).not.toBe(liveWindow);

        const poll = await request(app)
          .post("/api/tab-windows/poll")
          .send({ windowId: liveWindow, tabs: [] });
        expect(poll.body.commands).toContainEqual({
          type: "close",
          path: "/docs/a.md",
        });
      } finally {
        dispose();
      }
    });

    it("reuses the live window when its Orca tab is in the caller's worktree", async () => {
      const fake = fakeWorktreeOrca();
      const { app, dispose } = makeApp(fake.orca);
      try {
        const liveWindow = await openLiveWindow(app);
        fake.shown.push({
          browserPageId: "page-w",
          url: `http://localhost:7373/tabs?window=${liveWindow}&tab=%2Fdocs%2Fa.md`,
        });
        const response = await request(app)
          .post("/api/tabs/open")
          .send({
            tabs: [{ path: "/docs/b.md" }],
            now: true,
            orcaTarget: callerTarget,
          });
        expect(response.body.results[0]).toMatchObject({
          path: "/docs/b.md",
          status: "added",
          windowId: liveWindow,
        });
        expect(response.body.url).toBeUndefined();
        expect(fake.calls).toContainEqual([
          "tab",
          "switch",
          "--page",
          "page-w",
          "--focus",
          "--json",
        ]);
      } finally {
        dispose();
      }
    });

    it("keeps reusing the live window for a caller outside Orca", async () => {
      const fake = fakeWorktreeOrca();
      const { app, dispose } = makeApp(fake.orca);
      try {
        const liveWindow = await openLiveWindow(app);
        const response = await request(app)
          .post("/api/tabs/open")
          .send({ tabs: [{ path: "/docs/b.md" }], now: true });
        expect(response.body.results[0]).toMatchObject({
          path: "/docs/b.md",
          status: "added",
          windowId: liveWindow,
        });
        expect(response.body.url).toBeUndefined();
        expect(fake.calls).toEqual([]);
      } finally {
        dispose();
      }
    });
  });
});

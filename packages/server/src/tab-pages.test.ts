import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "./index.js";
import { parseTabBackendUrl } from "./tab-pages.js";

describe("HTML pages as tabs", () => {
  let dir: string;
  let page: string;
  const disposers: Array<() => void> = [];

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "roughdraft-tab-pages-"));
    page = path.join(dir, "review.html");
    fs.writeFileSync(page, "<title>Tareas &amp; más</title><script>1</script>");
  });

  afterEach(() => {
    for (const dispose of disposers.splice(0)) dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function makeApp() {
    const { app, dispose } = createApp({
      homeDir: dir,
      stateDir: path.join(dir, "state"),
      port: 7373,
      staticDirPath: dir,
      openTabWindow: async () => true,
    });
    disposers.push(dispose);
    return app;
  }

  const describeTab = async (app: ReturnType<typeof makeApp>) =>
    (
      await request(app)
        .post("/api/tabs/metadata")
        .send({ paths: [page] })
    ).body.documents[0];

  it("takes only a local http server that is not Roughdraft as a backend", () => {
    expect(parseTabBackendUrl("http://127.0.0.1:21112/?t=a_b-c", 7373)).toBe(
      "http://127.0.0.1:21112/?t=a_b-c",
    );
    for (const refused of [
      "http://127.0.0.1:7373/",
      "http://localhost:7373/",
      "http://example.com:8000/",
      "http://127.evil.example:8000/",
      "https://127.0.0.1:8000/",
      "file:///tmp/a.html",
      "not a url",
    ]) {
      expect(parseTabBackendUrl(refused, 7373), refused).toBeNull();
    }
  });

  it("gives a round to a page whose tab was opened before rounds were kept", async () => {
    const backend = "http://127.0.0.1:21112/?t=secret";
    fs.mkdirSync(path.join(dir, "state"));
    fs.writeFileSync(
      path.join(dir, "state", "tab-pages.json"),
      JSON.stringify({ [page]: backend }),
    );
    // The window reports the tab by itself: nobody runs `open` again.
    expect(await describeTab(makeApp())).toMatchObject({ backend, round: 1 });
  });

  it("remembers a page's backend, across a restart and a later add without one", async () => {
    const backend = "http://127.0.0.1:21112/?t=secret";
    const app = makeApp();
    const added = await request(app)
      .post("/api/tabs/open")
      .send({ tabs: [{ path: page, backend }] });
    expect(added.body.results).toMatchObject([{ hasBackend: true }]);

    const restarted = makeApp();
    await request(restarted)
      .post("/api/tabs/open")
      .send({ tabs: [{ path: page }], now: true });
    expect(await describeTab(restarted)).toEqual({
      path: page,
      backend,
      round: 1,
      title: "Tareas & más",
      blocking: false,
    });
    const listing = (await request(restarted).get("/api/tabs")).body;
    expect(listing.windows[0].tabs).toMatchObject([
      { path: page, kind: "html" },
    ]);
    expect(JSON.stringify(listing)).not.toContain("secret");
  });

  it("refuses other file types and backends it must not frame", async () => {
    const app = makeApp();
    for (const tab of [
      { path: path.join(dir, "a.pdf") },
      { path: page, backend: "http://localhost:7373/" },
      { path: path.join(dir, "a.md"), backend: "http://127.0.0.1:9/" },
    ]) {
      const response = await request(app)
        .post("/api/tabs/open")
        .send({ tabs: [tab] });
      expect(response.status, JSON.stringify(tab)).toBe(400);
    }
  });

  it("serves a page without a backend sandboxed and cut off from the network", async () => {
    const app = makeApp();
    const response = await request(app)
      .get("/api/tab-page")
      .query({ path: page });

    expect(response.status).toBe(200);
    expect(response.text).toBe(fs.readFileSync(page, "utf8"));
    const csp = response.headers["content-security-policy"];
    expect(csp).toContain("sandbox ");
    expect(csp).not.toContain("allow-same-origin");
    expect(csp).toContain("connect-src 'none'");

    const other = path.join(dir, "secret.txt");
    fs.writeFileSync(other, "secret");
    for (const refused of [other, "review.html", path.join(dir, "no.html")]) {
      const result = await request(app)
        .get("/api/tab-page")
        .query({ path: refused });
      expect(result.status, refused).toBe(404);
    }
  });
});

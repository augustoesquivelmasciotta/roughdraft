import fs from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "./index.js";

/** What a browser adds to a request that a page of another origin sends. */
const FOREIGN_PAGES: Record<string, Record<string, string>> = {
  "another site": {
    Origin: "https://evil.example",
    "Sec-Fetch-Site": "cross-site",
  },
  "another port of this machine": {
    Origin: "http://localhost:8123",
    "Sec-Fetch-Site": "same-site",
  },
  "a sandboxed page": { Origin: "null", "Sec-Fetch-Site": "cross-site" },
  "a browser that sends no Sec-Fetch-Site": { Origin: "https://evil.example" },
  "a name an attacker points at this machine": {
    Host: "evil.example:7373",
    Origin: "http://evil.example:7373",
    "Sec-Fetch-Site": "same-origin",
  },
  "such a name that starts like a loopback address": {
    Host: "127.0.0.1.evil.example:7373",
    Origin: "http://127.0.0.1.evil.example:7373",
    "Sec-Fetch-Site": "same-origin",
  },
};

describe("requests from pages of another origin", () => {
  let dir: string;
  let dispose: () => void;
  let server: Server;
  let statusFile: string;

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "roughdraft-guard-"));
    fs.writeFileSync(path.join(dir, "doc.md"), "# Doc\n");
    statusFile = path.join(dir, "doc-status.json");
    const created = createApp({
      homeDir: dir,
      stateDir: path.join(dir, "state"),
      staticDirPath: dir,
      openTabWindow: async () => true,
    });
    dispose = created.dispose;
    server = createServer(created.app);
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
  });

  afterEach(async () => {
    dispose();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const finishReview = (headers: Record<string, string>) =>
    request(server)
      .post("/api/review-events")
      .query({ projectPath: dir, path: "doc.md" })
      .set(headers);

  for (const [who, headers] of Object.entries(FOREIGN_PAGES)) {
    it(`refuses to finish a review for ${who}`, async () => {
      const response = await finishReview(headers);

      expect(response.status).toBe(403);
      expect(fs.existsSync(statusFile)).toBe(false);
    });
  }

  it("refuses every other state-changing request from another origin", async () => {
    const foreign = FOREIGN_PAGES["another site"] as Record<string, string>;
    const attempts = [
      request(server)
        .put("/api/markdown-file")
        .query({ projectPath: dir, path: "doc.md" })
        .send({ content: "hacked" }),
      request(server).delete("/api/pages/doc").query({ projectPath: dir }),
      request(server)
        .post("/api/tabs/open")
        .send({ tabs: [{ path: path.join(dir, "doc.md") }] }),
      // A GET that registers a listening tab: `open` would trust it.
      request(server)
        .get("/api/open-requests/poll")
        .query({ clientId: "x", path: path.join(dir, "doc.md") }),
    ];
    for (const attempt of attempts) {
      const response = await attempt.set(foreign);
      expect(response.status, `${attempt.method} ${attempt.url}`).toBe(403);
    }
    expect(fs.readFileSync(path.join(dir, "doc.md"), "utf8")).toBe("# Doc\n");
  });

  it("still takes the CLI, Roughdraft's own page and the dev proxy", async () => {
    const { port } = server.address() as AddressInfo;
    // The CLI: Node's own fetch, whatever headers it adds.
    const cli = await fetch(
      `http://127.0.0.1:${port}/api/review-events?${new URLSearchParams({ projectPath: dir, path: "doc.md" })}`,
      { method: "POST" },
    );
    expect(cli.status).toBe(201);

    const own = [
      {
        Origin: `http://127.0.0.1:${port}`,
        "Sec-Fetch-Site": "same-origin",
      },
      // Served over plain http on a network address: no Sec-Fetch-Site.
      { Host: "100.64.0.7:7373", Origin: "http://100.64.0.7:7373" },
      // Vite rewrites Host and keeps Origin.
      {
        Host: "localhost:4317",
        Origin: "http://127.0.0.1:4318",
        "Sec-Fetch-Site": "same-origin",
      },
    ];
    for (const headers of own) {
      expect(
        (await finishReview(headers)).status,
        JSON.stringify(headers),
      ).toBe(201);
    }
  });

  it("takes any host name once a token protects the server", async () => {
    const hosted = createApp({
      homeDir: dir,
      staticDirPath: dir,
      remoteDocumentToken: "secret",
    });
    const response = await request(hosted.app)
      .post("/api/review-events")
      .query({ projectPath: dir, path: "doc.md" })
      .set({ Host: "mac.example.net", Origin: "http://mac.example.net" });
    hosted.dispose();
    expect(response.status).toBe(201);
  });
});

describe("local files opened from a document's link", () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "roughdraft-files-"));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const serve = async (name: string) => {
    fs.writeFileSync(path.join(dir, name), "<script>1</script>");
    const { app, dispose } = createApp({ homeDir: dir, staticDirPath: dir });
    const response = await request(app)
      .get("/api/files")
      .query({ projectPath: dir, path: name });
    dispose();
    expect(response.status).toBe(200);
    return response.headers;
  };

  it.each([
    "page.html",
    "page.HTM",
    "page.xhtml",
    "drawing.svg",
    "feed.xml",
  ])("serves %s sandboxed, without Roughdraft's origin or network", async (name) => {
    const headers = await serve(name);
    const csp = headers["content-security-policy"];
    expect(csp).toContain("sandbox ");
    expect(csp).not.toContain("allow-same-origin");
    expect(csp).toContain("connect-src 'none'");
    expect(headers["x-content-type-options"]).toBe("nosniff");
  });

  it("leaves a PDF alone: the browser's viewer does not run in a sandbox", async () => {
    const headers = await serve("paper.pdf");
    expect(headers["content-security-policy"]).toBeUndefined();
    expect(headers["content-type"]).toBe("application/pdf");
    expect(headers["x-content-type-options"]).toBe("nosniff");
  });
});

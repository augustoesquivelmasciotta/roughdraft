import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "./index";
import { extractDocumentTitle, hasBlockingFrontMatter } from "./tab-metadata";

describe("extractDocumentTitle", () => {
  it.each([
    ["# Plain\n\ntext", "Plain"],
    ["intro\n\n## Sub\n\n# Later one ##\n", "Later one"],
    ["Underlined\n===\n", "Underlined"],
    ["---\ntitle: x\n# not this\n---\n# Real\n", "Real"],
    ["```sh\n# a shell comment\n```\n# Real\n", "Real"],
    ["<!--\n# hidden\n-->\n# Real\n", "Real"],
    [
      "# {==Marked==}{>>why<<}{#c1} {~~old~>new~~} **bold** [link](u) `a_b`\n",
      "Marked new bold link a_b",
    ],
  ])("reads the first H1 of %j", (markdown, title) => {
    expect(extractDocumentTitle(markdown)).toBe(title);
  });

  it("is null without an H1", () => {
    expect(extractDocumentTitle("## Only a subtitle\n\nText.\n")).toBeNull();
    expect(extractDocumentTitle("- item\n===\n")).toBeNull();
  });
});

describe("hasBlockingFrontMatter", () => {
  it("reads severity from front matter only", () => {
    expect(hasBlockingFrontMatter("---\nseverity: blocking\n---\n# A")).toBe(
      true,
    );
    expect(hasBlockingFrontMatter("---\nseverity: today\n---\n# A")).toBe(
      false,
    );
    expect(hasBlockingFrontMatter("# A\n\nseverity: blocking\n")).toBe(false);
  });
});

describe("POST /api/tabs/metadata", () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "roughdraft-metadata-"));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function write(name: string, content: string) {
    const file = path.join(dir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
    return file;
  }

  it("answers each path with its title and blocking severity", async () => {
    const titled = write("titled.md", "# Titled\n");
    const waiting = write("waiting.md", "no heading\n");
    const finished = write("finished.md", "# Finished\n");
    const secret = write("secret.txt", "# Not Markdown\n");
    const missing = path.join(dir, "missing.md");
    write(
      ".batch-queue/review-batch/ledger.json",
      JSON.stringify({
        entries: [
          { path: waiting, severity: "blocking", state: "released" },
          { path: finished, severity: "blocking", state: "done" },
        ],
      }),
    );
    const { app } = createApp({ homeDir: dir, staticDirPath: dir });

    const response = await request(app)
      .post("/api/tabs/metadata")
      .send({ paths: [titled, waiting, finished, secret, missing] });

    expect(response.body.documents).toEqual([
      { path: titled, title: "Titled", blocking: false },
      { path: waiting, title: null, blocking: true },
      { path: finished, title: "Finished", blocking: false },
      { path: secret, title: null, blocking: false },
      { path: missing, title: null, blocking: false },
    ]);
  });

  it("refuses a request without paths", async () => {
    const { app } = createApp({ homeDir: dir, staticDirPath: dir });

    const response = await request(app).post("/api/tabs/metadata").send({});

    expect(response.status).toBe(400);
  });
});

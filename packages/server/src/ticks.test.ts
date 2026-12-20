import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "./index";
import { detectNewTicks, parseTaskItems, TickStore } from "./ticks";

describe("detectNewTicks", () => {
  it("returns the items whose box went from unchecked to checked", () => {
    expect(
      detectNewTicks("- [ ] One\n- [ ] Two\n", "- [x] One\n- [ ] Two\n"),
    ).toEqual(["One"]);
  });

  it("ignores boxes that were already checked, unticked ones and new items", () => {
    expect(
      detectNewTicks(
        "- [x] Old\n- [x] Back\n",
        "- [x] Old\n- [ ] Back\n- [x] Brand new\n",
      ),
    ).toEqual([]);
  });

  it("reads other bullet styles, ordered items, nesting and ignores code fences", () => {
    const before =
      "* [ ] Star\n1. [ ] Ordered\n  - [ ] Nested\n```\n- [ ] Code\n```\n";
    const after =
      "* [x] Star\n1. [x] Ordered\n  - [X] Nested\n```\n- [x] Code\n```\n";

    expect(detectNewTicks(before, after).sort()).toEqual([
      "Nested",
      "Ordered",
      "Star",
    ]);
  });

  it("keeps review markup on the item's line out of its text", () => {
    const items = parseTaskItems(
      '- [x] Ship {==it==}{>>Why?<<}{#c1} now {id="c2" by="AI"}\n',
    );

    expect(items.map((item) => item.text)).toEqual(["Ship it now"]);
  });

  it("gives an item its own line plus the lines nested under it", () => {
    const items = parseTaskItems(
      "- [x] Parent\n  - child\n\n    more\n- [ ] Next\n",
    );

    expect(
      items.map((item) => [item.line, item.endLine, item.checked]),
    ).toEqual([
      [1, 4, true],
      [5, 5, false],
    ]);
  });
});

describe("TickStore", () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "roughdraft-ticks-"));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("records a tick, keeps the newest entry per item and reads it back", () => {
    const store = TickStore.forStateDir(path.join(dir, "state"));
    const file = path.join(dir, "d.md");

    store.recordFromSave(
      file,
      "- [ ] A\n- [ ] B\n",
      "- [x] A\n- [ ] B\n",
      "t1",
    );
    store.recordFromSave(
      file,
      "- [ ] A\n- [ ] B\n",
      "- [x] A\n- [x] B\n",
      "t2",
    );

    expect(store.read(file).map((tick) => [tick.itemText, tick.at])).toEqual([
      ["A", "t2"],
      ["B", "t2"],
    ]);
    expect(store.read(path.join(dir, "other.md"))).toEqual([]);
  });

  it("records nothing when no box was ticked", () => {
    const store = TickStore.forStateDir(path.join(dir, "state"));

    store.recordFromSave(
      path.join(dir, "d.md"),
      "- [x] A\n",
      "- [x] A\nmore\n",
    );

    expect(fs.existsSync(path.join(dir, "state"))).toBe(false);
  });
});

describe("the browser save records ticks", () => {
  let homeDir: string;
  let stateDir: string;

  beforeEach(() => {
    homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "roughdraft-ticks-home-"));
    stateDir = path.join(homeDir, "state");
  });

  afterEach(() => {
    fs.rmSync(homeDir, { recursive: true, force: true });
  });

  it("records a box flipped by PUT /api/markdown-file, and not an edit made on disk", async () => {
    const file = path.join(homeDir, "draft.md");
    fs.writeFileSync(file, "- [ ] Ship it\n- [ ] Keep\n");
    const { app } = createApp({ homeDir, stateDir, staticDirPath: homeDir });
    const store = TickStore.forStateDir(stateDir);

    fs.writeFileSync(file, "- [x] Keep\n- [ ] Ship it\n");
    expect(store.read(file)).toEqual([]);

    const response = await request(app)
      .put("/api/markdown-file")
      .query({ projectPath: homeDir, path: "draft.md" })
      .send({ content: "- [x] Keep\n- [x] Ship it\n" });

    expect(response.status).toBe(200);
    expect(store.read(file)).toEqual([
      expect.objectContaining({
        path: file,
        itemText: "Ship it",
        by: "user",
        at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
      }),
    ]);
  });
});

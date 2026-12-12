import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getDocumentFileTitle,
  getDocumentProjectLabel,
  isBlockingTitle,
  readTabPanelOpen,
  writeTabPanelOpen,
} from "../src/tab-panel";
import { createMemoryStorage } from "./memory-storage";

beforeEach(() => {
  vi.stubGlobal("localStorage", createMemoryStorage());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("document list labels", () => {
  it("uses the file name without its Markdown extension", () => {
    expect(getDocumentFileTitle("/docs/2026-12-12-plan.md")).toBe(
      "2026-12-12-plan",
    );
    expect(getDocumentFileTitle("C:\\docs\\Notes.MD")).toBe("Notes");
    expect(getDocumentFileTitle("/docs/.md")).toBe(".md");
  });

  it("names the folder above revisiones or .context, else the parent", () => {
    expect(getDocumentProjectLabel("/home/x/cursos/revisiones/a.md")).toBe(
      "cursos",
    );
    expect(getDocumentProjectLabel("/home/x/cursos/revisiones/old/a.md")).toBe(
      "cursos",
    );
    expect(getDocumentProjectLabel("/repo/wt/.context/plan.md")).toBe("wt");
    expect(getDocumentProjectLabel("/home/x/notes/a.md")).toBe("notes");
    expect(getDocumentProjectLabel("/a.md")).toBe("");
  });
});

describe("blocking titles", () => {
  it.each([
    "Blocking: merge",
    "BLOQUEANTE, decidir",
    "🆕 blocking question",
    "[Blocking] plan",
  ])("marks %j", (title) => {
    expect(isBlockingTitle(title)).toBe(true);
  });

  it.each([
    "Non-blocking follow-ups",
    "Blockings and tackles",
    "Why this is blocking",
  ])("leaves %j alone", (title) => {
    expect(isBlockingTitle(title)).toBe(false);
  });
});

describe("the list's hidden or shown choice", () => {
  it("starts shown on a wide window and hidden on a narrow one", () => {
    expect(readTabPanelOpen(1280)).toBe(true);
    expect(readTabPanelOpen(600)).toBe(false);
  });

  it("keeps the choice over the width default", () => {
    writeTabPanelOpen(false);
    expect(readTabPanelOpen(1280)).toBe(false);
    writeTabPanelOpen(true);
    expect(readTabPanelOpen(600)).toBe(true);
  });

  it("falls back to the width when storage throws", () => {
    const blocked = () => {
      throw new Error("blocked");
    };
    vi.stubGlobal("localStorage", { getItem: blocked, setItem: blocked });

    expect(() => writeTabPanelOpen(false)).not.toThrow();
    expect(readTabPanelOpen(1280)).toBe(true);
  });
});

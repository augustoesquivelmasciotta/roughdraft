import { afterEach, describe, expect, it } from "vitest";
import { classifyLinkTarget, linkSplitStore, wantsNewTab } from "./link-split";

const base = "http://localhost:7373/?path=/docs/review.md";

describe("classifyLinkTarget", () => {
  it("shows web pages in the split view", () => {
    expect(classifyLinkTarget("https://www.notion.so/page-123", base)).toEqual({
      kind: "split",
      url: "https://www.notion.so/page-123",
    });
    expect(classifyLinkTarget("http://example.com", base)).toEqual({
      kind: "split",
      url: "http://example.com/",
    });
  });

  it("shows other review documents and local files served by Roughdraft", () => {
    expect(
      classifyLinkTarget("http://localhost:7373/?path=/docs/other.md", base),
    ).toEqual({
      kind: "split",
      url: "http://localhost:7373/?path=/docs/other.md",
    });
    expect(classifyLinkTarget("/api/files?path=/docs/a.pdf", base)).toEqual({
      kind: "split",
      url: "http://localhost:7373/api/files?path=/docs/a.pdf",
    });
  });

  it("hands mail and phone links to the browser", () => {
    expect(classifyLinkTarget("mailto:a@b.c", base)).toEqual({
      kind: "external",
      url: "mailto:a@b.c",
    });
  });

  it("leaves anchors in this document and unknown schemes alone", () => {
    expect(classifyLinkTarget("#section", base)).toEqual({ kind: "none" });
    expect(classifyLinkTarget(`${base}#section`, base)).toEqual({
      kind: "none",
    });
    expect(classifyLinkTarget("javascript:alert(1)", base)).toEqual({
      kind: "none",
    });
    expect(classifyLinkTarget("", base)).toEqual({ kind: "none" });
  });
});

describe("wantsNewTab", () => {
  const click = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false };
  it("opens a new tab for modifier and middle clicks only", () => {
    expect(wantsNewTab(click)).toBe(false);
    expect(wantsNewTab({ ...click, metaKey: true })).toBe(true);
    expect(wantsNewTab({ ...click, ctrlKey: true })).toBe(true);
    expect(wantsNewTab({ ...click, button: 1 })).toBe(true);
  });
});

describe("linkSplitStore", () => {
  afterEach(() => linkSplitStore.close());

  it("holds one open link and tells listeners about changes", () => {
    let calls = 0;
    const stop = linkSplitStore.subscribe(() => calls++);
    linkSplitStore.open({ url: "https://a.test/", label: "A" });
    linkSplitStore.open({ url: "https://a.test/", label: "A" });
    linkSplitStore.open({ url: "https://b.test/", label: "B" });
    expect(linkSplitStore.get()).toEqual({
      url: "https://b.test/",
      label: "B",
    });
    linkSplitStore.close();
    stop();
    expect(calls).toBe(3);
    expect(linkSplitStore.get()).toBeNull();
  });
});

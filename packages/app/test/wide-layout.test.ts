import { describe, expect, it } from "vitest";
import { markdownHasImage, markdownHasTable } from "../src/wide-layout";

describe("markdownHasTable", () => {
  it("detects a GFM table", () => {
    expect(markdownHasTable("| a | b |\n|---|---|\n| 1 | 2 |")).toBe(true);
  });

  it("detects a table without outer pipes and with alignment colons", () => {
    expect(markdownHasTable("a | b\n:---: | ---:\n1 | 2")).toBe(true);
  });

  it("ignores prose, lists and horizontal rules", () => {
    expect(
      markdownHasTable("# Title\n\n- item\n\ntext | with a pipe\n\n---\n"),
    ).toBe(false);
  });

  it("ignores a table that only appears inside a code fence", () => {
    expect(
      markdownHasTable("```\n| a | b |\n|---|---|\n```\n\nplain text"),
    ).toBe(false);
  });
});

describe("markdownHasImage", () => {
  it("detects an image", () => {
    expect(markdownHasImage("text\n\n![alt](img/a.png)\n")).toBe(true);
    expect(markdownHasImage('![](a.png "title")')).toBe(true);
  });

  it("ignores links, video embeds and images inside a code fence", () => {
    expect(markdownHasImage("[a link](a.png)")).toBe(false);
    expect(markdownHasImage("![demo](clips/demo.mp4)")).toBe(false);
    expect(markdownHasImage("```\n![alt](a.png)\n```\n")).toBe(false);
  });
});

import { describe, expect, it } from "vitest";
import {
  criticMarkdownToEditorState,
  editorStateToCriticMarkdown,
} from "../src/critic-markup";
import {
  findOwnSettledSuggestions,
  withoutSuggestions,
} from "../src/own-suggestions";

const AT = "2026-12-30T10:00:00.000Z";
const mark = (id: string, by: string) =>
  `{++word ++}{id="${id}" by="${by}" at="${AT}"}`;
const comment = (id: string, by: string, re: string) =>
  `{>>text<<}{id="${id}" by="${by}" at="${AT}" re="${re}"}`;
const doc = (inline: string) => `# Plan\n\nA ${inline}here.\n`;

describe("which suggestions of the reader go into the text", () => {
  it("takes theirs, and leaves an agent's and an unsigned one", () => {
    const shown = doc(
      `${mark("s1", "user")}${mark("s2", "AI")}${mark("s3", "Claude")}{++word ++}`,
    );

    expect(findOwnSettledSuggestions(shown, shown)).toEqual(["s1"]);
  });

  it("waits while a comment on it is unanswered or unread", () => {
    const asked = `${mark("s1", "user")}${comment("c1", "user", "s1")}`;
    const answered = `${asked}${comment("c2", "AI", "c1")}`;

    expect(findOwnSettledSuggestions(doc(asked), doc(asked))).toEqual([]);
    expect(findOwnSettledSuggestions(doc(answered), doc(asked))).toEqual([]);
    expect(findOwnSettledSuggestions(doc(answered), doc(answered))).toEqual([
      "s1",
    ]);
  });

  it("gives back the text from before them", () => {
    expect(withoutSuggestions(doc(mark("s1", "user")), ["s1"])).toBe(doc(""));
    expect(withoutSuggestions(doc(""), ["s1"])).toBe(doc(""));
  });

  // The page writes every suggestion with an author on save. Signing one that
  // had none as the reader's would take it in on the reload after.
  it.each([
    ["with no metadata", "{++word ++}"],
    ["whose attributes name nobody", `{++word ++}{id="s1" at="${AT}"}`],
  ])("a save never signs as theirs one %s", (_case, inline) => {
    const { doc: content, comments } = criticMarkdownToEditorState(doc(inline));
    const { roughdraftSource: _source, ...edited } =
      content as typeof content & {
        roughdraftSource?: unknown;
      };
    const saved = editorStateToCriticMarkdown(edited, comments);

    expect(saved).toContain('by="AI"');
    expect(findOwnSettledSuggestions(saved, saved)).toEqual([]);
  });
});

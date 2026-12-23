import { Editor } from "@tiptap/core";
import { afterEach, describe, expect, it } from "vitest";
import {
  criticMarkdownToEditorState,
  editorStateToCriticMarkdown,
} from "../src/critic-markup";
import { createEditorExtensions } from "../src/editor-extensions";

let editor: Editor | null = null;

/**
 * Opens markdown in a real editor. Saving copies untouched blocks verbatim from
 * the source, so tests must tick or type before `save()` to exercise the
 * serializer. Nested fixtures use the layout the serializer writes (blank line,
 * two spaces), so an edit should change nothing else.
 */
function open(markdown: string) {
  const parsed = criticMarkdownToEditorState(markdown);
  const element = document.createElement("div");
  document.body.append(element);
  const opened = new Editor({
    element,
    extensions: createEditorExtensions(""),
    content: parsed.doc,
  });
  editor = opened;

  const positionAfter = (text: string) => {
    let position: number | null = null;
    opened.state.doc.descendants((node, start) => {
      const index = node.isText ? (node.text ?? "").indexOf(text) : -1;
      if (index >= 0) position = start + index + text.length;
    });
    if (position === null) throw new Error(`No text "${text}" in the editor`);
    return position;
  };

  return {
    element,
    comments: parsed.comments,
    /** Clicks the nth checkbox, counting from the top of the document. */
    tick: (index: number) => {
      const checkbox = element.querySelectorAll<HTMLInputElement>(
        'input[type="checkbox"]',
      )[index];
      if (!checkbox) throw new Error(`No checkbox at index ${index}`);
      checkbox.click();
    },
    typeAfter: (text: string, addition: string) => {
      opened.view.dispatch(
        opened.state.tr.insertText(addition, positionAfter(text)),
      );
    },
    save: () =>
      editorStateToCriticMarkdown(opened.getJSON(), parsed.comments, {
        source: parsed.source,
      }),
  };
}

function lines(...content: string[]) {
  return [...content, ""].join("\n");
}

afterEach(() => {
  editor?.destroy();
  editor = null;
  document.body.replaceChildren();
});

describe("checkbox items whose text starts with a number", () => {
  it("changes only the ticked box in a run of numbered items", () => {
    const { tick, save } = open(
      lines("- [ ] 1. First", "- [ ] 2. Second", "- [ ] 3) Third"),
    );

    tick(1);

    expect(save()).toBe(
      lines("- [ ] 1. First", "- [x] 2. Second", "- [ ] 3) Third"),
    );
  });

  it("keeps numbered items nested under a checkbox item", () => {
    const { tick, save } = open(
      lines("- [ ] Parent", "", "  - [ ] 1. First", "  - [ ] 2. Second"),
    );

    tick(2);

    expect(save()).toBe(
      lines("- [ ] Parent", "", "  - [ ] 1. First", "  - [x] 2. Second"),
    );
  });

  it("keeps numbered items nested under a numbered question", () => {
    const { tick, save } = open(
      lines("1. **Question**", "    - [ ] 1. First", "    - [ ] 2. Second"),
    );

    tick(1);

    // Saving re-indents any list nested under a numbered item, numbered text or
    // not, so compare the items without pinning their indentation.
    const savedItems = save()
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    expect(savedItems).toEqual([
      "1. **Question**",
      "- [ ] 1. First",
      "- [x] 2. Second",
    ]);
  });

  it("keeps the number when the item's text is edited", () => {
    const { typeAfter, save } = open(
      lines("- [ ] 1. First", "- [ ] 2. Second"),
    );

    typeAfter("First", " edited");

    expect(save()).toBe(lines("- [ ] 1. First edited", "- [ ] 2. Second"));
  });

  it("shows one checkbox per item with the number as text", () => {
    const { element } = open(lines("- [ ] 1. First", "- [ ] 3) Third"));

    const checkboxes = [
      ...element.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
    ];
    expect(
      checkboxes.map((checkbox) => checkbox.closest("li")?.textContent?.trim()),
    ).toEqual(["1. First", "3) Third"]);
  });

  it("leaves bold numbers and real nested ordered lists as they are", () => {
    const markdown = lines(
      "- [ ] 1. Parent",
      "",
      "  1. First",
      "  2. Second",
      "- [ ] **2.** Bold",
    );
    const { tick, save } = open(markdown);

    tick(1);

    expect(save()).toBe(markdown.replace("[ ] **2.**", "[x] **2.**"));
  });

  it("keeps one copy of each comment and suggestion on numbered items", () => {
    const markdown = lines(
      '- [ ] 1. First {==card==}{>>Why?<<}{id="c1" by="user" at="2026-04-28T12:00:00.000Z"}',
      '- [ ] 2. Second {++card++}{id="s1" by="AI" at="2026-04-28T12:00:00.000Z"}',
      '- [ ] Third {==card==}{>>And?<<}{id="c2" by="user" at="2026-04-28T12:00:00.000Z"}',
    );
    const { comments, tick, save } = open(markdown);
    expect([...comments.keys()]).toEqual(["c1", "c2"]);

    tick(0);

    expect(save()).toBe(markdown.replace("[ ] 1.", "[x] 1."));
  });
});

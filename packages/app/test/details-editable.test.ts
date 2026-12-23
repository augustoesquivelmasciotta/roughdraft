import { Editor } from "@tiptap/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type CriticComment,
  createCriticComment,
  criticMarkdownToEditorState,
  editorStateToCriticMarkdown,
} from "../src/critic-markup";
import { createEditorExtensions } from "../src/editor-extensions";

const markdown = [
  "Before.",
  "",
  "<details><summary>Ver las 2</summary>",
  "",
  "- item one",
  "- item two",
  "",
  "</details>",
  "",
  "After.",
  "",
].join("\n");

let editor: Editor | null = null;

afterEach(() => {
  editor?.destroy();
  editor = null;
});

function open(source: string) {
  const state = criticMarkdownToEditorState(source);
  editor = new Editor({
    extensions: createEditorExtensions(""),
    content: state.doc,
  });
  return { editor, ...state };
}

function findText(target: Editor, text: string) {
  let from: number | null = null;
  target.state.doc.descendants((node, pos) => {
    const index = node.text?.indexOf(text) ?? -1;
    if (from === null && index >= 0) from = pos + index;
  });
  if (from === null) throw new Error(`"${text}" is not editable document text`);
  return { from, to: from + text.length };
}

function save(
  target: Editor,
  doc: ReturnType<typeof open>["doc"],
  comments: Map<string, CriticComment>,
) {
  return editorStateToCriticMarkdown({ ...doc, ...target.getJSON() }, comments);
}

describe("text inside a details block", () => {
  it("can be edited, changing only that line", () => {
    const { editor, doc, comments } = open(markdown);

    const { to } = findText(editor, "item one");
    editor.view.dispatch(editor.state.tr.insertText(" edited", to));

    expect(save(editor, doc, comments)).toBe(
      markdown.replace("- item one", "- item one edited"),
    );
  });

  it("can be commented on, and the comment survives reopening", () => {
    const { editor, doc, comments } = open(markdown);
    const comment = createCriticComment({ id: "c1", content: "Why two?" });

    const { from, to } = findText(editor, "item two");
    editor.view.dispatch(
      editor.state.tr.addMark(
        from,
        to,
        editor.schema.marks.commentRef.create({ commentIds: ["c1"] }),
      ),
    );
    const saved = save(editor, doc, new Map(comments).set("c1", comment));

    const block = saved.slice(
      saved.indexOf("<details>"),
      saved.indexOf("</details>"),
    );
    expect(block).toContain("{==item two==}{>>");
    expect(criticMarkdownToEditorState(saved).comments.get("c1")?.content).toBe(
      "Why two?",
    );
  });

  it("keeps the rest of the block byte for byte, whatever its style", () => {
    const source = [
      "<details open class='log'>",
      "<summary>",
      "  Migration <b>log</b>",
      "</summary>",
      "",
      "",
      "### Steps",
      "",
      "* star one",
      "* star two",
      "",
      "- [ ] open task",
      "- [x] done task",
      "",
      "| a | b |",
      "| --- | --- |",
      "| `x \\| y` | z |",
      "",
      "<!-- a note -->",
      "",
      "Closing words with `</details>` as code.",
      "</details>",
      "",
    ].join("\n");
    const { editor, doc, comments } = open(source);
    expect(save(editor, doc, comments)).toBe(source);

    const { from } = findText(editor, "Closing");
    editor.view.dispatch(editor.state.tr.insertText("New ", from));

    expect(save(editor, doc, comments)).toBe(
      source.replace("Closing", "New Closing"),
    );
  });

  it("writes a summary edit inside the same summary tags", () => {
    const source = markdown.replace("Ver las 2", "Ver <b>las</b> 2");
    const { editor, doc, comments } = open(source);

    const { to } = findText(editor, " 2");
    editor.view.dispatch(editor.state.tr.insertText(" <b>items", to));

    const saved = save(editor, doc, comments);
    expect(saved).toBe(source.replace("</b> 2", "</b> 2 &lt;b>items"));
    expect(criticMarkdownToEditorState(saved).doc.content).toHaveLength(3);
  });

  it("writes tags typed as text so they cannot end the block", () => {
    const { editor, doc, comments } = open(markdown);

    const { to } = findText(editor, "item one");
    editor.view.dispatch(editor.state.tr.insertText(" </details>", to));

    const saved = save(editor, doc, comments);
    expect(saved).toContain("- item one &lt;/details>\n- item two");
    expect(() => findText(open(saved).editor, "</details>")).not.toThrow();
  });

  it("edits a nested details block without touching the outer one", () => {
    const source = [
      "<details><summary>Outer</summary>",
      "",
      "* outer item",
      "",
      "<details>",
      "<summary>Inner</summary>",
      "",
      "inner text",
      "",
      "</details>",
      "",
      "</details>",
      "",
    ].join("\n");
    const { editor, doc, comments } = open(source);

    const { to } = findText(editor, "inner text");
    editor.view.dispatch(editor.state.tr.insertText(" edited", to));

    expect(save(editor, doc, comments)).toBe(
      source.replace("inner text", "inner text edited"),
    );
  });

  it("keeps a comment and its endmatter reply inside the block on an edit beside them", () => {
    const source = [
      markdown.replace("item two", "{==item two==}{>>Why?<<}{#c1}"),
      "---",
      "comments:",
      "  c1:",
      "    by: AI",
      '    at: "2026-12-01T10:00:00.000Z"',
      "  c2:",
      "    body: Because.",
      "    by: user",
      '    at: "2026-12-01T11:00:00.000Z"',
      "    re: c1",
      "",
    ].join("\n");
    const { editor, doc, comments } = open(source);
    expect([...comments.keys()].sort()).toEqual(["c1", "c2"]);

    const { to } = findText(editor, "item one");
    editor.view.dispatch(editor.state.tr.insertText(" edited", to));

    expect(save(editor, doc, comments)).toBe(
      source.replace("item one", "item one edited"),
    );
  });
});

describe("details shapes rich text cannot write back", () => {
  it.each([
    [
      "no blank line after the summary",
      "<details><summary>S</summary>\ntext\n</details>\n",
    ],
    ["no summary", "<details>\n\ntext\n\n</details>\n"],
    [
      "other HTML in the summary",
      '<details><summary><a id="x">S</a></summary>\n\ntext\n\n</details>\n',
    ],
    [
      "an indented block",
      "- item\n\n  <details><summary>S</summary>\n\n  text\n\n  </details>\n",
    ],
    [
      "CRLF line endings",
      "<details><summary>S</summary>\r\n\r\ntext\r\n\r\n</details>\r\n",
    ],
  ])("stay read-only and unchanged: %s", (_shape, source) => {
    const { editor, doc, comments } = open(source);

    expect(() => findText(editor, "text")).toThrow();
    expect(save(editor, doc, comments).trimEnd()).toBe(source.trimEnd());
  });
});

describe("opening and closing a details block", () => {
  function block(target: Editor) {
    const element = target.view.dom.querySelector<HTMLElement>(
      '[data-testid="details-block"]',
    );
    const toggle = element?.querySelector<HTMLElement>(
      '[data-testid="details-toggle"]',
    );
    const summary = element?.querySelector<HTMLElement>(
      '[data-testid="details-summary"]',
    );
    if (!element || !toggle || !summary) throw new Error("No details block");
    return { element, toggle, summary };
  }

  it("toggles from the triangle and the summary without an edit", () => {
    const { editor, doc, comments } = open(markdown);
    const updates = vi.fn();
    editor.on("update", updates);
    const { element, toggle, summary } = block(editor);
    expect(element.dataset.open).toBe("false");

    toggle.click();
    expect(element.dataset.open).toBe("true");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    summary.click();
    expect(element.dataset.open).toBe("false");

    expect(updates).not.toHaveBeenCalled();
    expect(save(editor, doc, comments)).toBe(markdown);
  });

  it("starts open when the source says so, and closing keeps the attribute", () => {
    const source = markdown.replace("<details>", "<details open>");
    const { editor, doc, comments } = open(source);
    const { element, toggle } = block(editor);
    expect(element.dataset.open).toBe("true");

    toggle.click();
    const { to } = findText(editor, "Before.");
    editor.view.dispatch(editor.state.tr.insertText("!", to));

    expect(element.dataset.open).toBe("false");
    expect(save(editor, doc, comments)).toBe(
      source.replace("Before.", "Before.!"),
    );
  });

  it("opens when the caret lands in its body and stays open over a reload", () => {
    const { editor } = open(markdown);
    editor.commands.setTextSelection(findText(editor, "item one").to);
    expect(block(editor).element.dataset.open).toBe("true");

    editor.commands.setContent(
      criticMarkdownToEditorState(markdown.replace("After.", "Later.")).doc,
      { emitUpdate: false },
    );

    expect(block(editor).element.dataset.open).toBe("true");
  });

  it.each([
    ["Backspace", "After.", "from"],
    ["Backspace", "Ver las 2", "from"],
    ["Backspace", "item one", "from"],
    ["Delete", "Before.", "to"],
    ["Delete", "Ver las 2", "to"],
    ["Delete", "item two", "to"],
  ] as const)("%s beside %s never takes the block apart", (key, text, side) => {
    const { editor, doc, comments } = open(markdown);
    editor.commands.setTextSelection(findText(editor, text)[side]);

    editor.view.dom.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
    );

    const saved = save(editor, doc, comments);
    expect(saved).toContain("<details><summary>Ver las 2</summary>\n\n");
    expect(saved).toContain("\n\n</details>\n\nAfter.");
    expect(saved).toContain("item one");
    expect(saved).toContain("item two");
  });

  it.each([
    ["in the body", "item one", markdown],
    ["after the block", "last item", markdown.replace("After.", "- last item")],
  ])("Backspace in a list item %s takes it out of the list, not over the edge", (_where, text, source) => {
    const { editor } = open(source);
    editor.commands.setTextSelection(findText(editor, text).from);

    editor.view.dom.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Backspace",
        bubbles: true,
        cancelable: true,
      }),
    );

    const { $from } = editor.state.selection;
    expect($from.parent.textContent).toBe(text);
    expect($from.node(-1).type.name).not.toBe("listItem");
  });
});

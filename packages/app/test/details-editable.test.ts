import { readFileSync } from "node:fs";
import path from "node:path";
import { Editor } from "@tiptap/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type CriticComment,
  createCriticChange,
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

function press(target: Editor, key: string) {
  target.view.dom.dispatchEvent(
    new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
  );
}

function typeAfter(target: Editor, text: string, typed: string) {
  target.view.dispatch(
    target.state.tr.insertText(typed, findText(target, text).to),
  );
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

describe("comments whose words look like HTML", () => {
  const words = [
    "close with </details> here",
    "open a <details> one",
    "end the </summary>",
    "use <br> or <a href='x'>",
    "a ` tick and </details>",
  ];

  function commentOn(source: string, anchor: string, content: string) {
    const { editor, doc, comments } = open(source);
    const { from, to } = findText(editor, anchor);
    editor.view.dispatch(
      editor.state.tr.addMark(
        from,
        to,
        editor.schema.marks.commentRef.create({ commentIds: ["c1"] }),
      ),
    );
    const saved = save(
      editor,
      doc,
      new Map(comments).set("c1", createCriticComment({ id: "c1", content })),
    );
    editor.destroy();
    return saved;
  }

  it.each(
    words.flatMap((content) => [
      ["the body", "item two", content],
      ["the summary", "Ver las 2", content],
    ]),
  )("in %s (on %s) keep the block whole over later edits: %s", (_where, anchor, content) => {
    const saved = commentOn(markdown, anchor, content);
    expect(saved).toContain(`{==${anchor}==}{>>${content}<<}`);

    const reopened = open(saved);
    expect(reopened.comments.get("c1")?.content).toBe(content);
    expect(save(reopened.editor, reopened.doc, reopened.comments)).toBe(saved);

    typeAfter(reopened.editor, "item one", " edited");
    expect(save(reopened.editor, reopened.doc, reopened.comments)).toBe(
      saved.replace("item one", "item one edited"),
    );

    typeAfter(reopened.editor, "Ver las 2", "!");
    const twice = save(reopened.editor, reopened.doc, reopened.comments);
    expect(twice).toMatch(
      /^<details><summary>.*<\/summary>\n\n- item one edited$/m,
    );
    expect(twice).toContain("\n\n</details>\n\nAfter.\n");
    expect(twice).toContain(`{>>${content}<<}`);
  });

  it("in a suggestion written by hand do not end the block", () => {
    const source = markdown.replace(
      "item two",
      'item {++</details>++}{id="s1"} {~~<details>~>two~~}{id="s2"} {--`<details>`--}{id="s3"}',
    );
    const { editor, doc, comments } = open(source);
    typeAfter(editor, "Ver las 2", "!");

    expect(save(editor, doc, comments)).toBe(
      source.replace("Ver las 2", "Ver las 2!"),
    );
  });

  it("stop at the paragraph: an unclosed marker does not hide the real tags", () => {
    const source = markdown.replace("item two", "item {>>two");
    const { editor, doc, comments } = open(`${source}\nEnd <<} here.\n`);
    typeAfter(editor, "item one", " edited");

    expect(save(editor, doc, comments)).toBe(
      `${source.replace("item one", "item one edited")}\nEnd <<} here.\n`,
    );
  });
});

describe("the gaps around a details block", () => {
  const block = markdown.slice(
    markdown.indexOf("<details>"),
    markdown.indexOf("\n\nAfter."),
  );

  it.each([
    ["another block", `Before.\n\n${block}\n${block.replace("one", "1")}\n`],
    ["a paragraph", `Before.\n\n${block}\nAfter\n`],
    ["a list that goes on", `Before.\n\n1. a\n\n${block}\n2. b\n`],
    ["the paragraph above", `Before.\n${block}\n\n\nAfter\n`],
  ])("stay as written with no blank line: %s", (_shape, source) => {
    const { editor, doc, comments } = open(source);
    expect(save(editor, doc, comments)).toBe(source);

    typeAfter(editor, "Before.", " Edited.");
    const outside = source.replace("Before.", "Before. Edited.");
    expect(save(editor, doc, comments)).toBe(outside);

    typeAfter(editor, "item one", " edited");
    expect(save(editor, doc, comments)).toBe(
      outside.replace("item one", "item one edited"),
    );
  });
});

describe("a review document with several details blocks", () => {
  const source = readFileSync(
    path.join(
      process.cwd(),
      "test/fixtures/markdown/details-review-document.md",
    ),
    "utf8",
  );

  it("is written back byte for byte when nothing changed", () => {
    const { editor, doc, comments } = open(source);
    expect(save(editor, doc, comments)).toBe(source);
  });

  it.each([
    "Clean only the stale notices",
    "Notice two",
    "Second",
    "Last one",
    "Ver las 3",
    "Text right after the block.",
    "I do it",
  ])("changes only the line edited: %s", (text) => {
    const { editor, doc, comments } = open(source);
    typeAfter(editor, text, " edited");
    expect(save(editor, doc, comments)).toBe(
      source.replace(text, `${text} edited`),
    );
  });
});

describe("undo, suggesting and viewing inside a details block", () => {
  it("undoes and redoes an edit in the body and in the summary", () => {
    const { editor, doc, comments } = open(markdown);
    typeAfter(editor, "item one", " edited");
    const edited = save(editor, doc, comments);

    editor.commands.undo();
    expect(save(editor, doc, comments)).toBe(markdown);
    editor.commands.redo();
    expect(save(editor, doc, comments)).toBe(edited);
    editor.commands.undo();

    typeAfter(editor, "Ver las 2", "!");
    editor.commands.undo();
    expect(save(editor, doc, comments)).toBe(markdown);
  });

  it("writes suggestions inside the block, and they reopen as suggestions", () => {
    const { editor, doc, comments } = open(markdown);
    const mark = (kind: "addition" | "deletion", changeId: string) =>
      editor.schema.marks.criticChange.create({
        ...createCriticChange(kind),
        changeId,
      });
    const { tr } = editor.state;
    const deleted = findText(editor, "two");
    tr.addMark(deleted.from, deleted.to, mark("deletion", "s2"));
    tr.insert(
      findText(editor, "item one").to,
      editor.schema.text(" </details>", [mark("addition", "s1")]),
    );
    editor.view.dispatch(tr);

    const saved = save(editor, doc, comments);
    expect(saved).toMatch(/^- item one ?\{\+\+ ?&lt;\/details>\+\+\}/m);
    expect(saved).toMatch(/^- item \{--two--\}.*\n\n<\/details>\n\nAfter\.$/m);

    editor.destroy();
    const reopened = open(saved);
    expect(save(reopened.editor, reopened.doc, reopened.comments)).toBe(saved);
    const kinds = new Set<string>();
    reopened.editor.state.doc.descendants((node) => {
      for (const { type, attrs } of node.marks) {
        if (type.name === "criticChange") kinds.add(attrs.kind);
      }
    });
    expect([...kinds].sort()).toEqual(["addition", "deletion"]);
  });

  it("opens and closes in viewing mode, where keys edit nothing", () => {
    const { editor, doc, comments } = open(markdown);
    editor.setEditable(false);
    const details = editor.view.dom.querySelector<HTMLElement>(
      '[data-testid="details-block"]',
    );
    details
      ?.querySelector<HTMLElement>('[data-testid="details-summary"]')
      ?.click();
    expect(details?.dataset.open).toBe("true");

    editor.commands.setTextSelection(findText(editor, "item one").from);
    for (const key of ["Backspace", "Delete", "Enter"]) press(editor, key);
    expect(save(editor, doc, comments)).toBe(markdown);
  });
});

describe("several blocks put into a summary", () => {
  const paragraphs = "<p>one</p><p>two</p>";

  it.each([
    ["at the caret", "Ver las 2", 9, 9, "Ver las 2one two"],
    ["over a selection", "Ver las 2", 0, 3, "one two las 2"],
  ])("join it as one line %s, and undo takes them out", (_where, text, from, to, summary) => {
    const { editor, doc, comments } = open(markdown);
    const start = findText(editor, text).from;
    editor.commands.setTextSelection({ from: start + from, to: start + to });
    editor.commands.insertContent(paragraphs);

    expect(save(editor, doc, comments)).toBe(
      markdown.replace("Ver las 2", summary),
    );
    editor.commands.undo();
    expect(save(editor, doc, comments)).toBe(markdown);
    editor.commands.redo();
    expect(save(editor, doc, comments)).toBe(
      markdown.replace("Ver las 2", summary),
    );
  });

  it("keeps what the same edit did before them", () => {
    const { editor, doc, comments } = open(markdown);
    const { from, to } = findText(editor, "Ver las 2");
    editor
      .chain()
      .insertContentAt(1, "Well before. ")
      .setTextSelection(to + "Well before. ".length)
      .insertContent(paragraphs)
      .run();

    expect(from).toBeGreaterThan(1);
    expect(save(editor, doc, comments)).toBe(
      markdown
        .replace("Before.", "Well before. Before.")
        .replace("Ver las 2", "Ver las 2one two"),
    );
  });

  it("go in as blocks in the body", () => {
    const { editor, doc, comments } = open(markdown.replace(/^- /gm, ""));
    editor.commands.insertContentAt(
      findText(editor, "item two").to,
      paragraphs,
    );

    expect(save(editor, doc, comments)).toContain(
      "item two\n\none\n\ntwo\n\n</details>\n\nAfter.\n",
    );
  });

  it("change nothing when they hold no text", () => {
    const { editor, doc, comments } = open(markdown);
    editor.commands.setTextSelection(findText(editor, "Ver las 2").to);
    editor.commands.setHorizontalRule();
    expect(save(editor, doc, comments)).toBe(markdown);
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
  ])("stay read-only and unchanged: %s", (_shape, source) => {
    const { editor, doc, comments } = open(source);

    expect(() => findText(editor, "text")).toThrow();
    expect(save(editor, doc, comments)).toBe(source);
  });

  it("keep CRLF inside the block, though the document's last CRLF becomes LF", () => {
    // Rich text writes LF between blocks in any CRLF file, details or not.
    const block = "<details><summary>S</summary>\r\n\r\ntext\r\n\r\n</details>";
    const { editor, doc, comments } = open(`${block}\r\n`);

    expect(() => findText(editor, "text")).toThrow();
    expect(save(editor, doc, comments)).toBe(`${block}\n`);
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

    press(editor, key);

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

    press(editor, "Backspace");

    const { $from } = editor.state.selection;
    expect($from.parent.textContent).toBe(text);
    expect($from.node(-1).type.name).not.toBe("listItem");
  });
});

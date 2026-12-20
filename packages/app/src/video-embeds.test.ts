import { Editor } from "@tiptap/core";
import { afterEach, describe, expect, it } from "vitest";
import {
  type CriticComment,
  criticMarkdownToEditorState,
  editorStateToCriticMarkdown,
} from "./critic-markup";
import { createEditorExtensions } from "./editor-extensions";
import {
  isPlayableVideoTarget,
  VIDEO_EMBED_SOURCE_CLASS,
  VIDEO_PLAYER_CLASS,
  videoMimeTypeForPath,
} from "./video-embeds";

const resolveFileUrl = (path: string) =>
  `/api/files?projectPath=%2Fproj&path=${encodeURIComponent(path.replace(/^\.?\//, ""))}`;

const VIDEO = '[data-testid="video-player-media"]';
const PLAYER = '[data-testid="video-player"]';
const editors: Editor[] = [];

function openDocument(markdown: string) {
  const state = criticMarkdownToEditorState(markdown, { resolveFileUrl });
  const element = document.createElement("div");
  document.body.appendChild(element);
  const editor = new Editor({
    element,
    extensions: createEditorExtensions(""),
    content: state.doc,
  });
  editors.push(editor);
  return { editor, state, element };
}

function save(
  editor: Editor,
  comments: Map<string, CriticComment>,
  state: ReturnType<typeof criticMarkdownToEditorState>,
) {
  return editorStateToCriticMarkdown(editor.getJSON(), comments, {
    source: state.source,
    frontmatter: state.frontmatter,
    endmatter: state.endmatter,
  });
}

afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  document.body.innerHTML = "";
});

describe("video detection", () => {
  it.each([
    ["demo.mp4", "video/mp4"],
    ["folder/demo.MOV", "video/quicktime"],
    ["./a/b.WebM", "video/webm"],
    ["demo.mp4?token=1#t=5", "video/mp4"],
    ["https://host/path/clip.mp4?x=y", "video/mp4"],
  ])("recognises %s", (target, mime) => {
    expect(videoMimeTypeForPath(target)).toBe(mime);
    expect(isPlayableVideoTarget(target)).toBe(true);
  });

  it.each([
    "notes.md",
    "image.png",
    "archive.mp4.zip",
    "mp4",
    "folder.mp4/readme.txt",
    "",
  ])("ignores %s", (target) => {
    expect(isPlayableVideoTarget(target)).toBe(false);
  });

  it("never gives a player to a scheme other than http(s)", () => {
    for (const target of [
      "file:///tmp/a.mp4",
      "javascript:alert(1)//a.mp4",
      "data:video/mp4;base64,AAAA#a.mp4",
      "//evil.example/a.mp4",
    ]) {
      expect(isPlayableVideoTarget(target)).toBe(false);
    }
    expect(isPlayableVideoTarget("http://host/a.webm")).toBe(true);
  });
});

describe("inline video players", () => {
  it("plays the image form with a path resolved like an image", () => {
    const { element } = openDocument("![Demo](folder/demo.mp4)\n");
    const videos = element.querySelectorAll(VIDEO);

    expect(videos).toHaveLength(1);
    const video = videos[0] as HTMLVideoElement;
    expect(video.controls).toBe(true);
    expect(video.getAttribute("src")).toBe(
      "/api/files?projectPath=%2Fproj&path=folder%2Fdemo.mp4",
    );
    // The image node stays in the document but is hidden: no broken image.
    const hidden = element.querySelector('[data-testid="video-embed-source"]');
    expect(hidden?.getAttribute("data-markdown-src")).toBe("folder/demo.mp4");
  });

  it("plays the link form and keeps the link text reachable", () => {
    const { element } = openDocument("See [demo.mov](./clips/demo.mov) now.\n");
    const video = element.querySelector(VIDEO) as HTMLVideoElement;

    expect(video.getAttribute("src")).toBe(
      "/api/files?projectPath=%2Fproj&path=clips%2Fdemo.mov",
    );
    const link = element.querySelector(
      'a[data-markdown-src="./clips/demo.mov"]',
    );
    expect(link?.textContent).toBe("demo.mov");
    expect(link?.getAttribute("data-markdown-src")).toBe("./clips/demo.mov");
    // The player sits right after the paragraph whose text is its caption.
    const paragraph = link?.closest("p");
    expect(paragraph?.nextElementSibling?.className).toContain(
      VIDEO_PLAYER_CLASS,
    );
  });

  it("plays absolute http(s) URLs", () => {
    const { element } = openDocument(
      "![](https://example.com/a.webm)\n\n[b](https://example.com/b.mp4?x=1)\n",
    );
    const sources = [...element.querySelectorAll(VIDEO)].map((video) =>
      video.getAttribute("src"),
    );

    expect(sources).toEqual([
      "https://example.com/a.webm",
      "https://example.com/b.mp4?x=1",
    ]);
  });

  it("renders several videos independently, one player each", () => {
    const { element } = openDocument(
      [
        "![one](a.mp4)",
        "",
        "[two](b.mov) and [three](c.webm) and [two again](b.mov)",
        "",
        "- item [four](d.mp4)",
        "",
      ].join("\n"),
    );
    const videos = [...element.querySelectorAll(VIDEO)];

    expect(videos).toHaveLength(5);
    expect(new Set(videos).size).toBe(5);
    expect(videos.map((v) => v.getAttribute("aria-label"))).toEqual([
      "one",
      "two",
      "three",
      "two again",
      "four",
    ]);
  });

  it("gives a formatted link (split into several text nodes) one player", () => {
    const { element } = openDocument("[**bold** plain](demo.mp4)\n");

    expect(element.querySelectorAll(VIDEO)).toHaveLength(1);
  });

  it("leaves links to other files, and plain images, as they are today", () => {
    const { element } = openDocument(
      "[notes](notes/draft.md) [pic](pic.png) [site](https://example.com)\n\n![img](pic.png)\n",
    );

    expect(element.querySelectorAll(VIDEO)).toHaveLength(0);
    expect(element.querySelectorAll(PLAYER)).toHaveLength(0);
    expect(
      element.querySelectorAll(
        'a[data-markdown-src="notes/draft.md"], a[data-markdown-src="pic.png"], a[data-markdown-src="https://example.com"]',
      ),
    ).toHaveLength(3);
    const image = element.querySelector('img[data-markdown-src="pic.png"]');
    expect(image?.className).not.toContain(VIDEO_EMBED_SOURCE_CLASS);
  });

  it("does not recreate a player when the document changes elsewhere", () => {
    const { editor, element } = openDocument(
      "Intro\n\n[demo](demo.mp4)\n\nTail\n",
    );
    const before = element.querySelector(VIDEO);

    editor.commands.insertContentAt(1, "More ");
    expect(editor.getText()).toContain("More Intro");

    expect(element.querySelector(VIDEO)).toBe(before);
  });
});

describe("markdown round trip", () => {
  const documents = [
    "![Demo](folder/demo.mp4)\n",
    "[demo.mp4](folder/demo.mp4)\n",
    'Text [a](./a.MOV?x=1#t=2) and ![b](b.webm "Title")\n',
    "![](https://example.com/a.webm)\n\n[b](https://example.com/b.mp4)\n",
  ];

  it.each(
    documents,
  )("keeps %j byte for byte after open and save", (markdown) => {
    const { editor, state } = openDocument(markdown);

    expect(save(editor, state.comments, state)).toBe(markdown);
  });

  it("keeps the video text when another part of the document is edited", () => {
    const markdown =
      "Intro\n\n![Demo](folder/demo.mp4)\n\n[demo.mp4](folder/demo.mp4)\n";
    const { editor, state } = openDocument(markdown);

    editor.commands.insertContentAt(1, "Edited ");

    expect(save(editor, state.comments, state)).toBe(
      "Edited Intro\n\n![Demo](folder/demo.mp4)\n\n[demo.mp4](folder/demo.mp4)\n",
    );
  });
});

describe("comments on a video", () => {
  const withComment = (target: string) =>
    `{==[demo](${target})==}{>>Check the second scene<<}\n`;

  it("anchors a comment on the link text and writes it back like any link", () => {
    const { editor, state, element } = openDocument(
      withComment("folder/demo.mp4"),
    );

    expect(state.comments.size).toBe(1);
    expect(
      element
        .querySelector(".comment-anchor[data-comment-ids]")
        ?.querySelector('a[data-markdown-src="folder/demo.mp4"]')?.textContent,
    ).toBe("demo");
    expect(element.querySelectorAll(VIDEO)).toHaveLength(1);

    // The comment is saved exactly as it is for a link to a file that is no
    // video: the player changes nothing about it.
    const plain = openDocument(withComment("folder/demo.md"));
    const withoutTime = (text: string) => text.replace(/ at="[^"]*"/, "");
    expect(
      withoutTime(save(editor, state.comments, state)).replace(".mp4", ".md"),
    ).toBe(withoutTime(save(plain.editor, plain.state.comments, plain.state)));
  });

  it("keeps the comment when another part of the document is edited", () => {
    const { editor, state, element } = openDocument(
      `${withComment("folder/demo.mp4")}\nAfter\n`,
    );

    editor.commands.insertContentAt(editor.state.doc.content.size - 1, "!");
    const saved = save(editor, state.comments, state);

    expect(saved).toContain("{==[demo](./folder/demo.mp4)==}");
    expect(saved).toContain("Check the second scene");
    expect(
      element
        .querySelector(".comment-anchor[data-comment-ids]")
        ?.querySelector('a[data-markdown-src="folder/demo.mp4"]'),
    ).not.toBeNull();
  });
});

import { Editor } from "@tiptap/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type CriticComment,
  criticMarkdownToEditorState,
  editorStateToCriticMarkdown,
} from "./critic-markup";
import { createEditorExtensions } from "./editor-extensions";
import {
  attachVideoPlayers,
  createVideoPlayer,
  isPlayableVideoTarget,
  VIDEO_PLAYER_CLASS,
  videoMimeTypeForPath,
} from "./video-embeds";

const resolveFileUrl = (path: string) =>
  `/api/files?projectPath=%2Fproj&path=${encodeURIComponent(path.replace(/^\.?\//, ""))}`;

const VIDEO = '[data-testid="video-player-media"]';
const PLAYER = '[data-testid="video-player"]';
const CAPTION = '[data-testid="video-embed-caption"]';
const MESSAGE_LINK = '[data-testid="video-player-message-link"]';
const editors: Editor[] = [];

function openDocument(markdown: string) {
  const state = criticMarkdownToEditorState(markdown, { resolveFileUrl });
  const element = document.createElement("div");
  document.body.appendChild(element);
  const editor = new Editor({
    element,
    extensions: createEditorExtensions("", { resolveFileUrl }),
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
  vi.unstubAllGlobals();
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
      "/api/files?projectPath=%2Fproj&path=folder%2Fdemo.mp4#t=0.001",
    );
    // The embed is its caption, real text in the document, with no image.
    expect(element.querySelector("img")).toBeNull(); // selector-check-ignore
    const caption = element.querySelector(
      'a[data-markdown-embed="alt"][data-markdown-src="folder/demo.mp4"]',
    );
    expect(caption?.textContent).toBe("Demo");
  });

  it("plays the link form and keeps the link text reachable", () => {
    const { element } = openDocument("See [demo.mov](./clips/demo.mov) now.\n");
    const video = element.querySelector(VIDEO) as HTMLVideoElement;

    expect(video.getAttribute("src")).toBe(
      "/api/files?projectPath=%2Fproj&path=clips%2Fdemo.mov#t=0.001",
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
      "https://example.com/a.webm#t=0.001",
      "https://example.com/b.mp4?x=1#t=0.001",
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
    expect(
      element.querySelector('img[data-markdown-src="pic.png"]'),
    ).not.toBeNull();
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
    "![](a.mp4)\n\n![Alt with *stars* and_underscores](a_b.mov)\n",
    "- ![in a list](a.mp4)\n- [b](b.mp4)\n\n> ![in a quote](c.webm)\n",
    "| a | b |\n| --- | --- |\n| ![cell](a.mp4) | [x](b.mp4) |\n",
    "<details>\n<summary>Clips</summary>\n\n![In details](a.mp4)\n\n[b](b.mp4)\n\n</details>\n",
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

describe("video embed captions", () => {
  it("shows the alt as the caption, and the file name when there is none", () => {
    const { element } = openDocument(
      "![Demo run](a.mp4)\n\n![](dir/b%20c.webm)\n",
    );
    const captions = [...element.querySelectorAll(CAPTION)].map((link) => [
      link.getAttribute("data-markdown-embed"),
      link.textContent,
    ]);

    expect(captions).toEqual([
      ["alt", "Demo run"],
      ["empty-alt", "b c.webm"],
    ]);
  });

  it("puts the player above its caption, and a link's player below its text", () => {
    const { element } = openDocument("![Demo](a.mp4)\n\nSee [b](b.mp4).\n");
    const [embedPlayer, linkPlayer] = [...element.querySelectorAll(PLAYER)];
    const embedCaption = element.querySelector(CAPTION);

    expect(embedPlayer?.nextElementSibling).toBe(embedCaption?.closest("p"));
    expect(linkPlayer?.previousElementSibling?.textContent).toBe("See b.");
  });

  // An edited block goes through the serializer, which writes a relative path
  // with `./` and pads a table, the same as for any image or link.
  it.each([
    ["![Demo](folder/demo.mp4)\n", "![Demo](./folder/demo.mp4)\n"],
    ["![](folder/demo.mp4)\n", "![](./folder/demo.mp4)\n"],
    [
      '![Demo](folder/demo.mp4 "A title")\n',
      '![Demo](./folder/demo.mp4 "A title")\n',
    ],
    ["![](https://example.com/a.webm)\n", "![](https://example.com/a.webm)\n"],
    [
      "- ![in a list](a.mp4)\n- [also](b.mp4)\n",
      "- ![in a list](./a.mp4)\n- [also](./b.mp4)\n",
    ],
    ["> ![in a quote](a.mp4)\n", "> ![in a quote](./a.mp4)\n"],
    [
      "| a | b |\n| --- | --- |\n| ![in a cell](a.mp4) | [x](b.mp4) |\n",
      "| a   | b   |\n| --- | --- |\n| ![in a cell](./a.mp4) | [x](./b.mp4) |\n",
    ],
    ["![a](a.mp4) ![b](b.mp4)\n", "![a](./a.mp4) ![b](./b.mp4)\n"],
  ])("writes %j back as the same embeds when its block is edited", (markdown, expected) => {
    const { editor, state } = openDocument(`Intro\n\n${markdown}`);
    // No source snapshot: every block goes through the serializer.
    const out = editorStateToCriticMarkdown(editor.getJSON(), state.comments, {
      source: null,
      frontmatter: state.frontmatter,
      endmatter: state.endmatter,
    });

    expect(out).toBe(`Intro\n\n${expected}`);
  });

  it("writes an edited caption as the new alt", () => {
    const { editor, state, element } = openDocument("![Demo](a.mp4)\n");
    const caption = element.querySelector(CAPTION);
    expect(caption).not.toBeNull();
    editor.commands.insertContentAt(2, "X");

    expect(save(editor, state.comments, state)).toBe("![DXemo](./a.mp4)\n");
  });

  it("keeps a caption that was the file name as no alt until it is edited", () => {
    const { editor, state } = openDocument("![](a%20b.mp4)\n");
    expect(save(editor, state.comments, state)).toBe("![](a%20b.mp4)\n");
    editor.commands.insertContentAt(2, "X");

    expect(save(editor, state.comments, state)).toBe(
      "![aX b.mp4](./a%20b.mp4)\n",
    );
  });
});

describe("comments on a video embed", () => {
  it("anchors a comment on the whole caption and writes it back as the embed", () => {
    const markdown =
      "{==![Demo](folder/demo.mp4)==}{>>Check the second scene<<}\n";
    const { editor, state, element } = openDocument(markdown);

    expect(state.comments.size).toBe(1);
    const anchor = element.querySelector(".comment-anchor[data-comment-ids]");
    expect(anchor?.textContent).toBe("Demo");
    expect(element.querySelectorAll(VIDEO)).toHaveLength(1);
    expect(save(editor, state.comments, state)).toContain(
      "{==![Demo](./folder/demo.mp4)==}{>>Check the second scene<<}",
    );
  });

  it("anchors a comment on part of the caption", () => {
    const { editor, state, element } = openDocument(
      "![Second {==scene==}{>>Too dark<<} of the demo](a.mp4)\n",
    );

    expect(state.comments.size).toBe(1);
    expect(
      element.querySelector(".comment-anchor[data-comment-ids]")?.textContent,
    ).toBe("scene");
    expect(
      [...element.querySelectorAll(CAPTION)]
        .map((link) => link.textContent)
        .join(""),
    ).toBe("Second scene of the demo");
    const saved = save(editor, state.comments, state);
    // One embed, not one per piece of the caption.
    expect(saved).toMatch(
      /^!\[Second \{==scene==\}\{>>Too dark<<\}\{[^}]*\} of the demo\]\(\.\/a\.mp4\)\n$/,
    );
    const reopened = openDocument(saved);
    expect(reopened.state.comments.size).toBe(1);
    expect(reopened.element.querySelectorAll(VIDEO)).toHaveLength(1);
    expect(
      reopened.element.querySelector(".comment-anchor[data-comment-ids]")
        ?.textContent,
    ).toBe("scene");
  });

  it("anchors a comment on an empty-alt embed's file name caption", () => {
    const markdown = "{==![](a.mp4)==}{>>Which take?<<}\n";
    const { editor, state, element } = openDocument(markdown);

    expect(
      element.querySelector(".comment-anchor[data-comment-ids]")?.textContent,
    ).toBe("a.mp4");
    expect(save(editor, state.comments, state)).toContain(
      "{==![](./a.mp4)==}{>>Which take?<<}",
    );
  });
});

describe("a player's states", () => {
  const placement = {
    src: "/api/files?path=a.mp4",
    markdownSrc: "a.mp4",
    label: "a",
  };

  it("keeps a 16:9 box until the metadata is known, then shows the video", () => {
    const player = createVideoPlayer(placement);
    const video = player.querySelector(VIDEO) as HTMLVideoElement;
    expect(player.dataset.state).toBe("loading");

    Object.defineProperty(video, "videoWidth", { value: 640 });
    Object.defineProperty(video, "videoHeight", { value: 360 });
    video.dispatchEvent(new Event("loadedmetadata"));

    expect(player.dataset.state).toBe("ready");
    expect(player.querySelector(VIDEO)).toBe(video);
  });

  it("asks for metadata and the first frame, and swaps the native fullscreen control for ours", () => {
    const video = createVideoPlayer(placement).querySelector(
      "video",
    ) as HTMLVideoElement;

    expect(video.preload).toBe("metadata");
    expect(video.src).toContain("#t=0.001");
    expect(video.controls).toBe(true);
    expect(video.getAttribute("controlslist")).toContain("nofullscreen");
    expect(video.hasAttribute("disablepictureinpicture")).toBe(false);
  });

  it("says the file is not found, with a link to it", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("", { status: 404 })),
    );
    const player = createVideoPlayer(placement);
    document.body.append(player);
    player.querySelector(VIDEO)?.dispatchEvent(new Event("error"));

    await vi.waitFor(() =>
      expect(
        player.querySelector('[data-testid="video-player-message"]'),
      ).not.toBeNull(),
    );
    const message = player.querySelector(
      '[data-testid="video-player-message"]',
    );
    expect(message?.textContent).toBe("Video not found: a.mp4");
    expect(message?.querySelector(MESSAGE_LINK)?.getAttribute("href")).toBe(
      placement.src,
    );
    expect(player.querySelector(VIDEO)).toBeNull();
  });

  it("says the browser cannot play a file it could read", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("", { status: 206 })),
    );
    const player = createVideoPlayer(placement);
    player.querySelector(VIDEO)?.dispatchEvent(new Event("error"));

    await vi.waitFor(() =>
      expect(
        player.querySelector('[data-testid="video-player-message"]'),
      ).not.toBeNull(),
    );
    const message = player.querySelector(
      '[data-testid="video-player-message"]',
    );
    expect(message?.getAttribute("data-kind")).toBe("unsupported");
    expect(message?.textContent).toContain(
      "This browser can't play this video",
    );
    expect(message?.querySelector(MESSAGE_LINK)?.getAttribute("href")).toBe(
      placement.src,
    );
  });

  it("does not leave a black box for a file with no picture it can decode", () => {
    const player = createVideoPlayer(placement);
    const video = player.querySelector(VIDEO) as HTMLVideoElement;
    Object.defineProperty(video, "videoWidth", { value: 0 });
    video.dispatchEvent(new Event("loadedmetadata"));

    expect(
      player
        .querySelector('[data-testid="video-player-message"]')
        ?.getAttribute("data-kind"),
    ).toBe("unsupported");
    expect(player.querySelector(VIDEO)).toBeNull();
  });
});

describe("videos inside a details block", () => {
  const details = [
    "<details>",
    "<summary>Recording</summary>",
    "",
    "![Embedded](clips/demo.mp4)",
    "",
    "Watch [the link](clips/other.webm) too.",
    "",
    "- item [in list](clips/list.mov)",
    "",
    "</details>",
    "",
  ].join("\n");

  it("plays embeds and links there, resolved like everywhere else", () => {
    const { element } = openDocument(details);
    const block = element.querySelector('[data-testid="raw-markdown-block"]');
    const sources = [...(block?.querySelectorAll(VIDEO) ?? [])].map((video) =>
      video.getAttribute("src"),
    );

    expect(block?.querySelector("details")).not.toBeNull(); // selector-check-ignore
    expect(sources).toEqual([
      "/api/files?projectPath=%2Fproj&path=clips%2Fdemo.mp4#t=0.001",
      "/api/files?projectPath=%2Fproj&path=clips%2Fother.webm#t=0.001",
      "/api/files?projectPath=%2Fproj&path=clips%2Flist.mov#t=0.001",
    ]);
    // The list's player is inside its item, not a stray child of the list.
    const players = [...(block?.querySelectorAll(PLAYER) ?? [])];
    expect(players.at(-1)?.closest("li")).not.toBeNull();
  });

  it("leaves the details markdown unchanged on save", () => {
    const { editor, state } = openDocument(details);

    expect(save(editor, state.comments, state)).toBe(details);
  });

  it("attachVideoPlayers puts an embed's player before its caption", () => {
    const root = document.createElement("div");
    root.innerHTML =
      '<p><a href="/f?a" data-markdown-src="a.mp4" data-markdown-embed="alt">cap</a></p>';
    attachVideoPlayers(root);

    expect(root.firstElementChild?.className).toContain(VIDEO_PLAYER_CLASS);
    expect(root.lastElementChild?.tagName).toBe("P");
  });
});

describe("players survive editing around them", () => {
  it("keeps the same element for an embed while its caption and the text around change", () => {
    const { editor, element } = openDocument(
      "Intro\n\n![Demo](a.mp4)\n\nTail\n",
    );
    const before = element.querySelector(VIDEO);

    editor.commands.insertContentAt(1, "More ");
    editor.commands.insertContentAt(editor.state.doc.content.size - 1, " end");

    expect(element.querySelector(VIDEO)).toBe(before);
  });
});

describe("expanded (full screen) players", () => {
  const placement = { src: "/a.mp4", markdownSrc: "a.mp4", label: "a.mp4" };
  const TOGGLE = '[data-testid="video-fullscreen-toggle"]';
  const OVERLAY = '[data-testid="video-fullscreen-overlay"]';

  function readyPlayer() {
    const player = createVideoPlayer(placement);
    document.body.append(player);
    const video = player.querySelector(VIDEO) as HTMLVideoElement;
    Object.defineProperty(video, "videoWidth", { value: 640 });
    Object.defineProperty(video, "videoHeight", { value: 360 });
    video.dispatchEvent(new Event("loadedmetadata"));
    return {
      player,
      video,
      toggle: player.querySelector(TOGGLE) as HTMLButtonElement,
    };
  }

  const overlay = () => document.querySelector(OVERLAY);

  it("hides the native fullscreen control and offers its own button once ready", () => {
    const player = createVideoPlayer(placement);
    document.body.append(player);
    const video = player.querySelector(VIDEO) as HTMLVideoElement;
    expect(video.getAttribute("controlslist")).toContain("nofullscreen");
    expect(video.controls).toBe(true);
    expect(player.querySelector(TOGGLE)).toBeNull();

    Object.defineProperty(video, "videoWidth", { value: 640 });
    Object.defineProperty(video, "videoHeight", { value: 360 });
    video.dispatchEvent(new Event("loadedmetadata"));

    const toggle = player.querySelector(TOGGLE) as HTMLButtonElement;
    expect(toggle.tagName).toBe("BUTTON");
    expect(toggle.type).toBe("button");
    expect(toggle.getAttribute("aria-label")).toBe("Full screen");
  });

  it("gives no button to a video that cannot play", () => {
    const player = createVideoPlayer(placement);
    document.body.append(player);
    const video = player.querySelector(VIDEO) as HTMLVideoElement;
    video.dispatchEvent(new Event("loadedmetadata"));
    expect(player.querySelector(TOGGLE)).toBeNull();
    expect(player.dataset.state).toBe("error");
  });

  it("builds the overlay on click and removes it on the second click", () => {
    const { player, video, toggle } = readyPlayer();

    toggle.click();
    const open = overlay() as HTMLElement;
    expect(open).not.toBeNull();
    expect(open.parentElement).toBe(document.body);
    expect(open.contains(video)).toBe(true);
    expect(open.contains(toggle)).toBe(true);
    expect(player.contains(video)).toBe(false);
    expect(player.dataset.expanded).toBe("true");
    expect(toggle.getAttribute("aria-label")).toBe("Exit full screen");
    expect(document.querySelectorAll(TOGGLE)).toHaveLength(1);

    toggle.click();
    expect(overlay()).toBeNull();
    expect(player.firstElementChild).toBe(video);
    expect(player.contains(toggle)).toBe(true);
    expect(player.dataset.expanded).toBeUndefined();
    expect(toggle.getAttribute("aria-label")).toBe("Full screen");
    expect(document.activeElement).toBe(toggle);
  });

  it("shows the overlay when requestFullscreen never settles", () => {
    const request = vi.fn(() => new Promise<void>(() => {}));
    Object.defineProperty(HTMLElement.prototype, "requestFullscreen", {
      value: request,
      configurable: true,
    });
    try {
      const { toggle } = readyPlayer();
      toggle.click();
      expect(request).toHaveBeenCalledWith({ navigationUI: "hide" });
      expect(overlay()).not.toBeNull();
    } finally {
      delete (HTMLElement.prototype as { requestFullscreen?: unknown })
        .requestFullscreen;
    }
  });

  it("shows the overlay when requestFullscreen rejects or throws", async () => {
    for (const request of [
      () => Promise.reject(new Error("not granted")),
      () => {
        throw new Error("refused");
      },
    ]) {
      Object.defineProperty(HTMLElement.prototype, "requestFullscreen", {
        value: request,
        configurable: true,
      });
      const { toggle } = readyPlayer();
      toggle.click();
      await Promise.resolve();
      expect(overlay()).not.toBeNull();
      toggle.click();
      expect(overlay()).toBeNull();
    }
    delete (HTMLElement.prototype as { requestFullscreen?: unknown })
      .requestFullscreen;
  });

  it("closes on Esc, and the other keys do not reach the page", () => {
    const { player, video, toggle } = readyPlayer();
    const pageKeys = vi.fn();
    document.body.addEventListener("keydown", pageKeys);
    toggle.click();

    video.dispatchEvent(
      new KeyboardEvent("keydown", { key: " ", bubbles: true }),
    );
    expect(overlay()).not.toBeNull();

    video.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    expect(overlay()).toBeNull();
    expect(player.contains(video)).toBe(true);
    expect(pageKeys).not.toHaveBeenCalledWith(
      expect.objectContaining({ key: "Escape" }),
    );
    document.body.removeEventListener("keydown", pageKeys);
  });

  it("toggles with f from the player, and with a double click on the picture", () => {
    const { video } = readyPlayer();

    video.dispatchEvent(
      new KeyboardEvent("keydown", { key: "f", bubbles: true }),
    );
    expect(overlay()).not.toBeNull();
    video.dispatchEvent(
      new KeyboardEvent("keydown", { key: "f", bubbles: true }),
    );
    expect(overlay()).toBeNull();

    video.getBoundingClientRect = () => new DOMRect(0, 0, 640, 360);
    const doubleClick = (clientY: number) =>
      video.dispatchEvent(
        new MouseEvent("dblclick", { bubbles: true, clientY }),
      );
    // On the native control bar a double click is the control's own.
    doubleClick(340);
    expect(overlay()).toBeNull();
    doubleClick(100);
    expect(overlay()).not.toBeNull();
    doubleClick(100);
    expect(overlay()).toBeNull();
  });

  it("keeps the same video element, its time and its play state across enter and exit", () => {
    const { video, toggle } = readyPlayer();
    video.currentTime = 1.5;
    Object.defineProperty(video, "paused", { value: true });

    toggle.click();
    expect(overlay()?.querySelector(VIDEO)).toBe(video);
    expect(video.currentTime).toBe(1.5);
    expect(video.paused).toBe(true);

    toggle.click();
    expect(video.currentTime).toBe(1.5);
    expect(video.paused).toBe(true);
  });

  it("resumes a video the browser paused while it was moved", () => {
    const { video, toggle } = readyPlayer();
    const play = vi.fn(() => Promise.resolve());
    video.play = play;
    let paused = false;
    Object.defineProperty(video, "paused", { get: () => paused });
    // The browser pauses it as it is moved.
    const original = HTMLElement.prototype.append;
    HTMLElement.prototype.append = function (...nodes: (Node | string)[]) {
      paused = true;
      return original.apply(this, nodes);
    };
    try {
      toggle.click();
    } finally {
      HTMLElement.prototype.append = original;
    }
    expect(play).toHaveBeenCalled();
  });

  it("leaves real fullscreen by closing the overlay, and exits it on close", () => {
    const { toggle } = readyPlayer();
    toggle.click();
    const open = overlay();

    let current: Element | null = open;
    Object.defineProperty(document, "fullscreenElement", {
      get: () => current,
      configurable: true,
    });
    const exit = vi.fn(() => Promise.resolve());
    document.exitFullscreen = exit;
    try {
      document.dispatchEvent(new Event("fullscreenchange"));
      expect(overlay()).not.toBeNull();

      current = null;
      document.dispatchEvent(new Event("fullscreenchange"));
      expect(overlay()).toBeNull();
      expect(exit).not.toHaveBeenCalled();

      current = null;
      toggle.click();
      current = overlay();
      toggle.click();
      expect(exit).toHaveBeenCalledTimes(1);
    } finally {
      delete (document as { fullscreenElement?: unknown }).fullscreenElement;
    }
  });

  it("works in the player of a <details> preview", () => {
    const root = document.createElement("div");
    root.innerHTML =
      '<p><a href="/x.mp4" data-markdown-src="x.mp4">x clip</a></p>';
    document.body.append(root);
    attachVideoPlayers(root);
    const video = root.querySelector(VIDEO) as HTMLVideoElement;
    Object.defineProperty(video, "videoWidth", { value: 640 });
    Object.defineProperty(video, "videoHeight", { value: 360 });
    video.dispatchEvent(new Event("loadedmetadata"));

    (root.querySelector(TOGGLE) as HTMLButtonElement).click();
    expect(overlay()).not.toBeNull();
    overlay()?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "f", bubbles: true }),
    );
    expect(overlay()).toBeNull();
    expect(root.querySelector(VIDEO)).toBe(video);
  });

  it("is not a document change: the editor and its markdown are untouched", () => {
    const source = "# T\n\n![Demo](clips/demo.mp4)\n";
    const { editor, state, element } = openDocument(source);
    const video = element.querySelector(VIDEO) as HTMLVideoElement;
    Object.defineProperty(video, "videoWidth", { value: 640 });
    Object.defineProperty(video, "videoHeight", { value: 360 });
    video.dispatchEvent(new Event("loadedmetadata"));
    const before = JSON.stringify(editor.getJSON());
    const updates = vi.fn();
    editor.on("update", updates);

    const toggle = element.querySelector(TOGGLE) as HTMLButtonElement;
    toggle.click();
    expect(overlay()).not.toBeNull();
    toggle.click();

    expect(updates).not.toHaveBeenCalled();
    expect(JSON.stringify(editor.getJSON())).toBe(before);
    expect(save(editor, new Map(), state)).toBe(source);
    expect(element.querySelectorAll(PLAYER)).toHaveLength(1);
  });
});

import { Extension } from "@tiptap/core";
import type {
  Mark as ProseMirrorMark,
  Node as ProseMirrorNode,
} from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { isPlayableVideoTarget } from "./video-targets";

/**
 * Videos in a review document play inline.
 *
 * The document holds only text and marks, as for any link: a video link is a
 * link (`[demo.mp4](demo.mp4)`), and a video embed (`![alt](demo.mp4)`) is
 * its caption, a link carrying `data-markdown-embed` whose text is the alt
 * (or the file name). The markdown layer writes both back exactly as they
 * were, and comments anchor on that text like on any other. The player is a
 * widget decoration beside the block, so editing the text never rebuilds it.
 * Videos inside a `<details>` block are in a read-only preview that is not
 * part of the document, and get their players from `attachVideoPlayers`.
 */

/** Class on a player: the widget (or detail-block element) holding a video. */
export const VIDEO_PLAYER_CLASS = "rd-video-player";

export {
  isPlayableVideoTarget,
  videoMimeTypeForPath,
} from "./video-targets";

export interface VideoPlacement {
  /** Where the widget goes (document position). */
  pos: number;
  /** The URL the player loads (the target resolved the way images are). */
  src: string;
  /** The target as written in the markdown. */
  markdownSrc: string;
  /** Text to name the player for assistive technology. */
  label: string;
  /** An embed (`![alt](x.mp4)`) puts its player above its caption. */
  embed: boolean;
}

/**
 * Finds every video in a document: links whose target ends in a video
 * extension, and video embeds, which the markdown layer turns into a link
 * too (`data-markdown-embed`, the caption). A link's player goes right after
 * the block that holds it, so the link text stays readable above it; an
 * embed's player goes right before its block, so the caption sits under it.
 */
export function findVideoPlacements(doc: ProseMirrorNode): VideoPlacement[] {
  const placements: VideoPlacement[] = [];

  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;

    // Adjacent text nodes under one link mark (formatting splits a link into
    // several) are one link, so they get one player.
    let previousLink: ProseMirrorMark | undefined;
    node.forEach((child) => {
      const link = child.marks.find((mark) => mark.type.name === "link");
      const continuesLink = Boolean(
        link && previousLink && link.eq(previousLink),
      );
      previousLink = link;
      if (!link || continuesLink) return;
      const href = typeof link.attrs.href === "string" ? link.attrs.href : "";
      const written =
        typeof link.attrs.dataMarkdownSrc === "string"
          ? link.attrs.dataMarkdownSrc
          : href;
      if (!href || !isPlayableVideoTarget(written)) return;
      const embed = Boolean(link.attrs.dataMarkdownEmbed);
      placements.push({
        pos: embed ? pos : pos + node.nodeSize,
        src: href,
        markdownSrc: written,
        label: child.text || written,
        embed,
      });
    });
    return false;
  });

  return placements;
}

/** The first frame is shown without playing: a media fragment seeks to it. */
function withFirstFrame(src: string): string {
  return src.includes("#") ? src : `${src}#t=0.001`;
}

function showMessage(
  wrapper: HTMLElement,
  video: HTMLVideoElement,
  placement: Pick<VideoPlacement, "src" | "markdownSrc">,
  kind: "missing" | "unsupported",
) {
  if (wrapper.dataset.state === "error") return;
  wrapper.dataset.state = "error";
  video.pause();

  const message = document.createElement("div");
  message.className = "rd-video-message";
  message.dataset.testid = "video-player-message";
  message.dataset.kind = kind;
  message.setAttribute("role", "status");

  const link = document.createElement("a");
  link.href = placement.src;
  link.target = "_blank";
  link.rel = "noreferrer noopener";
  link.textContent = placement.markdownSrc;
  link.dataset.testid = "video-player-message-link";

  if (kind === "missing") {
    message.append("Video not found: ", link);
  } else {
    message.append("This browser can't play this video. Open the file: ", link);
  }
  video.replaceWith(message);
}

/**
 * Tells a missing file from one the browser cannot decode. The media element
 * reports both as the same error, so the file is asked for directly.
 */
async function isMissing(src: string): Promise<boolean> {
  try {
    const response = await fetch(src, { headers: { Range: "bytes=0-0" } });
    return response.status === 404 || response.status === 410;
  } catch {
    return false;
  }
}

/** Class on the full-window overlay an expanded player moves into. */
export const VIDEO_OVERLAY_CLASS = "rd-video-overlay";

const EXPAND_ICON =
  '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/></svg>';
const COLLAPSE_ICON =
  '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7"/></svg>';

/** Height of the native control bar: a double click there is not ours. */
const CONTROL_BAR_HEIGHT = 48;

interface FullscreenController {
  /** Adds the toggle to the player. Called once the video is ready. */
  mount(): void;
  /** Leaves expanded mode and removes the toggle (the player failed). */
  dispose(): void;
}

/**
 * Expanded mode for one player. The Fullscreen API is not enough: in some
 * hosts (an embedded Chromium tab) `requestFullscreen()` never settles, so the
 * native button does nothing. Expanding always shows a full-window overlay
 * first, by moving the `<video>` (and the toggle) into it synchronously, which
 * keeps playback; the real Fullscreen API is only asked for on top of that,
 * never awaited. The player's own DOM is outside the document model
 * (a widget decoration, or the preview of a `<details>` block), so none of this
 * is a document change.
 */
function createFullscreenController(
  wrapper: HTMLElement,
  video: HTMLVideoElement,
): FullscreenController {
  let button: HTMLButtonElement | null = null;
  let overlay: HTMLElement | null = null;
  let realFullscreen = false;

  // The native fullscreen control is the dead button; ours replaces it.
  video.setAttribute("controlslist", "nofullscreen");

  const setLabel = (expanded: boolean) => {
    if (!button) return;
    const label = expanded ? "Exit full screen" : "Full screen";
    button.setAttribute("aria-label", label);
    button.title = label;
    button.setAttribute("aria-pressed", String(expanded));
    button.innerHTML = expanded ? COLLAPSE_ICON : EXPAND_ICON;
  };

  const keepPlaying = (wasPlaying: boolean) => {
    // Moving a media element can pause it in some browsers.
    if (wasPlaying && video.paused) video.play().catch(() => {});
  };

  const trapFocus = (event: FocusEvent) => {
    if (
      overlay &&
      event.target instanceof Node &&
      !overlay.contains(event.target)
    ) {
      video.focus({ preventScroll: true });
    }
  };

  const onDocumentKeydown = (event: KeyboardEvent) => {
    if (!overlay) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      collapse();
    }
  };

  const onFullscreenChange = () => {
    if (!overlay) return;
    if (document.fullscreenElement === overlay) {
      realFullscreen = true;
    } else if (realFullscreen) {
      // Left real fullscreen (the browser consumes Esc there).
      collapse();
    }
  };

  const onKeydown = (event: KeyboardEvent) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === "f" || event.key === "F") {
      event.preventDefault();
      event.stopPropagation();
      toggle();
    } else if (event.key === "Tab" && overlay && button) {
      // Keep Tab inside the overlay: the video and the toggle.
      const active = document.activeElement;
      const goToButton = !event.shiftKey ? active === video : active !== button;
      event.preventDefault();
      (goToButton ? button : video).focus();
    }
  };

  const onDoubleClick = (event: MouseEvent) => {
    const rect = video.getBoundingClientRect();
    if (video.controls && event.clientY > rect.bottom - CONTROL_BAR_HEIGHT) {
      return;
    }
    event.preventDefault();
    toggle();
  };

  function expand() {
    if (overlay || !button) return;
    const wasPlaying = !video.paused;
    const rect = wrapper.getBoundingClientRect();

    // The wrapper keeps its size so the page does not jump while it is empty.
    wrapper.style.width = `${rect.width}px`;
    wrapper.style.height = `${rect.height}px`;
    wrapper.dataset.expanded = "true";

    overlay = document.createElement("div");
    overlay.className = VIDEO_OVERLAY_CLASS;
    overlay.dataset.testid = "video-fullscreen-overlay";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute(
      "aria-label",
      video.getAttribute("aria-label") ?? "Video",
    );
    overlay.append(video, button);
    document.body.append(overlay);
    overlay.addEventListener("keydown", onKeydown);
    document.addEventListener("keydown", onDocumentKeydown, true);
    document.addEventListener("fullscreenchange", onFullscreenChange);
    document.addEventListener("focusin", trapFocus);
    setLabel(true);
    keepPlaying(wasPlaying);
    video.focus({ preventScroll: true });

    // Real fullscreen is a bonus: it may resolve, reject or never settle.
    realFullscreen = false;
    try {
      const request = overlay.requestFullscreen?.({ navigationUI: "hide" });
      if (request) void request.catch(() => {});
    } catch {
      // Refused synchronously: the overlay is already showing.
    }
  }

  function collapse() {
    if (!overlay) return;
    const wasPlaying = !video.paused;
    const closing = overlay;
    overlay = null;
    realFullscreen = false;
    document.removeEventListener("keydown", onDocumentKeydown, true);
    document.removeEventListener("fullscreenchange", onFullscreenChange);
    document.removeEventListener("focusin", trapFocus);
    if (document.fullscreenElement) {
      try {
        void document.exitFullscreen()?.catch(() => {});
      } catch {
        // Nothing to leave.
      }
    }
    if (wrapper.isConnected && video.isConnected) {
      wrapper.prepend(video);
      if (button) wrapper.append(button);
    }
    closing.remove();
    wrapper.style.removeProperty("width");
    wrapper.style.removeProperty("height");
    delete wrapper.dataset.expanded;
    setLabel(false);
    keepPlaying(wasPlaying);
    button?.focus({ preventScroll: true });
  }

  function toggle() {
    if (overlay) collapse();
    else expand();
  }

  video.addEventListener("dblclick", onDoubleClick);
  wrapper.addEventListener("keydown", onKeydown);

  return {
    mount() {
      if (button) return;
      button = document.createElement("button");
      button.type = "button";
      button.className = "rd-video-expand";
      button.dataset.testid = "video-fullscreen-toggle";
      setLabel(false);
      button.addEventListener("click", toggle);
      wrapper.append(button);
    },
    dispose() {
      if (overlay) collapse();
      button?.remove();
      button = null;
      video.removeEventListener("dblclick", onDoubleClick);
      wrapper.removeEventListener("keydown", onKeydown);
    },
  };
}

/**
 * A native `<video controls>` player. It keeps a 16:9 box until the
 * metadata is known (no jump), shows the first frame, and turns a missing
 * file or an undecodable one (HEVC in a browser without it, a track the
 * browser skips) into a message with the link to the file. A ready player has
 * an expand button (and `f`, and a double click) that always works, see
 * `createFullscreenController`.
 */
export function createVideoPlayer(
  placement: Pick<VideoPlacement, "src" | "markdownSrc" | "label">,
): HTMLElement {
  const wrapper = document.createElement("div");
  wrapper.className = VIDEO_PLAYER_CLASS;
  wrapper.dataset.testid = "video-player";
  wrapper.dataset.state = "loading";
  wrapper.contentEditable = "false";
  wrapper.dataset.videoSrc = placement.markdownSrc;

  const video = document.createElement("video");
  video.dataset.testid = "video-player-media";
  video.controls = true;
  video.preload = "metadata";
  video.playsInline = true;
  video.setAttribute("aria-label", placement.label);
  const fullscreen = createFullscreenController(wrapper, video);

  video.addEventListener("loadedmetadata", () => {
    // A file that opens but has no picture the browser can decode would show
    // a black box.
    if (video.videoWidth === 0 || video.videoHeight === 0) {
      fullscreen.dispose();
      showMessage(wrapper, video, placement, "unsupported");
      return;
    }
    wrapper.dataset.state = "ready";
    fullscreen.mount();
  });
  video.addEventListener("error", () => {
    void isMissing(placement.src).then((missing) => {
      fullscreen.dispose();
      showMessage(
        wrapper,
        video,
        placement,
        missing ? "missing" : "unsupported",
      );
    });
  });

  video.src = withFirstFrame(placement.src);
  wrapper.append(video);
  return wrapper;
}

function buildDecorations(doc: ProseMirrorNode): DecorationSet {
  const decorations: Decoration[] = [];
  const occurrences = new Map<string, number>();

  for (const placement of findVideoPlacements(doc)) {
    // The key lets ProseMirror keep the same player element when the document
    // changes elsewhere, so a video keeps playing while someone types.
    const occurrenceKey = `${placement.embed}:${placement.src}`;
    const count = occurrences.get(occurrenceKey) ?? 0;
    occurrences.set(occurrenceKey, count + 1);
    decorations.push(
      Decoration.widget(placement.pos, () => createVideoPlayer(placement), {
        key: `video:${placement.embed ? "embed" : "link"}:${placement.src}:${count}`,
        side: -1,
        ignoreSelection: true,
        stopEvent: () => true,
      }),
    );
  }

  return DecorationSet.create(doc, decorations);
}

const videoEmbedsPluginKey = new PluginKey<DecorationSet>("videoEmbeds");

export const VideoEmbeds = Extension.create({
  name: "videoEmbeds",

  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key: videoEmbedsPluginKey,
        state: {
          init: (_config, state) => buildDecorations(state.doc),
          apply: (tr, previous) =>
            tr.docChanged ? buildDecorations(tr.doc) : previous,
        },
        props: {
          decorations: (state) => videoEmbedsPluginKey.getState(state),
        },
      }),
    ];
  },
});

const BLOCK_SELECTOR = "p, li, td, th, h1, h2, h3, h4, h5, h6, blockquote, div";

/**
 * Puts players into rendered HTML that is not part of the editor document
 * (the preview of a `<details>` block): after the block holding each video
 * link, or before it for an embed, the same as in the document.
 */
export function attachVideoPlayers(root: HTMLElement): void {
  for (const link of root.querySelectorAll<HTMLAnchorElement>(
    "a[data-markdown-src]",
  )) {
    const written = link.getAttribute("data-markdown-src") ?? "";
    const src = link.getAttribute("href") ?? "";
    if (!src || !isPlayableVideoTarget(written)) continue;
    const embed = link.hasAttribute("data-markdown-embed");
    const block = link.closest(BLOCK_SELECTOR);
    const player = createVideoPlayer({
      src,
      markdownSrc: written,
      label: link.textContent || written,
    });
    if (!block || !root.contains(block) || block === root) {
      link.after(player);
    } else if (/^(LI|TD|TH)$/.test(block.tagName)) {
      // Inside the item or cell, not as a stray child of the list or row.
      if (embed) block.prepend(player);
      else block.append(player);
    } else if (embed) {
      block.before(player);
    } else {
      block.after(player);
    }
  }
}

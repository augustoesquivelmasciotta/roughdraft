import { Extension } from "@tiptap/core";
import type {
  Mark as ProseMirrorMark,
  Node as ProseMirrorNode,
} from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

/**
 * Videos in a review document play inline.
 *
 * The document model is not touched: a video stays an ordinary image node
 * (`![](demo.mp4)`) or an ordinary link (`[demo.mp4](demo.mp4)`), so the
 * markdown on disk, the comment anchors and the save path behave exactly as
 * they do for any image or link. The player is a widget decoration next to
 * that node, and the broken `<img>` of the embed form is hidden.
 */

const videoMimeTypes: Record<string, string> = {
  mp4: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
};

/** Class on an image node whose real content is the player beside it. */
export const VIDEO_EMBED_SOURCE_CLASS = "rd-video-embed-source";
export const VIDEO_PLAYER_CLASS = "rd-video-player";

function pathWithoutQueryAndHash(target: string): string {
  const cut = target.search(/[?#]/);
  return cut === -1 ? target : target.slice(0, cut);
}

/** The video MIME type for a path or URL by its extension, or `null`. */
export function videoMimeTypeForPath(target: string): string | null {
  const bare = pathWithoutQueryAndHash(target.trim());
  const extension = /\.([a-z0-9]+)$/i.exec(bare)?.[1]?.toLowerCase();
  return extension ? (videoMimeTypes[extension] ?? null) : null;
}

function isHttpUrl(target: string): boolean {
  return /^https?:\/\//i.test(target);
}

function hasOtherScheme(target: string): boolean {
  return /^[a-z][a-z0-9+.-]*:/i.test(target) && !isHttpUrl(target);
}

/**
 * Whether a markdown target (as written: `folder/demo.mp4`, `./demo.MOV?x=1`,
 * `https://host/a.webm`) is a video the player may load. Other schemes
 * (`file:`, `data:`, `javascript:`) never get a player.
 */
export function isPlayableVideoTarget(target: string | null | undefined) {
  if (!target) return false;
  const trimmed = target.trim();
  if (trimmed.startsWith("//") || hasOtherScheme(trimmed)) return false;
  return videoMimeTypeForPath(trimmed) !== null;
}

export interface VideoPlacement {
  /** Where the widget goes (document position). */
  pos: number;
  /** The URL the player loads (the target resolved the way images are). */
  src: string;
  /** The target as written in the markdown. */
  markdownSrc: string;
  /** Text to name the player for assistive technology. */
  label: string;
  /** For the embed form, the image node to hide: its range. */
  hide?: { from: number; to: number };
}

/**
 * Finds every video in a document: image nodes (`![](demo.mp4)`) and links
 * (`[demo.mp4](demo.mp4)`) whose target ends in a video extension. A link's
 * player goes right after the block that holds it, so the link text stays
 * readable above it as the caption.
 */
export function findVideoPlacements(doc: ProseMirrorNode): VideoPlacement[] {
  const placements: VideoPlacement[] = [];

  doc.descendants((node, pos) => {
    if (node.type.name === "image") {
      const src = typeof node.attrs.src === "string" ? node.attrs.src : "";
      const written =
        typeof node.attrs.dataMarkdownSrc === "string"
          ? node.attrs.dataMarkdownSrc
          : src;
      if (src && isPlayableVideoTarget(written)) {
        placements.push({
          pos,
          src,
          markdownSrc: written,
          label: String(node.attrs.alt || written),
          hide: { from: pos, to: pos + node.nodeSize },
        });
      }
      return false;
    }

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
      placements.push({
        pos: pos + node.nodeSize,
        src: href,
        markdownSrc: written,
        label: child.text || written,
      });
    });
    return false;
  });

  return placements;
}

function createPlayer(placement: VideoPlacement): HTMLElement {
  const wrapper = document.createElement("div");
  wrapper.className = VIDEO_PLAYER_CLASS;
  wrapper.dataset.testid = "video-player";
  wrapper.contentEditable = "false";
  wrapper.dataset.videoSrc = placement.markdownSrc;

  const video = document.createElement("video");
  video.dataset.testid = "video-player-media";
  video.controls = true;
  video.preload = "metadata";
  video.playsInline = true;
  video.setAttribute("aria-label", placement.label);
  video.src = placement.src;
  wrapper.append(video);
  return wrapper;
}

function buildDecorations(doc: ProseMirrorNode): DecorationSet {
  const decorations: Decoration[] = [];
  const occurrences = new Map<string, number>();

  for (const placement of findVideoPlacements(doc)) {
    // The key lets ProseMirror keep the same player element when the document
    // changes elsewhere, so a video keeps playing while someone types.
    const count = occurrences.get(placement.src) ?? 0;
    occurrences.set(placement.src, count + 1);
    decorations.push(
      Decoration.widget(placement.pos, () => createPlayer(placement), {
        key: `video:${placement.src}:${count}`,
        side: -1,
        ignoreSelection: true,
        stopEvent: () => true,
      }),
    );
    if (placement.hide) {
      decorations.push(
        Decoration.node(placement.hide.from, placement.hide.to, {
          class: VIDEO_EMBED_SOURCE_CLASS,
          "data-testid": "video-embed-source",
        }),
      );
    }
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

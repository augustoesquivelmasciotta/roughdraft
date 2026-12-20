import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";

/**
 * Images in a review document open full screen on a plain click.
 *
 * The overlay is outside the document model (a plain element in the body), so
 * opening one is never a document change. Like the video overlay it does not
 * rely on the Fullscreen API: it always covers the window itself.
 */

/** Class on the full-window overlay. */
export const IMAGE_LIGHTBOX_CLASS = "rd-image-lightbox";

const MAX_SCALE = 16;
const MIN_SCALE_FACTOR = 0.25;
const WHEEL_ZOOM_SPEED = 0.0025;
const KEY_ZOOM_STEP = 1.25;
const DRAG_THRESHOLD = 4;

function icon(path: string): string {
  return `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
}
const CLOSE_ICON = icon('<path d="M18 6 6 18M6 6l12 12"/>');
const PREV_ICON = icon('<path d="m15 18-6-6 6-6"/>');
const NEXT_ICON = icon('<path d="m9 18 6-6-6-6"/>');
const ZOOM_IN_ICON = icon('<path d="M12 5v14M5 12h14"/>');
const ZOOM_OUT_ICON = icon('<path d="M5 12h14"/>');

export interface LightboxImage {
  src: string;
  alt: string;
}

export interface Lightbox {
  close(): void;
}

function makeButton(
  testid: string,
  label: string,
  html: string,
  className: string,
): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = `rd-image-lightbox-button ${className}`;
  button.dataset.testid = testid;
  button.setAttribute("aria-label", label);
  button.title = label;
  button.innerHTML = html;
  return button;
}

/**
 * Opens the lightbox on `images[index]`. Esc, the close button or a click on
 * the backdrop closes it; the arrows go between images; the wheel (and a
 * pinch, which arrives as a ctrl-wheel), `+`/`-` and the buttons zoom; a drag
 * pans; a double click toggles fit and native size.
 */
export function openImageLightbox(
  images: LightboxImage[],
  startIndex: number,
): Lightbox {
  let index = Math.min(Math.max(startIndex, 0), images.length - 1);
  const previouslyFocused =
    document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;

  const overlay = document.createElement("div");
  overlay.className = IMAGE_LIGHTBOX_CLASS;
  overlay.dataset.testid = "image-lightbox";
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.setAttribute("aria-label", "Image viewer");
  overlay.tabIndex = -1;

  const stage = document.createElement("div");
  stage.className = "rd-image-lightbox-stage";
  const img = document.createElement("img");
  img.className = "rd-image-lightbox-image";
  img.dataset.testid = "image-lightbox-image";
  img.draggable = false;
  stage.append(img);

  const caption = document.createElement("div");
  caption.className = "rd-image-lightbox-caption";
  caption.dataset.testid = "image-lightbox-caption";

  const counter = document.createElement("div");
  counter.className = "rd-image-lightbox-counter";
  counter.dataset.testid = "image-lightbox-counter";

  const closeButton = makeButton(
    "image-lightbox-close",
    "Close",
    CLOSE_ICON,
    "rd-image-lightbox-close",
  );
  const prevButton = makeButton(
    "image-lightbox-prev",
    "Previous image",
    PREV_ICON,
    "rd-image-lightbox-prev",
  );
  const nextButton = makeButton(
    "image-lightbox-next",
    "Next image",
    NEXT_ICON,
    "rd-image-lightbox-next",
  );
  const zoomIn = makeButton(
    "image-lightbox-zoom-in",
    "Zoom in",
    ZOOM_IN_ICON,
    "",
  );
  const zoomOut = makeButton(
    "image-lightbox-zoom-out",
    "Zoom out",
    ZOOM_OUT_ICON,
    "",
  );
  const zoomLabel = document.createElement("button");
  zoomLabel.type = "button";
  zoomLabel.className = "rd-image-lightbox-button rd-image-lightbox-zoom-label";
  zoomLabel.dataset.testid = "image-lightbox-zoom-label";
  zoomLabel.title = "Fit / 100%";
  zoomLabel.setAttribute("aria-label", "Toggle fit and 100%");

  const toolbar = document.createElement("div");
  toolbar.className = "rd-image-lightbox-toolbar";
  toolbar.append(zoomOut, zoomLabel, zoomIn, closeButton);

  overlay.append(stage, toolbar, prevButton, nextButton, counter, caption);

  // Pan and zoom state. The image is laid out at its native size, centered in
  // the stage, and moved with one transform: pan, scale, then center on its own middle.
  let scale = 1;
  let x = 0;
  let y = 0;
  let naturalWidth = 0;
  let naturalHeight = 0;

  const fitScale = () => {
    if (!naturalWidth || !naturalHeight) return 1;
    const rect = stage.getBoundingClientRect();
    return Math.min(
      1,
      rect.width / naturalWidth || 1,
      rect.height / naturalHeight || 1,
    );
  };
  const minScale = () => Math.min(fitScale(), 1) * MIN_SCALE_FACTOR;

  const apply = () => {
    img.style.transform = `translate(${x}px, ${y}px) scale(${scale}) translate(-50%, -50%)`;
    const percent = Math.round(scale * 100);
    zoomLabel.textContent = `${percent}%`;
    overlay.dataset.scale = String(scale);
    overlay.dataset.fit = String(Math.abs(scale - fitScale()) < 0.001);
  };

  const showFit = () => {
    scale = fitScale();
    x = 0;
    y = 0;
    apply();
  };

  const zoomAt = (next: number, clientX: number, clientY: number) => {
    const clamped = Math.min(Math.max(next, minScale()), MAX_SCALE);
    const rect = stage.getBoundingClientRect();
    // Keep the point under the cursor still: its offset from the stage center
    // is (c - center); in image space that is (c - center - t) / scale.
    const cx = clientX - (rect.left + rect.width / 2);
    const cy = clientY - (rect.top + rect.height / 2);
    const ratio = clamped / scale;
    x = cx - (cx - x) * ratio;
    y = cy - (cy - y) * ratio;
    scale = clamped;
    apply();
  };

  const zoomCentered = (factor: number) => {
    const rect = stage.getBoundingClientRect();
    zoomAt(
      scale * factor,
      rect.left + rect.width / 2,
      rect.top + rect.height / 2,
    );
  };

  const toggleFitAndNative = (clientX?: number, clientY?: number) => {
    if (Math.abs(scale - 1) < 0.001 && fitScale() < 0.999) {
      showFit();
    } else if (clientX !== undefined && clientY !== undefined) {
      zoomAt(1, clientX, clientY);
    } else {
      zoomCentered(1 / scale);
    }
  };

  const show = (next: number) => {
    index = next;
    const image = images[index];
    caption.textContent = image.alt;
    caption.hidden = image.alt.trim() === "";
    counter.textContent = `${index + 1}/${images.length}`;
    counter.hidden = images.length < 2;
    prevButton.hidden = images.length < 2;
    nextButton.hidden = images.length < 2;
    img.alt = image.alt;
    naturalWidth = 0;
    naturalHeight = 0;
    overlay.dataset.state = "loading";
    img.removeAttribute("width");
    img.removeAttribute("height");
    img.src = image.src;
    overlay.dataset.index = String(index);
    scale = 1;
    x = 0;
    y = 0;
    apply();
    if (img.complete && img.naturalWidth > 0) onLoad();
  };

  function onLoad() {
    naturalWidth = img.naturalWidth;
    naturalHeight = img.naturalHeight;
    img.style.width = `${naturalWidth}px`;
    img.style.height = `${naturalHeight}px`;
    overlay.dataset.state = "ready";
    showFit();
  }

  const go = (delta: number) => {
    if (images.length < 2) return;
    show((index + delta + images.length) % images.length);
  };

  img.addEventListener("load", onLoad);
  img.addEventListener("error", () => {
    overlay.dataset.state = "error";
  });

  // Drag to pan; a click that did not move closes only when it hit the
  // backdrop, never the image.
  let drag: {
    id: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    moved: boolean;
    onBackdrop: boolean;
  } | null = null;

  stage.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    drag = {
      id: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: x,
      originY: y,
      moved: false,
      onBackdrop: event.target === stage,
    };
    stage.setPointerCapture?.(event.pointerId);
  });
  stage.addEventListener("pointermove", (event) => {
    if (!drag || drag.id !== event.pointerId) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
    drag.moved = true;
    overlay.dataset.dragging = "true";
    x = drag.originX + dx;
    y = drag.originY + dy;
    apply();
  });
  const endDrag = (event: PointerEvent) => {
    if (!drag || drag.id !== event.pointerId) return;
    const { moved, onBackdrop } = drag;
    drag = null;
    delete overlay.dataset.dragging;
    stage.releasePointerCapture?.(event.pointerId);
    if (!moved && onBackdrop) close();
  };
  stage.addEventListener("pointerup", endDrag);
  stage.addEventListener("pointercancel", () => {
    drag = null;
    delete overlay.dataset.dragging;
  });

  stage.addEventListener("dblclick", (event) => {
    event.preventDefault();
    toggleFitAndNative(event.clientX, event.clientY);
  });

  overlay.addEventListener(
    "wheel",
    (event) => {
      event.preventDefault();
      const delta = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY;
      // A pinch arrives as ctrl+wheel with small deltas: zoom faster.
      const speed = event.ctrlKey ? WHEEL_ZOOM_SPEED * 4 : WHEEL_ZOOM_SPEED;
      zoomAt(scale * Math.exp(-delta * speed), event.clientX, event.clientY);
    },
    { passive: false },
  );

  const onKeydown = (event: KeyboardEvent) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    switch (event.key) {
      case "Escape":
        break;
      case "ArrowLeft":
        go(-1);
        break;
      case "ArrowRight":
        go(1);
        break;
      case "+":
      case "=":
        zoomCentered(KEY_ZOOM_STEP);
        break;
      case "-":
      case "_":
        zoomCentered(1 / KEY_ZOOM_STEP);
        break;
      case "0":
        showFit();
        break;
      case "1":
        zoomCentered(1 / scale);
        break;
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Escape") close();
  };

  const trapFocus = (event: FocusEvent) => {
    if (event.target instanceof Node && !overlay.contains(event.target)) {
      overlay.focus({ preventScroll: true });
    }
  };

  const onResize = () => {
    if (overlay.dataset.fit === "true") showFit();
  };

  prevButton.addEventListener("click", () => go(-1));
  nextButton.addEventListener("click", () => go(1));
  zoomIn.addEventListener("click", () => zoomCentered(KEY_ZOOM_STEP));
  zoomOut.addEventListener("click", () => zoomCentered(1 / KEY_ZOOM_STEP));
  zoomLabel.addEventListener("click", () => toggleFitAndNative());
  closeButton.addEventListener("click", () => close());

  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    document.removeEventListener("keydown", onKeydown, true);
    document.removeEventListener("focusin", trapFocus);
    window.removeEventListener("resize", onResize);
    overlay.remove();
    if (previouslyFocused?.isConnected) {
      previouslyFocused.focus({ preventScroll: true });
    }
  }

  // Capture, before the editor and the page see the key.
  document.addEventListener("keydown", onKeydown, true);
  document.addEventListener("focusin", trapFocus);
  window.addEventListener("resize", onResize);
  document.body.append(overlay);
  overlay.focus({ preventScroll: true });
  show(index);

  return { close };
}

const IMAGE_SELECTOR = "img";

function isOpenable(image: HTMLImageElement, root: HTMLElement): boolean {
  return (
    root.contains(image) &&
    !image.closest(`.${IMAGE_LIGHTBOX_CLASS}`) &&
    Boolean(image.currentSrc || image.getAttribute("src"))
  );
}

/** Every image of the document, in reading order, for the lightbox. */
export function collectDocumentImages(root: HTMLElement): HTMLImageElement[] {
  return Array.from(
    root.querySelectorAll<HTMLImageElement>(IMAGE_SELECTOR),
  ).filter((image) => isOpenable(image, root));
}

function describe(image: HTMLImageElement): LightboxImage {
  return {
    src: image.currentSrc || image.src,
    alt: image.getAttribute("alt") ?? "",
  };
}

/**
 * A plain click on an image of `root` opens the lightbox. A click with a
 * modifier, with a selection being made, or after a drag is left to the
 * editor, so selecting and commenting keep working.
 */
export function attachImageLightbox(root: HTMLElement): () => void {
  let downAt: { x: number; y: number } | null = null;

  const onPointerDown = (event: PointerEvent) => {
    downAt = { x: event.clientX, y: event.clientY };
  };

  const onClick = (event: MouseEvent) => {
    const target = event.target;
    if (!(target instanceof HTMLImageElement)) return;
    if (event.button !== 0 || event.detail > 1) return;
    if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) {
      return;
    }
    if (
      downAt &&
      Math.hypot(event.clientX - downAt.x, event.clientY - downAt.y) >
        DRAG_THRESHOLD
    ) {
      return;
    }
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed && selection.toString().trim()) {
      return;
    }
    if (!isOpenable(target, root)) return;
    const all = collectDocumentImages(root);
    const index = all.indexOf(target);
    if (index === -1) return;
    event.preventDefault();
    openImageLightbox(all.map(describe), index);
  };

  root.addEventListener("pointerdown", onPointerDown, true);
  root.addEventListener("click", onClick);
  return () => {
    root.removeEventListener("pointerdown", onPointerDown, true);
    root.removeEventListener("click", onClick);
  };
}

const imageLightboxPluginKey = new PluginKey("imageLightbox");

export const ImageLightbox = Extension.create({
  name: "imageLightbox",

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: imageLightboxPluginKey,
        view: (view) => {
          const detach = attachImageLightbox(view.dom as HTMLElement);
          return { destroy: detach };
        },
      }),
    ];
  },
});

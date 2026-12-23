import { type Editor, mergeAttributes, Node } from "@tiptap/core";
import { lift } from "@tiptap/pm/commands";
import type {
  Fragment,
  Node as ProseMirrorNode,
  ResolvedPos,
} from "@tiptap/pm/model";
import {
  type EditorState,
  Plugin,
  PluginKey,
  Selection,
  TextSelection,
} from "@tiptap/pm/state";
import { Mapping, ReplaceStep } from "@tiptap/pm/transform";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";

/**
 * Editable `<details>` blocks: a summary line and a body of ordinary blocks,
 * so selecting, commenting, suggesting and typing work inside as they do
 * outside. Shapes rich text cannot write back safely never get here; they
 * stay raw blocks (see `parseDetailsSource`).
 *
 * Whether a block is open on screen is view state, kept in a plugin and never
 * in the document: opening one is not an edit and never reaches the file.
 */

export const DETAILS_NODE = "details";
export const DETAILS_SUMMARY_NODE = "detailsSummary";
export const DETAILS_CONTENT_NODE = "detailsContent";

/**
 * `details` is outside the `block` group, so it can only sit at the top level
 * or inside another details body: in a list or a quote it could not be written
 * back as the HTML block it is.
 */
const blocksOrDetails = `(block | ${DETAILS_NODE})+`;

export const DocumentWithDetails = Node.create({
  name: "doc",
  topNode: true,
  content: blocksOrDetails,
});

interface DetailsViewState {
  /** Block position -> open, for blocks whose view differs from the source. */
  overrides: Map<number, boolean>;
  decorations: DecorationSet;
}

type DetailsViewMeta =
  | { type: "set-open"; pos: number; open: boolean }
  | { type: "reveal"; pos: number };

const detailsViewPluginKey = new PluginKey<DetailsViewState>(
  "roughdraftDetailsView",
);

const detailsOpenSpec = "detailsOpen";

function forEachDetails(
  doc: ProseMirrorNode,
  visit: (node: ProseMirrorNode, pos: number) => void,
) {
  const walk = (parent: ProseMirrorNode, start: number) => {
    parent.forEach((node, offset) => {
      if (node.type.name !== DETAILS_NODE) return;
      const pos = start + offset;
      visit(node, pos);
      const summary = node.firstChild;
      const content = node.lastChild;
      if (summary && content && content !== summary) {
        walk(content, pos + 1 + summary.nodeSize + 1);
      }
    });
  };
  walk(doc, 0);
}

function isOpen(
  node: ProseMirrorNode,
  pos: number,
  overrides: ReadonlyMap<number, boolean>,
): boolean {
  return overrides.get(pos) ?? Boolean(node.attrs.open);
}

function buildDecorations(
  doc: ProseMirrorNode,
  overrides: ReadonlyMap<number, boolean>,
): DecorationSet {
  const decorations: Decoration[] = [];
  forEachDetails(doc, (node, pos) => {
    decorations.push(
      Decoration.node(
        pos,
        pos + node.nodeSize,
        {},
        { [detailsOpenSpec]: isOpen(node, pos, overrides) },
      ),
    );
  });
  return DecorationSet.create(doc, decorations);
}

/** Positions of the details blocks whose body (not summary) holds `$pos`. */
function detailsHidingPos($pos: ResolvedPos): number[] {
  const positions: number[] = [];
  for (let depth = $pos.depth; depth > 1; depth -= 1) {
    if ($pos.node(depth).type.name === DETAILS_CONTENT_NODE) {
      positions.push($pos.before(depth - 1));
    }
  }
  return positions;
}

function summaryText(node: ProseMirrorNode): string {
  return node.firstChild?.textContent ?? "";
}

/**
 * A reload replaces every node. Blocks the reader had open stay open: they
 * are found again by their place among the blocks with the same summary.
 */
function carryOverrides(
  oldDoc: ProseMirrorNode,
  newDoc: ProseMirrorNode,
  overrides: ReadonlyMap<number, boolean>,
): Map<number, boolean> {
  const keyed = (doc: ProseMirrorNode) => {
    const seen = new Map<string, number>();
    const keys = new Map<string, number>();
    forEachDetails(doc, (node, pos) => {
      const text = summaryText(node);
      const count = seen.get(text) ?? 0;
      seen.set(text, count + 1);
      keys.set(`${count}:${text}`, pos);
    });
    return keys;
  };
  const next = new Map<number, boolean>();
  if (overrides.size === 0) return next;
  const newPositions = keyed(newDoc);
  for (const [key, pos] of keyed(oldDoc)) {
    const open = overrides.get(pos);
    const newPos = newPositions.get(key);
    if (open !== undefined && newPos !== undefined) next.set(newPos, open);
  }
  return next;
}

/** Whether an edit closed a details block early and carried on in a copy. */
function splitsDetails(
  oldDoc: ProseMirrorNode,
  newDoc: ProseMirrorNode,
  mapping: Mapping,
): boolean {
  let split = false;
  forEachDetails(oldDoc, (node, pos) => {
    const start = mapping.mapResult(pos, 1);
    const end = mapping.mapResult(pos + node.nodeSize, -1);
    if (start.deleted || end.deleted) return;
    const after = newDoc.nodeAt(start.pos);
    split ||=
      after?.type.name === DETAILS_NODE && start.pos + after.nodeSize < end.pos;
  });
  return split;
}

function oneLineText(content: Fragment): string {
  return content
    .textBetween(0, content.size, " ", " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Blocks put into a summary, whatever puts them there (a drop, a menu, a
 * command), do not fit in it, and ProseMirror makes room by splitting the
 * details block in two. The split is taken back and their text joins the line.
 */
function createDetailsSplitGuard() {
  return new Plugin({
    appendTransaction: (transactions, oldState, newState) => {
      if (
        !transactions.some((tr) => tr.docChanged) ||
        transactions.some((tr) => tr.getMeta("preventUpdate") !== undefined)
      ) {
        return null;
      }
      const mapping = new Mapping();
      for (const tr of transactions) mapping.appendMapping(tr.mapping);
      if (!splitsDetails(oldState.doc, newState.doc, mapping)) return null;

      const steps = transactions.flatMap((tr) =>
        tr.steps.map((step, index) => ({
          step,
          before: tr.docs[index] ?? tr.before,
          after: tr.docs[index + 1] ?? tr.doc,
        })),
      );
      const splitAt = steps.findIndex(({ step, before, after }) =>
        splitsDetails(before, after, new Mapping([step.getMap()])),
      );
      const step = steps[splitAt]?.step;
      if (!(step instanceof ReplaceStep)) return null;

      const { tr } = newState;
      for (const undone of steps.slice(splitAt).reverse()) {
        tr.step(undone.step.invert(undone.before));
      }
      const text = oneLineText(step.slice.content);
      if (text) tr.insertText(text, step.from, step.to);
      return tr
        .setSelection(Selection.near(tr.doc.resolve(step.from + text.length)))
        .scrollIntoView();
    },
  });
}

function createDetailsViewPlugin() {
  return new Plugin<DetailsViewState>({
    key: detailsViewPluginKey,
    state: {
      init: (_, state) => ({
        overrides: new Map(),
        decorations: buildDecorations(state.doc, new Map()),
      }),
      apply: (tr, value, oldState, newState) => {
        const meta = tr.getMeta(detailsViewPluginKey) as
          | DetailsViewMeta
          | undefined;
        if (!meta && !tr.docChanged && !tr.selectionSet) return value;

        const { doc } = newState;
        // tiptap marks a document loaded or reloaded from disk this way.
        const isReload = tr.getMeta("preventUpdate") !== undefined;
        let overrides = value.overrides;
        if (tr.docChanged && isReload) {
          overrides = carryOverrides(oldState.doc, doc, overrides);
        } else if (tr.docChanged) {
          overrides = new Map(
            [...overrides]
              .map(([pos, open]) => [tr.mapping.map(pos), open] as const)
              .filter(([pos]) => doc.nodeAt(pos)?.type.name === DETAILS_NODE),
          );
        }

        const open = new Set<number>();
        if (meta?.type === "set-open") {
          overrides = new Map(overrides).set(meta.pos, meta.open);
        } else if (meta?.type === "reveal") {
          for (const pos of detailsHidingPos(
            doc.resolve(Math.min(meta.pos, doc.content.size)),
          )) {
            open.add(pos);
          }
        } else if (!isReload) {
          // The caret never sits in a closed body, whatever put it there
          // (undo, a jump to a change), so typing is never out of sight.
          for (const $pos of [
            newState.selection.$from,
            newState.selection.$to,
          ]) {
            for (const pos of detailsHidingPos($pos)) open.add(pos);
          }
        }
        for (const pos of open) {
          const node = doc.nodeAt(pos);
          if (node && !isOpen(node, pos, overrides)) {
            overrides = new Map(overrides).set(pos, true);
          }
        }

        if (overrides === value.overrides && !tr.docChanged) return value;
        return { overrides, decorations: buildDecorations(doc, overrides) };
      },
    },
    props: {
      decorations: (state) =>
        detailsViewPluginKey.getState(state)?.decorations ?? null,
      // Text pasted into the one-line summary joins it as one line.
      handlePaste: (view, _event, slice) => {
        const { $from, $to } = view.state.selection;
        if (
          $from.parent.type.name !== DETAILS_SUMMARY_NODE ||
          !$from.sameParent($to)
        ) {
          return false;
        }
        const text = slice.content
          .textBetween(0, slice.content.size, " ", " ")
          .replace(/\s*\n\s*/g, " ");
        view.dispatch(view.state.tr.insertText(text).scrollIntoView());
        return true;
      },
    },
  });
}

function setDetailsOpen(view: EditorView, pos: number, open: boolean) {
  const node = view.state.doc.nodeAt(pos);
  if (node?.type.name !== DETAILS_NODE) return;
  const { tr } = view.state;
  tr.setMeta(detailsViewPluginKey, {
    type: "set-open",
    pos,
    open,
  } satisfies DetailsViewMeta);

  // A caret left in the hidden body would type out of sight.
  const { from, to } = view.state.selection;
  const summaryEnd = pos + 1 + (node.firstChild?.nodeSize ?? 2) - 1;
  if (!open && to > summaryEnd && from < pos + node.nodeSize) {
    tr.setSelection(TextSelection.create(tr.doc, summaryEnd));
  }
  view.dispatch(tr);
}

/** Opens every details block that hides `pos`. */
export function revealDetailsAt(editor: Editor, pos: number) {
  editor.view.dispatch(
    editor.state.tr.setMeta(detailsViewPluginKey, {
      type: "reveal",
      pos,
    } satisfies DetailsViewMeta),
  );
}

const closedDetailsSelector = '.rd-details[data-open="false"]';

/**
 * The summary line of the outermost closed details block hiding `element`,
 * or null when it is not hidden by one.
 */
export function closedDetailsSummaryFor(element: Element): Element | null {
  let summary: Element | null = null;
  let closed = element.closest(closedDetailsSelector);
  while (closed) {
    const candidate = closed.querySelector("[data-details-summary]");
    if (candidate && !candidate.contains(element)) summary = candidate;
    closed = closed.parentElement?.closest(closedDetailsSelector) ?? null;
  }
  return summary;
}

/**
 * Where a highlight is on screen. Inside a closed details block it has no
 * box of its own, so its card lines up with the block's summary.
 */
export function visibleAnchorRect(element: Element): DOMRect {
  return (closedDetailsSummaryFor(element) ?? element).getBoundingClientRect();
}

function isDetailsOpenInView(state: EditorState, pos: number): boolean {
  const node = state.doc.nodeAt(pos);
  if (!node) return false;
  return isOpen(
    node,
    pos,
    detailsViewPluginKey.getState(state)?.overrides ?? new Map(),
  );
}

/** Position of the details block whose summary holds the caret, or null. */
function summaryDetailsPos($pos: ResolvedPos): number | null {
  return $pos.parent.type.name === DETAILS_SUMMARY_NODE
    ? $pos.before($pos.depth - 1)
    : null;
}

function placeCaret(editor: Editor, selection: Selection): true {
  editor.view.dispatch(
    editor.state.tr.setSelection(selection).scrollIntoView(),
  );
  return true;
}

/**
 * The selection as the browser shows it. The browser reports a move a moment
 * later, so a click or a key right after an arrow key would otherwise act on
 * the old caret.
 */
function browserSelection(view: EditorView): Selection {
  const { selection, doc } = view.state;
  const { anchorNode, anchorOffset, isCollapsed } = window.getSelection() ?? {};
  if (
    !(selection instanceof TextSelection) ||
    !anchorNode ||
    !isCollapsed ||
    !view.dom.contains(anchorNode)
  ) {
    return selection;
  }
  const caret = view.posAtDOM(anchorNode, anchorOffset ?? 0);
  if (caret < 0 || (selection.empty && selection.from === caret)) {
    return selection;
  }
  return Selection.near(doc.resolve(caret));
}

/** Brings the editor's caret to where the browser already shows it. */
function syncSelection(view: EditorView, selection: Selection) {
  if (selection.eq(view.state.selection)) return;
  view.dispatch(view.state.tr.setSelection(selection));
}

function hasDetails(doc: ProseMirrorNode): boolean {
  let found = false;
  doc.forEach((node) => {
    found ||= node.type.name === DETAILS_NODE;
  });
  return found;
}

/** Moves the caret out of the summary and into the (opened) body. */
function enterBody(editor: Editor): boolean {
  const { $from } = editor.state.selection;
  const pos = summaryDetailsPos($from);
  if (pos === null) return false;
  const { doc } = editor.state;
  return placeCaret(
    editor,
    Selection.near(doc.resolve($from.after() + 1), 1) as Selection,
  );
}

/** The caret at the end of what shows of the details block ending at `end`. */
function endOfVisibleDetails(
  state: EditorState,
  node: ProseMirrorNode,
  end: number,
): Selection {
  const pos = end - node.nodeSize;
  return isDetailsOpenInView(state, pos)
    ? Selection.near(state.doc.resolve(end - 2), -1)
    : TextSelection.create(
        state.doc,
        pos + 1 + (node.firstChild?.nodeSize ?? 2) - 1,
      );
}

function isDetailsBody($pos: ResolvedPos, depth: number): boolean {
  return $pos.node(depth).type.name === DETAILS_CONTENT_NODE;
}

/**
 * Where Backspace at `$from` would cross a details boundary: the depth of the
 * container whose edge it is, or null when it would not. The start of a list
 * or a quote that touches the boundary counts.
 */
function boundaryDepthBefore($from: ResolvedPos): number | null {
  if (!$from.parent.isTextblock || $from.parentOffset > 0) return null;
  if (summaryDetailsPos($from) !== null) return $from.depth - 1;

  let depth = $from.depth - 1;
  while (
    depth > 0 &&
    $from.index(depth) === 0 &&
    !isDetailsBody($from, depth)
  ) {
    depth -= 1;
  }
  const index = $from.index(depth);
  const touchesBoundary =
    index === 0
      ? isDetailsBody($from, depth)
      : $from.node(depth).child(index - 1).type.name === DETAILS_NODE;
  return touchesBoundary ? depth : null;
}

/**
 * Backspace at a details boundary moves the caret instead of merging text
 * across it, which would take the block apart.
 */
function backspaceAtBoundary(editor: Editor): boolean {
  if (!hasDetails(editor.state.doc)) return false;
  const caret = browserSelection(editor.view);
  if (!caret.empty) return false;
  const depth = boundaryDepthBefore(caret.$from);
  if (depth === null) return false;

  syncSelection(editor.view, caret);
  const { state } = editor;
  const { $from } = state.selection;
  if (summaryDetailsPos($from) !== null) return true;

  // The text leaves its list or quote first. Left to the browser it would jump
  // the boundary.
  if (depth < $from.depth - 1) {
    const wrapper = $from.node(-1).type;
    if (wrapper.name === "listItem" || wrapper.name === "taskItem") {
      editor.commands.liftListItem(wrapper);
    } else {
      lift(state, editor.view.dispatch);
    }
    return true;
  }

  const container = $from.node($from.depth - 1);
  const index = $from.index($from.depth - 1);
  if (index === 0) {
    const summaryEnd = $from.before($from.depth - 1) - 1;
    return placeCaret(editor, TextSelection.create(state.doc, summaryEnd));
  }

  const selection = endOfVisibleDetails(
    state,
    container.child(index - 1),
    $from.before(),
  );
  // An empty paragraph goes, as Backspace would do after any other block.
  const isLast = index === container.childCount - 1;
  if ($from.parent.content.size === 0 && !isLast) {
    const tr = state.tr.setSelection(selection);
    tr.delete($from.before(), $from.after());
    editor.view.dispatch(tr.scrollIntoView());
    return true;
  }
  return placeCaret(editor, selection);
}

/**
 * What Delete at `$from` runs into: the position of the next details block,
 * `"edge"` at the end of a summary or a body, or null for no boundary.
 */
function boundaryAfter($from: ResolvedPos): number | "edge" | null {
  if (
    !$from.parent.isTextblock ||
    $from.parentOffset < $from.parent.content.size
  ) {
    return null;
  }
  if (summaryDetailsPos($from) !== null) return "edge";

  // Climb while the caret is at the very end of each container.
  for (let depth = $from.depth - 1; depth >= 0; depth -= 1) {
    const container = $from.node(depth);
    const index = $from.index(depth);
    if (index < container.childCount - 1) {
      return container.child(index + 1).type.name === DETAILS_NODE
        ? $from.after(depth + 1)
        : null;
    }
    if (container.type.name === DETAILS_CONTENT_NODE) return "edge";
  }
  return null;
}

/** The same for Delete, at the end of a block. */
function deleteAtBoundary(editor: Editor): boolean {
  if (!hasDetails(editor.state.doc)) return false;
  const caret = browserSelection(editor.view);
  if (!caret.empty) return false;
  const boundary = boundaryAfter(caret.$from);
  if (boundary === null) return false;

  syncSelection(editor.view, caret);
  return boundary === "edge"
    ? true
    : placeCaret(editor, TextSelection.create(editor.state.doc, boundary + 2));
}

export const Details = Node.create({
  name: DETAILS_NODE,
  content: `${DETAILS_SUMMARY_NODE} ${DETAILS_CONTENT_NODE}`,
  isolating: true,
  defining: true,
  selectable: false,

  addAttributes() {
    const sourceAttribute = (name: string, fallback: string) => ({
      default: fallback,
      parseHTML: (element: HTMLElement) =>
        element.getAttribute(name) ?? fallback,
      renderHTML: () => ({}),
    });
    return {
      /** Key of the block's source snapshot; null for a pasted copy. */
      sourceId: { default: null, rendered: false, parseHTML: () => null },
      // The HTML around the summary and the body, as written.
      head: sourceAttribute("data-details-head", "<details><summary>"),
      middle: sourceAttribute("data-details-middle", "</summary>\n"),
      tail: sourceAttribute("data-details-tail", "</details>"),
      summaryTags: sourceAttribute("data-details-summary-tags", ""),
      open: {
        default: false,
        parseHTML: (element) => element.hasAttribute("open"),
        renderHTML: () => ({}),
      },
    };
  },

  parseHTML() {
    return [{ tag: "details[data-details-head]" }];
  },

  renderHTML({ node }) {
    return [
      "details",
      mergeAttributes({
        "data-details-head": node.attrs.head,
        "data-details-middle": node.attrs.middle,
        "data-details-tail": node.attrs.tail,
        "data-details-summary-tags": node.attrs.summaryTags,
        ...(node.attrs.open ? { open: "" } : {}),
      }),
      0,
    ];
  },

  addNodeView() {
    return ({ node, view, getPos, decorations }) => {
      const dom = document.createElement("div");
      dom.className = "rd-details";
      dom.dataset.testid = "details-block";
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "rd-details-toggle";
      toggle.contentEditable = "false";
      toggle.dataset.testid = "details-toggle";
      const contentDOM = document.createElement("div");
      contentDOM.className = "rd-details-inner";
      dom.append(toggle, contentDOM);

      let open = false;
      const show = (
        current: ProseMirrorNode,
        currentDecorations: readonly Decoration[],
      ) => {
        const spec = currentDecorations.find(
          (decoration) => detailsOpenSpec in (decoration.spec ?? {}),
        )?.spec as Record<string, unknown> | undefined;
        open = Boolean(spec?.[detailsOpenSpec] ?? current.attrs.open);
        dom.dataset.open = String(open);
        toggle.setAttribute("aria-expanded", String(open));
        toggle.setAttribute(
          "aria-label",
          `${open ? "Collapse" : "Expand"} ${summaryText(current)}`.trim(),
        );
      };
      show(node, decorations);

      const flip = () => {
        const pos = getPos();
        if (pos !== undefined) setDetailsOpen(view, pos, !open);
      };
      toggle.addEventListener("mousedown", (event) => event.preventDefault());
      toggle.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        flip();
      });
      contentDOM.addEventListener("click", (event) => {
        const target = event.target instanceof Element ? event.target : null;
        const summary = target?.closest("[data-details-summary]");
        if (summary?.parentElement !== contentDOM) return;
        // Dragging over the summary selects its text, and a click on a link
        // or a highlight is for the link or its thread.
        if (window.getSelection()?.isCollapsed === false) return;
        if (target?.closest("a, [data-comment-ids], .critic-change")) return;
        // The editor may not have read the browser's new caret yet, and the
        // flip would put the old one back.
        if (view.editable) syncSelection(view, browserSelection(view));
        flip();
      });

      return {
        dom,
        contentDOM,
        update: (updatedNode, updatedDecorations) => {
          if (updatedNode.type.name !== DETAILS_NODE) return false;
          show(updatedNode, updatedDecorations);
          return true;
        },
        stopEvent: (event) =>
          event.target instanceof globalThis.Node &&
          toggle.contains(event.target),
        ignoreMutation: (mutation) =>
          mutation.type !== "selection" &&
          !contentDOM.contains(mutation.target),
      };
    };
  },

  addKeyboardShortcuts() {
    const { editor } = this;
    return {
      Enter: () => enterBody(editor),
      "Shift-Enter": () => enterBody(editor),
      "Mod-Enter": () => enterBody(editor),
      Backspace: () => backspaceAtBoundary(editor),
      Delete: () => deleteAtBoundary(editor),
    };
  },

  // Ahead of the list and paragraph keymaps.
  priority: 1000,

  addProseMirrorPlugins() {
    return [createDetailsViewPlugin(), createDetailsSplitGuard()];
  },
});

export const DetailsSummary = Node.create({
  name: DETAILS_SUMMARY_NODE,
  content: "text*",
  defining: true,
  selectable: false,

  parseHTML() {
    return [{ tag: "[data-details-summary]" }];
  },

  renderHTML() {
    return [
      "div",
      { "data-details-summary": "", "data-testid": "details-summary" },
      0,
    ];
  },
});

export const DetailsContent = Node.create({
  name: DETAILS_CONTENT_NODE,
  content: blocksOrDetails,
  isolating: true,
  defining: true,
  selectable: false,

  parseHTML() {
    return [{ tag: "[data-details-content]" }];
  },

  renderHTML() {
    return [
      "div",
      { "data-details-content": "", "data-testid": "details-content" },
      0,
    ];
  },
});

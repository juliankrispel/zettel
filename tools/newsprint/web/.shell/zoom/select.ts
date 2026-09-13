// The selection float: the entire writing chrome of this page.
//
// Shared document formatting, with this page's Ask and Suggest in the same bar.

import type { Editor } from "@zettel/editor";
import { anchorAt, materialize, resolveAnchor, type Allocator, type Anchor } from "@zettel/model";
import { buildComment, buildSuggestion } from "@zettel/marginalia";
import { h, render } from "preact";
import { bindToolbarShortcuts, shortcutFor, shortcutTooltip } from "../../shortcuts.ts";
import { DOCUMENT_FEATURES } from "../../surfaces.ts";
import { handleMarkdownKeydown, orderedList } from "../../input-rules-wiring.ts";
import { FloatingToolbar, placeToolbar } from "../../floating-toolbar.tsx";

export interface SelectionFloat {
  /** True when the float was open and this call closed it. The Escape handshake reads this. */
  close(): boolean;
  isOpen(): boolean;
  destroy(): void;
}

export interface SelectionFloatOptions {
  readonly editorHost: HTMLElement;
  readonly editor: () => Editor | null;
  readonly alloc: Allocator;
  /** Zoom to the conversation Ask or Suggest just created. */
  readonly openConversation: (handle: string) => void;
  readonly onRefusal: (reason?: string) => void;
}

/**
 * Should the float be showing?
 *
 * Exported because these are the rules worth testing, and testing them through a live selection
 * is testing jsdom rather than the rule. Every clause is a separate reason:
 *
 * - a collapsed caret is not a selection -- there is nothing to embolden or ask about;
 * - a selection outside the editor belongs to some other surface;
 * - a read-only host takes no edits, so offering them lies about what will happen;
 * - mid-composition the text is not settled, and an IME's own UI is already on screen;
 * - and the passage must be ON SCREEN, with a box to point at. A selection SURVIVES the text
 *   being hidden -- `hidden` neither collapses it nor clears `isContentEditable` -- so without
 *   this clause, zooming away from the document leaves the float behind, parked in the viewport
 *   corner where `placeToolbar` clamps a 0x0 rect, floating over a page it has nothing to do with.
 */
export const floatShouldShow = (state: {
  readonly collapsed: boolean;
  readonly insideEditor: boolean;
  readonly editable: boolean;
  readonly composing: boolean;
  readonly measurable: boolean;
}): boolean =>
  !state.collapsed && state.insideEditor && state.editable && !state.composing && state.measurable;

const inside = (host: HTMLElement, node: Node | null): boolean => {
  const element = node instanceof Element ? node : node?.parentElement ?? null;
  return element !== null && host.contains(element);
};

export const mountSelectionFloat = (opts: SelectionFloatOptions): SelectionFloat => {
  const { editorHost } = opts;
  const page = editorHost.ownerDocument;
  const win = page.defaultView!;

  const bar = page.createElement("div");
  bar.className = "zoom-float";
  bar.hidden = true;

  const button = (className: string, label: string, text: string): HTMLButtonElement => {
    const node = page.createElement("button");
    node.type = "button";
    node.className = className;
    node.textContent = text;
    node.setAttribute("aria-label", label);
    // A pointerdown that moves focus would collapse the selection before the command runs.
    node.addEventListener("pointerdown", (event) => event.preventDefault());
    return node;
  };

  const rule = page.createElement("span");
  rule.className = "zoom-float-rule";
  const ask = button("zoom-float-ask", "Ask about this passage", "Ask");
  ask.dataset["shortcutHome"] = "comment";
  ask.setAttribute("aria-keyshortcuts", shortcutFor("comment").ariaKeyShortcuts);
  ask.title = shortcutTooltip("comment", "Ask about this passage");
  const suggest = button("zoom-float-suggest", "Suggest a wording", "Suggest");
  const field = page.createElement("textarea");
  field.className = "zoom-float-wording";
  field.setAttribute("aria-label", "Replacement wording");
  field.rows = 2;
  field.hidden = true;
  const refusal = page.createElement("p");
  refusal.className = "zoom-suggestion-refusal";
  refusal.setAttribute("role", "alert");
  refusal.hidden = true;
  const actions = page.createElement("div");
  actions.className = "zoom-float-actions";
  actions.append(rule, ask, suggest, field, refusal);
  page.body.append(bar);

  let linkOpen = false;
  let linkValue = "";
  let range: Range | null = null;
  let proposalRange: { from: Anchor; to: Anchor } | null = null;
  const plain = (): void => {
    proposalRange = null;
    field.hidden = true;
    refusal.hidden = true;
    for (const item of [rule, ask, suggest]) item.hidden = false;
  };

  // A CARET CAN SIT WHERE THE MODEL HAS NO BLOCK. `activeMarks` maps the DOM selection through
  // view-dom, which throws "no block for DOM node" for a node outside the map -- a task list's
  // checkbox (`contenteditable="false"`) is one, and typing "[ ] " in the document threw on every
  // selectionchange: 97 console errors in one scene. An unreadable selection carries no marks.
  const marksNow = (): Record<string, unknown> => {
    try { return opts.editor()?.activeMarks() ?? {}; } catch { return {}; }
  };

  // WHAT ESCAPE DISMISSED STAYS DISMISSED until the selection itself changes. `hide()` alone was
  // undone by the next `selectionchange`, which still saw the same live selection and re-showed
  // the float -- Escape looked like it did nothing (W9 §dismissible).
  let dismissed: { startContainer: Node; startOffset: number; endContainer: Node; endOffset: number } | null = null;
  const sameAsDismissed = (live: Range): boolean => dismissed !== null
    && dismissed.startContainer === live.startContainer && dismissed.startOffset === live.startOffset
    && dismissed.endContainer === live.endContainer && dismissed.endOffset === live.endOffset;

  const hide = (): boolean => {
    if (bar.hidden) return false;
    bar.hidden = true;
    bar.querySelectorAll<HTMLDetailsElement>("details[open]").forEach(menu => { menu.open = false; });
    plain();
    range = null;
    linkOpen = false;
    return true;
  };

  const command = (run: (editor: Editor) => void) => (): void => {
    const editor = opts.editor();
    if (editor === null) return;
    try {
      run(editor);
    } catch (error) {
      opts.onRefusal(error instanceof Error ? error.message : String(error));
      return;
    }
    place();
  };

  const restoreSelection = (): void => {
    const selection = win.getSelection();
    if (range === null || selection === null) return;
    selection.removeAllRanges();
    selection.addRange(range);
  };
  const format = (run: (editor: Editor) => void) => command((editor) => {
    restoreSelection();
    run(editor);
  });
  const closeLink = (): void => { linkOpen = false; restoreSelection(); place(); };
  // The shared view owns every formatting control. This page retains its anchored proposal
  // field and Escape handshake; it does not attach a second selection/positioning lifecycle.
  const actionSlot = h("div", { className: "zoom-float-action-slot", ref: (node: HTMLDivElement | null) => {
    if (node !== null) node.append(actions);
  } });
  const paint = (): void => {
    render(h(FloatingToolbar, {
      open: true, linkOpen, linkValue, linkPreview: false, linkHref: null,
      placement: { left: 0, top: 0, side: "above" },
      features: DOCUMENT_FEATURES, active: marksNow(),
      actionsOnly: proposalRange !== null,
      onFormat: (type) => format(editor => editor.setBlockType(type))(),
      onTodoList: format(editor => editor.todoList()),
      onList: format(editor => editor.toggleList()),
      onOrderedList: format(editor => orderedList(editor, opts.alloc)),
      onDetails: format(editor => editor.details()),
      onBold: format(editor => editor.bold()),
      onItalic: format(editor => editor.italic()),
      onUnderline: format(editor => editor.underline()),
      onStrikethrough: format(editor => editor.strikethrough()),
      onInlineCode: format(editor => editor.code()),
      onComment: () => ask.click(),
      onOpenLink: () => {
        linkValue = String(marksNow().link ?? "");
        linkOpen = true;
        place();
      },
      onCloseLink: closeLink,
      onLinkValue: value => { linkValue = value; },
      onApplyLink: () => { format(editor => editor.link(linkValue.trim() || null))(); closeLink(); },
      onRemoveLink: () => { format(editor => editor.link(null))(); closeLink(); },
    }, actionSlot), bar);
  };

  /*
   * ASK MINTS THE THREAD ITSELF.
   *
   * The margin's `comment(from, to)` is the established path, but it returns nothing -- it drops
   * the new handle into margin UI state -- and it lives in a module this page must not import.
   * `buildComment` is the builder underneath it and DOES return the handle, so this uses the same
   * policy without the margin, and gets back the address to zoom to.
   */
  ask.addEventListener("click", () => {
    const editor = opts.editor();
    if (editor === null) return;
    const at = editor.selectionOffsets();
    if (at === null || at.from === at.to) return;
    try {
      const opened = buildComment(editor.doc, editor.agent, opts.alloc, at.from, at.to);
      editor.dispatchRoot(opened.txn.ops);
      opts.onRefusal();
      // CLEAR THE SELECTION, THEN HIDE. `dispatchRoot` re-renders the editor, which fires
      // `selectionchange` on a task of its own -- after this handler returns, and possibly before
      // the new level has hidden the text. A stale non-collapsed selection would re-open the float
      // in that gap. Collapsing it first makes that re-entry harmless whenever it lands, which is
      // the order `floating-toolbar.tsx` uses after it opens a comment.
      win.getSelection()?.removeAllRanges();
      hide();
      opts.openConversation(opened.handle);
    } catch (error) {
      opts.onRefusal(error instanceof Error ? error.message : String(error));
    }
  });

  suggest.addEventListener("click", () => {
    const editor = opts.editor();
    const at = editor?.selectionOffsets();
    if (!editor || !at || at.from === at.to) return;
    proposalRange = { from: anchorAt(editor.doc, at.from, "before"), to: anchorAt(editor.doc, at.to, "after") };
    field.value = materialize(editor.doc).slice(at.from, at.to);
    for (const item of [rule, ask, suggest]) item.hidden = true;
    field.hidden = false;
    field.focus();
    field.select();
    place();
  });
  field.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.isComposing) return;
    event.preventDefault();
    const editor = opts.editor();
    if (!editor || !proposalRange) return;
    try {
      const opened = buildSuggestion(editor.doc, editor.agent, opts.alloc,
        resolveAnchor(editor.doc, proposalRange.from), resolveAnchor(editor.doc, proposalRange.to), field.value);
      editor.dispatchRoot(opened.txn.ops);
      opts.onRefusal();
      win.getSelection()?.removeAllRanges();
      hide();
      opts.openConversation(opened.handle);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      opts.onRefusal(reason);
      refusal.textContent = reason;
      refusal.hidden = false;
      place();
    }
  });

  const place = (): void => {
    const editor = opts.editor();
    const selection = win.getSelection();
    const composing = editor?.isComposing() === true;
    const collapsed = selection === null || selection.rangeCount === 0 || selection.isCollapsed;
    const live = proposalRange !== null || linkOpen ? range : collapsed ? null : selection.getRangeAt(0);
    // Measured from the live Range every time rather than cached: the text can reflow under the
    // float (a peer's edit arriving, a resize) and a stale rect points at where the passage used
    // to be. A range with no box is also the signal that the text is gone or hidden -- the same
    // test `floating-toolbar.tsx`'s `liveAnchor` makes before it hides.
    if (live !== null && sameAsDismissed(live)) return;   // Escape dismissed exactly this selection
    if (live === null || !sameAsDismissed(live)) dismissed = null;
    const rect = live?.getBoundingClientRect();
    if (!floatShouldShow({
      collapsed: proposalRange === null && !linkOpen && collapsed,
      insideEditor: live !== null && inside(editorHost, live.commonAncestorContainer),
      editable: editorHost.isContentEditable,
      composing,
      measurable: !editorHost.hidden && !editorHost.inert && rect !== undefined && (rect.width > 0 || rect.height > 0),
    })) {
      hide();
      return;
    }
    range = live!.cloneRange();
    bar.hidden = false;
    paint();
    const placement = placeToolbar(rect!, bar.getBoundingClientRect(), {
      width: win.innerWidth || 1024,
      height: win.innerHeight || 768,
    });
    bar.style.left = `${placement.left}px`;
    bar.style.top = `${placement.top}px`;
  };

  /*
   * ESCAPE, ON THE DOCUMENT, AND THE HANDSHAKE IT HALF-OWNS.
   *
   * W9 says Escape dismisses exactly one layer, innermost first, and `bindDismissible` implements
   * that by listening on its own surface and stopping propagation. That mechanism cannot work
   * here: this float is position:fixed on document.body, so it is NOT an ancestor of the focused
   * editor and would never see a bubbling Escape. So it listens on the document, exactly as the
   * classic floating toolbar does -- and marks the event handled with preventDefault(), which is
   * the signal the level router bails on. Innermost-first is preserved; only the mechanism differs.
   *
   * IN THE CAPTURE PHASE, AND THAT IS LOAD-BEARING. Two listeners on the same target fire in
   * REGISTRATION order, and the router registers first -- it is set up at module load, while this
   * float is built later, when the editor mounts. In the bubble phase the router would therefore
   * see `defaultPrevented: false` and climb a level before this handler ever ran, closing the
   * float AND changing the level on one keypress, which is precisely what W9 forbids. Capture runs
   * before every bubble listener on the same target no matter who registered first, so ordering
   * stops depending on construction order. At Level 0 the defect is invisible -- `up()` returns
   * false there anyway -- so it would have surfaced first in Z2, on a level with a composer.
   */
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    if (proposalRange !== null) {
      plain();
      suggest.focus();
      const selection = win.getSelection();
      if (range !== null && selection !== null) {
        selection.removeAllRanges();
        selection.addRange(range);
      }
      place();
      event.preventDefault();
      return;
    }
    if (linkOpen) { closeLink(); event.preventDefault(); return; }
    const live = range ?? (win.getSelection()?.rangeCount ? win.getSelection()!.getRangeAt(0) : null);
    if (hide()) {
      dismissed = live === null ? null : {
        startContainer: live.startContainer, startOffset: live.startOffset,
        endContainer: live.endContainer, endOffset: live.endOffset,
      };
      event.preventDefault();
    }
  };

  const onSelectionChange = (): void => {
    // Never yank the float while the reader is inside it (a link prompt, a focused button).
    if (page.activeElement !== null && bar.contains(page.activeElement)) return;
    place();
  };
  const onPointerDown = (event: PointerEvent): void => {
    if (!bar.contains(event.target as Node)) hide();
  };

  const onMarkdownKeyDown = (event: KeyboardEvent): void => {
    if (event.defaultPrevented || !editorHost.isContentEditable || editorHost.inert || editorHost.hidden) return;
    try {
      handleMarkdownKeydown(event, {
        editor: () => opts.editor() ?? undefined,
        alloc: opts.alloc,
        composing: () => opts.editor()?.isComposing() === true,
        features: DOCUMENT_FEATURES,
      });
    } catch (error) {
      opts.onRefusal(error instanceof Error ? error.message : String(error));
    }
  };
  const detachShortcuts = bindToolbarShortcuts(editorHost, bar, place, () => opts.editor()?.isComposing() === true);
  editorHost.addEventListener("keydown", onMarkdownKeyDown);
  page.addEventListener("selectionchange", onSelectionChange);
  page.addEventListener("keydown", onKeyDown, true);
  page.addEventListener("pointerdown", onPointerDown, true);
  editorHost.addEventListener("compositionstart", place);
  editorHost.addEventListener("compositionend", place);
  win.addEventListener("resize", place);
  win.addEventListener("scroll", place, true);

  return {
    close: hide,
    isOpen: () => !bar.hidden,
    destroy: () => {
      detachShortcuts();
      page.removeEventListener("selectionchange", onSelectionChange);
      page.removeEventListener("keydown", onKeyDown, true);
      page.removeEventListener("pointerdown", onPointerDown, true);
      editorHost.removeEventListener("compositionstart", place);
      editorHost.removeEventListener("compositionend", place);
      win.removeEventListener("resize", place);
      win.removeEventListener("scroll", place, true);
      editorHost.removeEventListener("keydown", onMarkdownKeyDown);
      render(null, bar);
      bar.remove();
    },
  };
};

// The selection float: the entire writing chrome of this page.
//
// Shared document formatting and a comment icon for opening a conversation.

import type { PassageDoor } from "./door.ts";
import type { Editor } from "@zettel/editor";
import type { Allocator } from "@zettel/model";
import { buildComment } from "@zettel/marginalia";
import { h, render } from "preact";
import { bindToolbarShortcuts } from "../../shortcuts.ts";
import { DOCUMENT_FEATURES } from "../../surfaces.ts";
import { handleMarkdownKeydown, orderedList } from "../../input-rules-wiring.ts";
import { FloatingToolbar, placeToolbar, POPOVER_HOVER_DELAY_MS, POPOVER_LEAVE_GRACE_MS } from "../../floating-toolbar.tsx";

export interface SelectionFloat {
  /** True when the float was open and this call closed it. The Escape handshake reads this. */
  close(): boolean;
  isOpen(): boolean;
  destroy(): void;
}

export interface SelectionFloatOptions {
  readonly passageDoor?: PassageDoor;
  readonly editorHost: HTMLElement;
  readonly editor: () => Editor | null;
  readonly alloc: Allocator;
  /** Zoom to the conversation the comment icon just created. */
  readonly openConversation: (handle: string) => void;
  readonly onRefusal: (reason?: string) => void;
}

/**
 * Should the float be showing?
 *
 * Exported because these are the rules worth testing, and testing them through a live selection
 * is testing jsdom rather than the rule. Every clause is a separate reason:
 *
 * - a collapsed caret is not a selection -- there is nothing to embolden or comment on;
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
  bar.hidden = true; bar.inert = true;

  page.body.append(bar);

  let side: "above" | "below" = "above";
  let linkOpen = false;
  let linkPreview = false;
  let activeLink: HTMLAnchorElement | null = null;
  let dismissedLink: HTMLAnchorElement | null = null;
  let linkHideTimer: number | undefined;
  let linkShowTimer: number | undefined;
  let linkValue = "";
  let range: Range | null = null;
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
    win.clearTimeout(linkShowTimer);
    if (bar.hidden) return false;
    bar.hidden = true; bar.inert = true;
    opts.passageDoor?.setLinkContext(null, null);
    bar.querySelectorAll<HTMLDetailsElement>("details[open]").forEach(menu => { menu.open = false; });
    win.clearTimeout(linkHideTimer);
    range = null;
    linkOpen = false;
    linkPreview = false;
    activeLink = null;
    return true;
  };

  const passageLink = (link: HTMLAnchorElement | null): boolean =>
    link !== null && link.closest(".zoom-passage-links") !== null;
  const canPreview = (link: HTMLAnchorElement): boolean => !editorHost.hidden
    && (passageLink(link) ? editorHost.inert && !link.closest<HTMLElement>(".zoom-passage-links")!.hidden
      : !editorHost.inert && editorHost.isContentEditable);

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
  const closeLink = (): void => {
    if (linkPreview) {
      dismissedLink = activeLink;
      if (passageLink(activeLink) && bar.contains(page.activeElement)) activeLink!.focus({ preventScroll: true });
      hide(); return;
    }
    linkOpen = false; activeLink = null; restoreSelection(); place();
  };
  // The shared view owns every control; this page keeps its selection and Escape lifecycle.
  const paint = (): void => {
    render(h(FloatingToolbar, {
      readOnly: passageLink(activeLink),
      linkDetails: opts.passageDoor && !passageLink(activeLink) ? h("div", { className: "floating-link-details" }) : null,
      open: true, linkOpen, linkValue, linkPreview, linkHref: activeLink?.getAttribute("href") ?? null,
      placement: { left: 0, top: 0, side },
      features: DOCUMENT_FEATURES, active: marksNow(),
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
      onComment: () => startConversation(),
      onOpenLink: () => {
        if (passageLink(activeLink)) return;
        restoreSelection();
        linkPreview = false;
        linkValue = String(marksNow().link ?? "");
        linkOpen = true;
        place();
      },
      onCloseLink: closeLink,
      onLinkValue: value => { linkValue = value; },
      onApplyLink: () => { format(editor => editor.link(linkValue.trim() || null))(); closeLink(); },
      onRemoveLink: () => { format(editor => editor.link(null))(); closeLink(); },
    }), bar);
    opts.passageDoor?.setLinkContext(activeLink, linkPreview ? bar.querySelector(".floating-link-details") : null);
  };

  /*
   * THE COMMENT ACTION MINTS THE THREAD ITSELF.
   *
   * The margin's `comment(from, to)` is the established path, but it returns nothing -- it drops
   * the new handle into margin UI state -- and it lives in a module this page must not import.
   * `buildComment` is the builder underneath it and DOES return the handle, so this uses the same
   * policy without the margin, and gets back the address to zoom to.
   */
  const startConversation = (): void => {
    restoreSelection();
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
  };

  const place = (): void => {
    const editor = opts.editor();
    const selection = win.getSelection();
    const composing = editor?.isComposing() === true;
    const collapsed = selection === null || selection.rangeCount === 0 || selection.isCollapsed;
    const live = linkOpen || linkPreview ? range : collapsed ? null : selection.getRangeAt(0);
    // Measured from the live Range every time rather than cached: the text can reflow under the
    // float (a peer's edit arriving, a resize) and a stale rect points at where the passage used
    // to be. A range with no box is also the signal that the text is gone or hidden -- the same
    // test `floating-toolbar.tsx`'s `liveAnchor` makes before it hides.
    if (live !== null && sameAsDismissed(live)) return;   // Escape dismissed exactly this selection
    if (live === null || !sameAsDismissed(live)) dismissed = null;
    const readOnly = linkPreview && passageLink(activeLink);
    const rect = readOnly ? activeLink!.getBoundingClientRect() : live?.getBoundingClientRect();
    if (readOnly ? !activeLink!.isConnected || !canPreview(activeLink!) || !rect?.width || !rect.height : !floatShouldShow({
      collapsed: !linkOpen && !linkPreview && collapsed,
      insideEditor: live !== null && inside(editorHost, live.commonAncestorContainer),
      editable: editorHost.isContentEditable,
      composing,
      measurable: !editorHost.hidden && !editorHost.inert && rect !== undefined && (rect.width > 0 || rect.height > 0),
    })) {
      hide();
      return;
    }
    range = live?.cloneRange() ?? null;
    bar.hidden = false; bar.inert = false;
    paint();
    const placement = placeToolbar(rect!, bar.getBoundingClientRect(), {
      width: win.innerWidth || 1024,
      height: win.innerHeight || 768,
    });
    bar.style.left = `${placement.left}px`;
    bar.style.top = `${placement.top}px`;
    if (side !== placement.side) { side = placement.side; paint(); }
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
    if (linkOpen) { closeLink(); event.preventDefault(); return; }
    if (linkPreview) { closeLink(); event.preventDefault(); return; }
    const live = range ?? (win.getSelection()?.rangeCount ? win.getSelection()!.getRangeAt(0) : null);
    if (hide()) {
      dismissed = live === null ? null : {
        startContainer: live.startContainer, startOffset: live.startOffset,
        endContainer: live.endContainer, endOffset: live.endOffset,
      };
      event.preventDefault();
    }
  };

  const linkFrom = (node: EventTarget | null): HTMLAnchorElement | null => {
    const element = node instanceof Element ? node : node instanceof Node ? node.parentElement : null;
    const link = element?.closest<HTMLAnchorElement>("a") ?? null;
    return link !== null && (editorHost.contains(link) || passageLink(link)) ? link : null;
  };
  const caretLink = (): HTMLAnchorElement | null => {
    const selection = win.getSelection();
    return selection?.isCollapsed ? linkFrom(selection.anchorNode) : null;
  };
  const preview = (link: HTMLAnchorElement): void => {
    win.clearTimeout(linkShowTimer);
    if (linkOpen || !canPreview(link) || opts.editor()?.isComposing()) return;
    win.clearTimeout(linkHideTimer);
    activeLink = link;
    dismissed = null;
    linkPreview = true;
    linkValue = link.getAttribute("href") ?? "Link";
    range = page.createRange();
    range.selectNodeContents(link);
    place();
  };
  const deferLinkHide = (): void => {
    win.clearTimeout(linkHideTimer);
    linkHideTimer = win.setTimeout(() => {
      if (linkPreview && caretLink() !== activeLink && !bar.contains(page.activeElement) && page.activeElement !== activeLink) hide();
    }, POPOVER_LEAVE_GRACE_MS);
  };
  const onLinkOver = (event: MouseEvent): void => {
    if (event.buttons !== 0) return;
    const link = linkFrom(event.target);
    if (link !== null) {
      win.clearTimeout(linkHideTimer);
      win.clearTimeout(linkShowTimer);
      if (link === activeLink) return;
      linkShowTimer = win.setTimeout(() => { dismissedLink = null; preview(link); }, POPOVER_HOVER_DELAY_MS);
    }
  };
  const onLinkOut = (event: MouseEvent): void => {
    win.clearTimeout(linkShowTimer);
    if (linkFrom(event.target) !== null && linkFrom(event.relatedTarget) !== activeLink) deferLinkHide();
  };
  const onLinkClick = (event: MouseEvent): void => {
    const link = linkFrom(event.target);
    if (link === null || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || !canPreview(link)) return;
    event.preventDefault();
    dismissedLink = null;
    preview(link);
    if (passageLink(link) && event.detail === 0) bar.querySelector<HTMLElement>("a")?.focus({ preventScroll: true });
  };
  const onSelectionChange = (): void => {
    // WKWebView can change selection before pointerdown; preserve the hovered click target.
    if (linkPreview && bar.matches(":hover")) return;
    // Keep keyboard focus in the URL editor or its actions.
    if (page.activeElement !== null && bar.contains(page.activeElement)) return;
    if (linkPreview && passageLink(activeLink) && page.activeElement === activeLink) return;
    const link = caretLink();
    if (link !== null && link !== dismissedLink) { preview(link); return; }
    if (link === null) dismissedLink = null;
    if (linkPreview) hide();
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
  page.addEventListener("mouseover", onLinkOver);
  page.addEventListener("mouseout", onLinkOut);
  page.addEventListener("click", onLinkClick);
  bar.addEventListener("mouseenter", () => win.clearTimeout(linkHideTimer));
  bar.addEventListener("mouseleave", deferLinkHide);
  bar.addEventListener("focusin", () => win.clearTimeout(linkHideTimer));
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
      win.clearTimeout(linkShowTimer);
      win.clearTimeout(linkHideTimer);
      page.removeEventListener("mouseover", onLinkOver);
      page.removeEventListener("mouseout", onLinkOut);
      page.removeEventListener("click", onLinkClick);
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

// The selection float: the entire writing chrome of this page.
//
// Four items (1KJ-0, minus Suggest): bold, italic, link, a hairline, Ask. Suggest is omitted
// deliberately -- there is no suggestion-creation path in the browser at all, and a control wired
// to a refusal is a locked door. It arrives with cc/zoom-suggest.

import type { Editor } from "@zettel/editor";
import type { Allocator } from "@zettel/model";
import { buildComment } from "@zettel/marginalia";
import { placeToolbar } from "../../floating-toolbar.tsx";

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
  /** Zoom to the conversation Ask just created. */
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
 * - mid-composition the text is not settled, and an IME's own UI is already on screen.
 */
export const floatShouldShow = (state: {
  readonly collapsed: boolean;
  readonly insideEditor: boolean;
  readonly editable: boolean;
  readonly composing: boolean;
}): boolean =>
  !state.collapsed && state.insideEditor && state.editable && !state.composing;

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
  bar.setAttribute("role", "toolbar");
  bar.setAttribute("aria-label", "Selection tools");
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

  const bold = button("zoom-float-bold", "Bold", "B");
  const italic = button("zoom-float-italic", "Italic", "I");
  const link = button("zoom-float-link", "Link", "link");
  const rule = page.createElement("span");
  rule.className = "zoom-float-rule";
  const ask = button("zoom-float-ask", "Ask about this passage", "Ask");
  bar.append(bold, italic, link, rule, ask);
  page.body.append(bar);

  let range: Range | null = null;

  const hide = (): boolean => {
    if (bar.hidden) return false;
    bar.hidden = true;
    range = null;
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

  bold.addEventListener("click", command((editor) => editor.bold()));
  italic.addEventListener("click", command((editor) => editor.italic()));
  link.addEventListener("click", command((editor) => {
    const url = win.prompt("Link to:")?.trim();
    if (url === undefined) return;
    editor.link(url === "" ? null : url);
  }));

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
      hide();
      opts.openConversation(opened.handle);
    } catch (error) {
      opts.onRefusal(error instanceof Error ? error.message : String(error));
    }
  });

  const place = (): void => {
    const editor = opts.editor();
    const selection = win.getSelection();
    const composing = editor?.isComposing() === true;
    const collapsed = selection === null || selection.rangeCount === 0 || selection.isCollapsed;
    const live = collapsed ? null : selection.getRangeAt(0);
    if (!floatShouldShow({
      collapsed,
      insideEditor: live !== null && inside(editorHost, live.commonAncestorContainer),
      editable: editorHost.isContentEditable,
      composing,
    })) {
      hide();
      return;
    }
    range = live!.cloneRange();
    bar.hidden = false;
    // Measured from the live Range every time rather than a cached rect: the text can reflow
    // under the float (a peer's edit arriving, a window resize) and a stale rect points at where
    // the passage used to be.
    const rect = range.getBoundingClientRect();
    const placement = placeToolbar(rect, bar.getBoundingClientRect(), {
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
   */
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    if (hide()) event.preventDefault();
  };

  const onSelectionChange = (): void => {
    // Never yank the float while the reader is inside it (a link prompt, a focused button).
    if (page.activeElement !== null && bar.contains(page.activeElement)) return;
    place();
  };
  const onPointerDown = (event: PointerEvent): void => {
    if (!bar.contains(event.target as Node)) hide();
  };

  page.addEventListener("selectionchange", onSelectionChange);
  page.addEventListener("keydown", onKeyDown);
  page.addEventListener("pointerdown", onPointerDown, true);
  editorHost.addEventListener("compositionstart", place);
  editorHost.addEventListener("compositionend", place);
  win.addEventListener("resize", place);
  win.addEventListener("scroll", place, true);

  return {
    close: hide,
    isOpen: () => !bar.hidden,
    destroy: () => {
      page.removeEventListener("selectionchange", onSelectionChange);
      page.removeEventListener("keydown", onKeyDown);
      page.removeEventListener("pointerdown", onPointerDown, true);
      editorHost.removeEventListener("compositionstart", place);
      editorHost.removeEventListener("compositionend", place);
      win.removeEventListener("resize", place);
      win.removeEventListener("scroll", place, true);
      bar.remove();
    },
  };
};

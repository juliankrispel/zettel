// The composer is split at a narrow Seam: Preact owns its chrome, while this Adapter owns the
// opaque reply editor, selection/caret geometry, per-thread Docs, and surface registrations.
import type { Editor } from "@zettel/editor";
import type { ReplyInputBlock } from "@zettel/marginalia";
import { createAllocator, type Allocator, type Doc } from "@zettel/model";
import { h, render } from "preact";
import {
  ComposerView,
  type MentionMenuSnapshot,
  type MentionToken,
} from "./composer-view.tsx";
import { attachComposerLayout } from "./composer-layout.ts";
import { attachFloatingToolbar } from "./floating-toolbar.tsx";
import {
  matchingMentionSeats,
  menuPlacement,
  type MentionableSeat,
} from "./mention-menu.ts";
import type { MentionBriefOptions } from "./mention-brief.tsx";
import { matchShortcut } from "./shortcuts.ts";
import { replyBlocksAreEmpty, replyBlocksFromDoc, replyBlocksText } from "./reply-doc.ts";
import { createReplyEditor } from "./reply-editor.ts";
import { REPLY_FEATURES, registerSurface } from "./surfaces.ts";

export interface Composer {
  readonly el: HTMLElement;
  setThread(handle: string | null): void;
  blocksOf(handle: string): readonly ReplyInputBlock[];
  refreshMentions(): void;
  focus(): void;
  insertText(text: string): void;
  destroy(): void;
}

export type { MentionToken } from "./composer-view.tsx";

interface DraftState {
  editor: Editor;
  destroy: () => void;
}

const createDraft = (host: HTMLElement, onChange: () => void, alloc: Allocator, doc?: Doc): DraftState => {
  host.replaceChildren();
  const editor = createReplyEditor(host, doc, alloc);
  const stopCommits = editor.onCommit(onChange);
  const refreshSoon = (): void => { queueMicrotask(onChange); };
  host.addEventListener("beforeinput", refreshSoon);
  host.addEventListener("keydown", refreshSoon);
  return {
    editor,
    destroy: () => {
      stopCommits();
      host.removeEventListener("beforeinput", refreshSoon);
      host.removeEventListener("keydown", refreshSoon);
      editor.destroy();
    },
  };
};

const textOffsetOfSelection = (host: HTMLElement): number | null => {
  const selection = host.ownerDocument.defaultView?.getSelection();
  if (selection === undefined || selection === null || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (!host.contains(range.startContainer)) return null;
  const before = range.cloneRange();
  before.selectNodeContents(host);
  before.setEnd(range.startContainer, range.startOffset);
  return before.toString().length;
};

const selectTextOffsets = (host: HTMLElement, from: number, to: number): boolean => {
  const document = host.ownerDocument;
  const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
  let offset = 0;
  let start: { node: Text; offset: number } | null = null;
  let end: { node: Text; offset: number } | null = null;
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const textNode = node as Text;
    const next = offset + textNode.data.length;
    if (start === null && from >= offset && from <= next) start = { node: textNode, offset: from - offset };
    if (to >= offset && to <= next) {
      end = { node: textNode, offset: to - offset };
      break;
    }
    offset = next;
  }
  if (start === null || end === null) return false;
  const range = document.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  const selection = document.defaultView?.getSelection();
  if (selection === undefined || selection === null) return false;
  selection.removeAllRanges();
  selection.addRange(range);
  return true;
};

const activeEditorQuery = (host: HTMLElement): { at: number; query: string; caret: number } | null => {
  const caret = textOffsetOfSelection(host);
  if (caret === null) return null;
  const head = (host.textContent ?? "").slice(0, caret);
  const at = head.lastIndexOf("@");
  if (at < 0) return null;
  const query = head.slice(at + 1);
  if (/\s/.test(query)) return null;
  const previous = at === 0 ? undefined : head[at - 1];
  if (previous !== undefined && /[\p{L}\p{N}]/u.test(previous)) return null;
  return { at, query, caret };
};

const caretAnchorRect = (host: HTMLElement): DOMRect | null => {
  const selection = host.ownerDocument.defaultView?.getSelection();
  if (selection === undefined || selection === null || selection.rangeCount === 0
    || !selection.isCollapsed || !host.contains(selection.focusNode)) return null;
  const range = selection.getRangeAt(0).cloneRange();
  if (typeof range.getBoundingClientRect !== "function") return null;
  const collapsed = range.getBoundingClientRect();
  if (collapsed.width > 0 || collapsed.height > 0) return collapsed;
  if (!(selection.focusNode instanceof Text) || selection.focusOffset === 0) return null;
  const previous = host.ownerDocument.createRange();
  previous.setStart(selection.focusNode, selection.focusOffset - 1);
  previous.setEnd(selection.focusNode, selection.focusOffset);
  const box = previous.getBoundingClientRect();
  if (box.width === 0 && box.height === 0) return null;
  return {
    left: box.right, right: box.right, top: box.top, bottom: box.bottom,
    x: box.right, y: box.y, width: 0, height: box.height, toJSON: () => ({}),
  } as DOMRect;
};

export const mentionTokens = (text: string, seats: readonly string[]): readonly MentionToken[] => {
  const known = [...seats].sort((a, b) => b.length - a.length);
  const tokens: MentionToken[] = [];
  for (let index = 0; index < text.length; index++) {
    if (text[index] !== "@") continue;
    const previous = index === 0 ? undefined : text[index - 1];
    if (previous !== undefined && /[\p{L}\p{N}]/u.test(previous)) continue;
    const tail = text.slice(index + 1);
    const seat = known.find((candidate) => tail.startsWith(candidate)
      && (tail.length === candidate.length || /[\s.,;:!?)]/.test(tail[candidate.length]!)));
    if (seat !== undefined) {
      tokens.push({ token: `@${seat}`, seat });
      index += seat.length;
      continue;
    }
    const match = /^[^\s]+/.exec(tail);
    if (match !== null) {
      tokens.push({ token: `@${match[0]}`, seat: null });
      index += match[0].length;
    }
  }
  return tokens;
};

export const createComposer = (opts: {
  onSend(handle: string, blocks: readonly ReplyInputBlock[]): void | false;
  onUnavailable?(why: string): void;
  seats?: () => readonly MentionableSeat[];
  mentionableSeats?: () => readonly string[];
  /**
   * Where an unminted `@seat` gets its start brief. Read at paint time rather than captured,
   * because the record path arrives with `load()` and the composer is built at module scope.
   */
  brief?: () => MentionBriefOptions | undefined;
}): Composer => {
  const el = document.createElement("div");
  el.id = "pane-composer";
  el.className = "composer";

  let tokens: readonly MentionToken[] = [];
  let menu: MentionMenuSnapshot | null = null;
  let menuMatches: readonly MentionableSeat[] = [];
  let menuActive = 0;
  let sendNow = (): void => {};
  let copyStatus = "";
  let pickNow = (_seat: string): void => {};
  const paintChrome = (): void => render(h(ComposerView, {
    tokens,
    menu,
    onPickMention: (seat) => pickNow(seat),
    onSend: () => sendNow(),
    brief: opts.brief?.(),
    win: el.ownerDocument.defaultView ?? window,
    copyStatus,
    onCopied: (message) => { copyStatus = message; paintChrome(); },
  }), el);
  paintChrome();

  const editorHost = el.querySelector<HTMLElement>(".composer-input");
  if (editorHost === null) throw new Error("composer editor host did not mount");
  const composerLayout = attachComposerLayout(el, editorHost);
  const alloc = createAllocator(crypto.randomUUID(), 1);
  const drafts = new Map<string, Doc>();
  let current: string | null = null;
  let draft: DraftState;

  const closeMenu = (): void => {
    if (menu === null && menuMatches.length === 0) return;
    menu = null;
    menuMatches = [];
    menuActive = 0;
    paintChrome();
  };

  const refreshMentions = (): void => {
    tokens = mentionTokens(
      replyBlocksText(replyBlocksFromDoc(draft.editor.doc)),
      opts.mentionableSeats?.() ?? [],
    );
    paintChrome();
  };

  draft = createDraft(editorHost, refreshMentions, alloc);

  const pickMention = (seat: string): void => {
    const query = activeEditorQuery(editorHost);
    if (query === null || !selectTextOffsets(editorHost, query.at, query.caret)) {
      closeMenu();
      return;
    }
    draft.editor.type(`@${seat} `);
    refreshMentions();
    closeMenu();
    editorHost.focus();
  };
  pickNow = pickMention;

  const paintMenu = (): void => {
    menu = { matches: menuMatches, active: menuActive };
    paintChrome();
    const menuEl = el.querySelector<HTMLElement>(".mention-menu");
    if (menuEl === null) return;
    const fieldRect = editorHost.getBoundingClientRect();
    const composerRect = el.getBoundingClientRect();
    const anchor = caretAnchorRect(editorHost) ?? fieldRect;
    const menuRect = menuEl.getBoundingClientRect();
    const viewportHeight = editorHost.ownerDocument.defaultView?.innerHeight ?? 0;
    // FIT THE PANE, NOT THE WINDOW. This measured against `innerHeight`, but the menu lives inside
    // the pane's scroll box -- and when the pane is inset from the window (a shorter frame, a
    // narrower device) the two differ by hundreds of pixels. The menu was then sized and placed
    // for room the window had and the pane did not, so it hung past the pane's edge and was
    // clipped away: present in the DOM, invisible on screen. That is the whole of "the
    // autocomplete only works when the composer is at the top" -- near the top the two boxes
    // happen to agree, further down they do not.
    const paneEl = el.closest<HTMLElement>("#pane");
    const bounds = paneEl === null
      ? { top: 0, bottom: viewportHeight }
      : (() => {
        const rect = paneEl.getBoundingClientRect();
        const top = rect.top + paneEl.clientTop;
        return { top: Math.max(0, top), bottom: Math.min(viewportHeight, top + paneEl.clientHeight) };
      })();
    // menuPlacement is handed pane-relative coordinates and the pane's height as its "viewport",
    // so its above/below rule and its roomier-side fallback both reason about the box the menu is
    // actually confined to. No signature change: it already takes whatever frame it is given.
    const place = menuPlacement(
      anchor.top - bounds.top, anchor.bottom - bounds.top, menuRect.height, bounds.bottom - bounds.top,
    );
    const left = Math.min(
      Math.max(0, anchor.left - composerRect.left - 12),
      Math.max(0, composerRect.width - menuRect.width),
    );
    const available = place === "above" ? anchor.top - bounds.top - 4 : bounds.bottom - anchor.bottom - 4;
    menu = {
      matches: menuMatches,
      active: menuActive,
      layout: {
        below: place === "below",
        left,
        top: place === "below" ? anchor.bottom - composerRect.top + 4 : null,
        bottom: place === "above" ? composerRect.bottom - anchor.top + 4 : null,
        maxHeight: Math.max(0, Math.min(viewportHeight * 0.4, available)),
      },
    };
    paintChrome();

    // KEEP THE CHOSEN ROW ON SCREEN. The menu shrinks to the room the pane has, so with 24 seats
    // it scrolls -- and arrowing to a row below the fold (or wrapping to the last one) moved the
    // selection somewhere the reader could not see. Scrolled by hand rather than with
    // scrollIntoView, which walks ancestors and would drag the pane itself.
    const painted = el.querySelector<HTMLElement>(".mention-menu");
    const active = painted?.querySelector<HTMLElement>('[aria-selected="true"]') ?? null;
    if (painted !== null && active !== null) {
      const row = active.getBoundingClientRect();
      const box = painted.getBoundingClientRect();
      if (row.top < box.top) painted.scrollTop -= box.top - row.top;
      else if (row.bottom > box.bottom) painted.scrollTop += row.bottom - box.bottom;
    }
  };

  // A MENU OUTLIVES THE GEOMETRY IT WAS PLACED FOR. Its position and height are measured once, so
  // a window resize (or a rotate) left it sized for a pane that no longer exists -- off the edge,
  // or taller than the room it now has. Re-measure while it is open; `paintMenu` is idempotent.
  const relayoutMenu = (): void => { if (menu !== null) paintMenu(); };
  const menuView = el.ownerDocument.defaultView;
  menuView?.addEventListener("resize", relayoutMenu);

  const refreshMenu = (): void => {
    const query = activeEditorQuery(editorHost);
    if (query === null || opts.seats === undefined) {
      closeMenu();
      return;
    }
    menuMatches = matchingMentionSeats(opts.seats(), query.query);
    if (menuMatches.length === 0) {
      closeMenu();
      return;
    }
    if (menuActive >= menuMatches.length) menuActive = 0;
    paintMenu();
  };

  const handleMenuKey = (event: KeyboardEvent): boolean => {
    if (menuMatches.length === 0) return false;
    if (event.key === "Escape") {
      event.preventDefault();
      closeMenu();
      return true;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const delta = event.key === "ArrowDown" ? 1 : -1;
      menuActive = (menuActive + delta + menuMatches.length) % menuMatches.length;
      paintMenu();
      return true;
    }
    if (event.key === "Enter" || event.key === "Tab") {
      event.preventDefault();
      pickMention(menuMatches[menuActive]!.seat);
      return true;
    }
    return false;
  };

  const saveCurrent = (): void => {
    if (current !== null) drafts.set(current, draft.editor.doc);
  };

  const replaceDraft = (doc?: Doc): void => {
    closeMenu();
    draft.destroy();
    draft = createDraft(editorHost, refreshMentions, alloc, doc);
    refreshMentions();
  };

  const doSend = (): void => {
    if (current === null) return;
    const blocks = replyBlocksFromDoc(draft.editor.doc);
    if (replyBlocksAreEmpty(blocks)) return;
    if (opts.onSend(current, blocks) === false) {
      opts.onUnavailable?.("not connected yet — your reply is still here, try again in a moment");
      return;
    }
    drafts.delete(current);
    replaceDraft();
    const active = el.ownerDocument.activeElement;
    if (active instanceof HTMLElement && el.contains(active)) active.blur();
  };
  sendNow = doSend;

  const surfaceHandle = registerSurface({
    host: editorHost,
    editor: () => draft.editor,
    features: REPLY_FEATURES,
  });
  const detachToolbar = attachFloatingToolbar({
    alloc,
    host: editorHost,
    features: REPLY_FEATURES,
    surfaceId: surfaceHandle.id,
    editor: () => draft.editor,
    getSelection: () => draft.editor.selectionOffsets(),
    gap: 4,
  });

  const onKeyDown = (event: KeyboardEvent): void => {
    if (handleMenuKey(event)) return;
    if (event.isComposing || draft.editor.isComposing() || !matchShortcut("send", event)) return;
    event.preventDefault();
    doSend();
  };
  const onRefreshMenu = (): void => refreshMenu();
  const onBlur = (): void => closeMenu();
  editorHost.addEventListener("keydown", onKeyDown);
  editorHost.addEventListener("keyup", onRefreshMenu);
  editorHost.addEventListener("pointerup", onRefreshMenu);
  editorHost.addEventListener("blur", onBlur);

  return {
    el,
    setThread(handle) {
      if (handle === current) return;
      saveCurrent();
      current = handle;
      replaceDraft(handle === null ? undefined : drafts.get(handle));
    },
    blocksOf(handle) {
      const saved = drafts.get(handle);
      return handle === current
        ? replyBlocksFromDoc(draft.editor.doc)
        : saved === undefined ? [] : replyBlocksFromDoc(saved);
    },
    refreshMentions() {
      refreshMentions();
      refreshMenu();
    },
    focus() {
      editorHost.focus();
    },
    insertText(text) {
      draft.editor.type(text);
      refreshMentions();
    },
    destroy() {
      menuView?.removeEventListener("resize", relayoutMenu);
      editorHost.removeEventListener("keydown", onKeyDown);
      editorHost.removeEventListener("keyup", onRefreshMenu);
      editorHost.removeEventListener("pointerup", onRefreshMenu);
      editorHost.removeEventListener("blur", onBlur);
      composerLayout.destroy();
      detachToolbar();
      surfaceHandle.unregister();
      draft.destroy();
      render(null, el);
    },
  };
};

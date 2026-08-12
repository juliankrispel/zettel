// tools/newsprint/web/composer.ts
//
// The composer: draft-then-submit, built ONCE and never rebuilt. Row 15 shape (b).
//
// Why shape (b), not shape (a): on this project's OTHER surface (tools/homepage/web), on
// 2026-07-26, a render landed mid-compose and the node holding a half-typed draft was
// REPLACED -- the draft was simply gone. The owner considered restoring focus after a rebuild
// (shape (a)) and ruled it out: refocusing a fresh node does not bring back text that lived
// only in the node that got thrown away. Shape (b) -- never rebuild the subtree -- is the only
// shape that keeps the draft alive through a repaint, because the draft is never copied
// anywhere a repaint could fail to carry it forward.
//
// So: `createComposer` builds the editor host + send button EXACTLY ONCE, at construction, and
// returns the same `el`/host for the component's whole lifetime. `setThread` never rebuilds the
// composer shell for same-thread repaints. When the active thread actually changes, the current
// draft editor's Doc is saved in a per-thread map and a private draft editor is mounted over the
// new thread's saved Doc. "Only Send enters the record" is still the contract: the draft editor
// is local-only until Send reads structured blocks and calls `onSend`.
//
// `pane.ts` (Task 6) is this module's counterpart and its beneficiary: `renderPane` writes only
// into its own `#pane-body` child and never touches a sibling `#pane-composer` -- see that
// file's own doc comment. `createComposer` sets `el.id = "pane-composer"` so main.ts's static
// sibling (mounted once, beside `#pane-body`) is this exact element.
import { agentColor, type ReplyInputBlock } from "@zettel/marginalia";
import type { Editor } from "@zettel/editor";
import type { Doc } from "@zettel/model";
import { initialOf, menuPlacement, type MentionableSeat } from "./mention-menu.ts";
import { attachFloatingToolbar } from "./floating-toolbar.tsx";
import { REPLY_FEATURES, registerSurface } from "./surfaces.ts";
import { createReplyEditor } from "./reply-editor.ts";
import { attachComposerLayout } from "./composer-layout.ts";
import { replyBlocksAreEmpty, replyBlocksFromDoc, replyBlocksText } from "./reply-doc.ts";

export interface Composer {
  readonly el: HTMLElement;
  setThread(handle: string | null): void;
  blocksOf(handle: string): readonly ReplyInputBlock[];
  refreshMentions(): void;
  focus(): void;
  insertText(text: string): void;
  /** Detach the floating toolbar, leave the registry, and destroy the live draft editor. */
  destroy(): void;
}

export interface MentionToken {
  readonly token: string;
  readonly seat: string | null;
}

interface DraftState {
  editor: Editor;
  destroy: () => void;
}

const createDraft = (host: HTMLElement, onChange: () => void, doc?: Doc): DraftState => {
  host.replaceChildren();
  // Through `createReplyEditor`, never `createEditor` directly: a reply surface that has not
  // been told what it may BUILD is unconstructible, which is the only form of "don't forget the
  // other surface" that survives a fourth surface being written. See reply-editor.ts.
  const editor = createReplyEditor(host, doc);
  const refreshSoon = (): void => { queueMicrotask(onChange); };
  host.addEventListener("beforeinput", refreshSoon);
  host.addEventListener("keydown", refreshSoon);
  return {
    editor,
    destroy: () => {
      host.removeEventListener("beforeinput", refreshSoon);
      host.removeEventListener("keydown", refreshSoon);
      editor.destroy();
    },
  };
};

const textOffsetOfSelection = (host: HTMLElement): number | null => {
  const sel = host.ownerDocument.defaultView?.getSelection();
  if (!sel || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);
  if (!host.contains(range.startContainer)) return null;
  const before = range.cloneRange();
  before.selectNodeContents(host);
  before.setEnd(range.startContainer, range.startOffset);
  return before.toString().length;
};

const selectTextOffsets = (host: HTMLElement, from: number, to: number): boolean => {
  const doc = host.ownerDocument;
  const walker = doc.createTreeWalker(host, NodeFilter.SHOW_TEXT);
  let offset = 0;
  let start: { node: Text; offset: number } | null = null;
  let end: { node: Text; offset: number } | null = null;
  for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) {
    const textNode = n as Text;
    const next = offset + textNode.data.length;
    if (start === null && from >= offset && from <= next) start = { node: textNode, offset: from - offset };
    if (to >= offset && to <= next) { end = { node: textNode, offset: to - offset }; break; }
    offset = next;
  }
  if (start === null || end === null) return false;
  const range = doc.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  const sel = doc.defaultView?.getSelection();
  if (!sel) return false;
  sel.removeAllRanges();
  sel.addRange(range);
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
  const prev = at === 0 ? undefined : head[at - 1];
  if (prev !== undefined && /[\p{L}\p{N}]/u.test(prev)) return null;
  return { at, query, caret };
};

const caretAnchorRect = (host: HTMLElement): DOMRect | null => {
  const selection = host.ownerDocument.defaultView?.getSelection();
  if (!selection || selection.rangeCount === 0 || !selection.isCollapsed || !host.contains(selection.focusNode)) return null;
  const range = selection.getRangeAt(0).cloneRange();
  if (typeof range.getBoundingClientRect !== "function") return null;
  const collapsed = range.getBoundingClientRect();
  if (collapsed.width > 0 || collapsed.height > 0) return collapsed;

  // Blink commonly gives a collapsed range no box. The character immediately before it has a
  // real line box; its right edge is the same visual caret position.
  if (!(selection.focusNode instanceof Text) || selection.focusOffset === 0) return null;
  const previous = host.ownerDocument.createRange();
  previous.setStart(selection.focusNode, selection.focusOffset - 1);
  previous.setEnd(selection.focusNode, selection.focusOffset);
  const box = previous.getBoundingClientRect();
  if (box.width === 0 && box.height === 0) return null;
  return {
    left: box.right,
    right: box.right,
    top: box.top,
    bottom: box.bottom,
    x: box.right,
    y: box.y,
    width: 0,
    height: box.height,
    toJSON: () => ({}),
  } as DOMRect;
};

const seatTail = (seat: string): string => seat.split("/").at(-1) ?? seat;

const rankMatch = (seat: string, query: string): number | null => {
  if (query === "") return 0;
  const needle = query.toLowerCase();
  const full = seat.toLowerCase();
  const tail = seatTail(seat).toLowerCase();
  if (full.startsWith(needle)) return 0;
  if (tail.startsWith(needle)) return 1;
  if (full.includes(needle)) return 2;
  return null;
};

export const mentionTokens = (text: string, seats: readonly string[]): readonly MentionToken[] => {
  const known = [...seats].sort((a, b) => b.length - a.length);
  const out: MentionToken[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== "@") continue;
    const prev = i === 0 ? undefined : text[i - 1];
    if (prev !== undefined && /[\p{L}\p{N}]/u.test(prev)) continue;
    const tail = text.slice(i + 1);
    const seat = known.find((s) => tail.startsWith(s) && (tail.length === s.length || /[\s.,;:!?)]/.test(tail[s.length]!)));
    if (seat) {
      out.push({ token: `@${seat}`, seat });
      i += seat.length;
      continue;
    }
    const m = /^[^\s]+/.exec(tail);
    if (m) {
      out.push({ token: `@${m[0]}`, seat: null });
      i += m[0].length;
    }
  }
  return out;
};

export const createComposer = (opts: {
  /** Return false when the write door is unavailable; the draft must remain editable. */
  onSend(handle: string, blocks: readonly ReplyInputBlock[]): void | false;
  // Called when `onSend` declined. The draft was ALWAYS preserved on that path; what this adds
  // is that somebody is told. A button that does nothing and says nothing is indistinguishable
  // from a broken one, and the reader has no way to learn which.
  onUnavailable?(why: string): void;
  seats?: () => readonly MentionableSeat[];
  mentionableSeats?: () => readonly string[];
}): Composer => {
  const el = document.createElement("div");
  el.id = "pane-composer";
  el.className = "composer";

  // Built ONCE, here, and never again -- this is the whole shell gate. Nothing downstream of
  // this point ever calls `el.replaceChildren(...)`, `el.append(...)` a second time, or creates
  // a second tools/host/send set. The draft editor mounted inside `editorHost` is allowed to
  // change only when the active thread changes or a sent draft is cleared.
  const editorHost = document.createElement("div");
  editorHost.className = "composer-input";
  editorHost.setAttribute("aria-label", "Write a reply");
  editorHost.setAttribute("aria-placeholder", "Write a reply…");
  editorHost.dataset["placeholder"] = "Write a reply…";

  const send = document.createElement("button");
  send.type = "button";
  send.className = "composer-send";
  // Keep the shortcut visible at the point of action. Cmd is the conventional display
  // on this surface; the handler below also accepts Ctrl for non-macOS keyboards.
  send.textContent = "Reply \u2318\u21b5";
  send.setAttribute("aria-label", "Reply (Cmd or Ctrl+Enter)");
  send.title = "Reply (Cmd or Ctrl+Enter)";

  const preview = document.createElement("div");
  preview.className = "composer-mentions";
  preview.hidden = true;

  el.append(editorHost, preview, send);

  // The shell stays mounted for the composer's whole lifetime, so its focus expansion,
  // separator, and caret-visibility controller do too. Like the editor itself, this is wired
  // once rather than reattached on every thread switch.
  const composerLayout = attachComposerLayout(el, editorHost);

  // Per-thread drafts, keyed by handle. `current` is the thread the draft editor's live Doc
  // currently belongs to (or `null` before the first `setThread` call) -- NOT necessarily the
  // last key written to `drafts`, since the editor Doc can have changed by keystrokes
  // since the last `setThread` call without this map hearing about it. That is deliberate: no
  // keystroke is copied into `drafts` until the moment a `setThread` call is about to move the
  // editor to a different thread and needs somewhere honest to put the outgoing draft.
  const drafts = new Map<string, Doc>();
  let current: string | null = null;
  let draft: DraftState = createDraft(editorHost, () => refreshMentions());
  let menuEl: HTMLElement | null = null;
  let menuMatches: readonly MentionableSeat[] = [];
  let menuActive = 0;

  const refreshMentions = (): void => {
    const tokens = mentionTokens(replyBlocksText(replyBlocksFromDoc(draft.editor.doc)), opts.mentionableSeats?.() ?? []);
    preview.textContent = "";
    preview.hidden = tokens.length === 0;
    for (const t of tokens) {
      const chip = document.createElement("span");
      chip.className = t.seat ? "composer-mention minted" : "composer-mention plain";
      chip.textContent = t.token;
      if (t.seat) chip.style.setProperty("--agent-color", agentColor(t.seat));
      preview.appendChild(chip);
    }
  };

  const closeMenu = (): void => {
    menuEl?.remove();
    menuEl = null;
    menuMatches = [];
    menuActive = 0;
  };

  const pickMention = (seat: string): void => {
    const q = activeEditorQuery(editorHost);
    if (!q) { closeMenu(); return; }
    if (!selectTextOffsets(editorHost, q.at, q.caret)) { closeMenu(); return; }
    draft.editor.type(`@${seat} `);
    refreshMentions();
    closeMenu();
    editorHost.focus();
  };

  const paintMenu = (): void => {
    if (!menuEl) {
      menuEl = editorHost.ownerDocument.createElement("div");
      menuEl.className = "mention-menu";
      menuEl.setAttribute("role", "listbox");
      menuEl.setAttribute("aria-label", "mention seats");
      el.appendChild(menuEl);
    }
    menuEl.textContent = "";
    menuMatches.forEach((s, i) => {
      const b = editorHost.ownerDocument.createElement("button");
      b.type = "button";
      b.className = [i === menuActive ? "active" : "", "present"].filter(Boolean).join(" ");
      b.setAttribute("role", "option");
      b.setAttribute("aria-selected", String(i === menuActive));
      const mono = editorHost.ownerDocument.createElement("span");
      mono.className = "monogram";
      mono.textContent = initialOf(s.seat);
      mono.style.setProperty("--agent-color", agentColor(s.seat));
      const name = editorHost.ownerDocument.createElement("span");
      name.className = "name";
      name.textContent = s.seat;
      b.append(mono, name);
      b.setAttribute("aria-label", `${s.seat} - here now`);
      b.onmousedown = (event) => { event.preventDefault(); };
      b.onclick = () => pickMention(s.seat);
      menuEl!.appendChild(b);
    });
    const fieldRect = editorHost.getBoundingClientRect();
    const composerRect = el.getBoundingClientRect();
    const anchor = caretAnchorRect(editorHost) ?? fieldRect;
    const menuRect = menuEl.getBoundingClientRect();
    const menuHeight = menuRect.height;
    const viewportHeight = editorHost.ownerDocument.defaultView?.innerHeight ?? 0;
    const place = menuPlacement(anchor.top, anchor.bottom, menuHeight, viewportHeight);
    menuEl.classList.toggle("below", place === "below");
    const left = Math.min(
      Math.max(0, anchor.left - composerRect.left - 12),
      Math.max(0, composerRect.width - menuRect.width),
    );
    menuEl.style.left = `${left}px`;
    menuEl.style.right = "auto";
    if (place === "above") {
      menuEl.style.top = "auto";
      menuEl.style.bottom = `${composerRect.bottom - anchor.top + 4}px`;
    } else {
      menuEl.style.top = `${anchor.bottom - composerRect.top + 4}px`;
      menuEl.style.bottom = "auto";
    }
    const available = place === "above"
      ? anchor.top - 4
      : viewportHeight - anchor.bottom - 4;
    menuEl.style.maxHeight = `${Math.max(0, Math.min(viewportHeight * 0.4, available))}px`;
  };

  const refreshMenu = (): void => {
    const q = activeEditorQuery(editorHost);
    if (!q || !opts.seats) { closeMenu(); return; }
    menuMatches = opts.seats()
      .map((s) => ({ seat: s, rank: rankMatch(s.seat, q.query) }))
      .filter((s): s is { seat: MentionableSeat; rank: number } => s.rank !== null)
      .sort((a, b) => a.rank - b.rank || a.seat.seat.localeCompare(b.seat.seat))
      .map((s) => s.seat);
    if (menuMatches.length === 0) { closeMenu(); return; }
    if (menuActive >= menuMatches.length) menuActive = 0;
    paintMenu();
  };

  const handleMenuKey = (e: KeyboardEvent): boolean => {
    if (!menuEl || menuMatches.length === 0) return false;
    if (e.key === "Escape") { e.preventDefault(); closeMenu(); return true; }
    if (e.key === "ArrowDown") { e.preventDefault(); menuActive = (menuActive + 1) % menuMatches.length; paintMenu(); return true; }
    if (e.key === "ArrowUp") { e.preventDefault(); menuActive = (menuActive - 1 + menuMatches.length) % menuMatches.length; paintMenu(); return true; }
    if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); pickMention(menuMatches[menuActive]!.seat); return true; }
    return false;
  };

  const saveCurrent = (): void => {
    if (current !== null) drafts.set(current, draft.editor.doc);
  };

  const replaceDraft = (doc?: Doc): void => {
    closeMenu();
    draft.destroy();
    draft = createDraft(editorHost, () => refreshMentions(), doc);
    // NOTHING is re-attached or re-registered here, and that is the design rather than an
    // omission: the toolbar and the registry entry both reach the draft through getters, so
    // they survive this swap untouched. Re-attaching per draft (with or without teardown) is
    // what the leak gate in composer.test.ts catches -- 8 switches produced 10 shells.
    refreshMentions();
  };

  const doSend = (): void => {
    if (current === null) return;
    const blocks = replyBlocksFromDoc(draft.editor.doc);
    if (replyBlocksAreEmpty(blocks)) return; // an empty (or whitespace-only) draft sends nothing
    if (opts.onSend(current, blocks) === false) {
      // The draft stays -- it always did. The refusal is the new part.
      opts.onUnavailable?.("not connected yet — your reply is still here, try again in a moment");
      return;
    }
    drafts.delete(current);
    replaceDraft();
    refreshMentions();
    // Sending completes this editing turn. Yield focus so the expanded editor contracts while
    // the newly materialised `.turn` takes its place above it; beginning another reply is then
    // an explicit return to the quiet Reply door. Blur whichever composer control owns focus --
    // Cmd/Ctrl+Enter leaves it on the host, while keyboard activation may leave it on Send.
    const active = el.ownerDocument.activeElement;
    if (active instanceof HTMLElement && el.contains(active)) active.blur();
  };

  // Keep the field focused through a pointer activation. On platforms where buttons do not
  // take focus on mousedown there is otherwise a brief <body> focus gap: the editing-only
  // action hides before `click` arrives, so the click never sends. Keyboard focus can still
  // reach the button normally via Tab.
  send.addEventListener("mousedown", (event) => { event.preventDefault(); });
  send.addEventListener("click", () => doSend());

  // ONE registration for the composer's whole life, and one toolbar. Both close over the LIVE
  // `draft` through getters rather than capturing an Editor, which is what makes them survive
  // `replaceDraft` -- and, just as importantly, what stops a thread switch from needing to
  // re-register anything. Nothing re-attached is nothing leaked; the leak gate in
  // composer.test.ts holds this shape to 8 switches.
  const surfaceHandle = registerSurface({
    host: editorHost,
    editor: () => draft.editor,
    features: REPLY_FEATURES,
  });

  // The reply's tools float, exactly like the document's -- there is no static row any more.
  // `surfaceId` is what keeps a chord alive while the link form holds focus (surfaces.ts's
  // SURFACE_ATTR); without it the shell is an unattributable sibling of the host.
  const detachToolbar = attachFloatingToolbar({
    host: editorHost,
    features: REPLY_FEATURES,
    surfaceId: surfaceHandle.id,
    editor: () => draft.editor,
    getSelection: () => draft.editor.selectionOffsets(),
    gap: 4,
  });

  // Enter belongs to the mounted editor now. Cmd/Ctrl+Enter keeps a keyboard send path without
  // stealing paragraph creation from the draft.
  editorHost.addEventListener("keydown", (e) => {
    if (handleMenuKey(e)) return;
    if (e.key !== "Enter" || (!e.metaKey && !e.ctrlKey)) return;
    e.preventDefault();
    doSend();
  });
  editorHost.addEventListener("keyup", () => refreshMenu());
  editorHost.addEventListener("pointerup", () => refreshMenu());
  editorHost.addEventListener("blur", () => closeMenu());

  return {
    el,

    setThread(handle) {
      // A repaint with the SAME thread (main.ts's `paintPane` on every doc change while the
      // Study pane stays open) must do NOTHING -- not even refresh mentions. Mention inputs
      // (roster, record authors, which thread is open) did not change; touching the draft editor
      // or calling `mentionableSeats()` would be wasted work on the keypress paint path.
      if (handle === current) return;

      // Save the OUTGOING thread's draft as the editor's CURRENT doc -- a keystroke typed since
      // the previous `setThread` call must not be lost when the reader switches threads.
      saveCurrent();
      current = handle;

      replaceDraft(handle === null ? undefined : drafts.get(handle));
    },

    blocksOf(handle) {
      const saved = drafts.get(handle);
      return handle === current
        ? replyBlocksFromDoc(draft.editor.doc)
        : (saved === undefined ? [] : replyBlocksFromDoc(saved));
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

    // Both teardowns, together. `attachFloatingToolbar` appends a shell to the host's parent
    // and registers four document/window listeners; the registry entry outlives the editor it
    // points at. Neither is reachable from `el.remove()`.
    destroy() {
      closeMenu();
      composerLayout.destroy();
      detachToolbar();
      surfaceHandle.unregister();
      draft.destroy();
    },
  };
};

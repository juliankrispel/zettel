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
// So: `createComposer` builds the textarea + send button EXACTLY ONCE, at construction, and
// returns the same `el`/`textarea` for the component's whole lifetime. `setThread` never calls
// `replaceChildren` (or any other DOM-recreating call) on `el` -- it only ever swaps
// `textarea.value`, saving the outgoing thread's live value into a `Map<string, string>` keyed
// by handle first. The draft lives in the DOM node and NOWHERE else: there is no shadow copy
// kept in sync on every keystroke, so there is nothing for a caller to read except by way of
// this same node. "Only Send enters the record" is the whole contract -- `onSend` fires once,
// with the trimmed text, and no keystroke of a draft is ever written anywhere before that.
//
// `pane.ts` (Task 6) is this module's counterpart and its beneficiary: `renderPane` writes only
// into its own `#pane-body` child and never touches a sibling `#pane-composer` -- see that
// file's own doc comment. `createComposer` sets `el.id = "pane-composer"` so main.ts's static
// sibling (mounted once, beside `#pane-body`) is this exact element.
import { agentColor } from "@zettel/marginalia";
import { attachMentionMenu, type MentionableSeat, type MentionMenu } from "./mention-menu.ts";

export interface Composer {
  readonly el: HTMLElement;
  setThread(handle: string | null): void;
  draftOf(handle: string): string;
  refreshMentions(): void;
  focus(): void;
}

export interface MentionToken {
  readonly token: string;
  readonly seat: string | null;
}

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
  onSend(handle: string, text: string): void;
  seats?: () => readonly MentionableSeat[];
  mentionableSeats?: () => readonly string[];
}): Composer => {
  const el = document.createElement("div");
  el.id = "pane-composer";
  el.className = "composer";

  // Built ONCE, here, and never again -- this is the whole gate. Nothing downstream of this
  // point ever calls `el.replaceChildren(...)`, `el.append(...)` a second time, or otherwise
  // creates a new textarea/button; every later interaction mutates THESE two nodes in place.
  const textarea = document.createElement("textarea");
  textarea.className = "composer-input";
  textarea.rows = 3;
  textarea.setAttribute("aria-label", "reply");

  const send = document.createElement("button");
  send.type = "button";
  send.className = "composer-send";
  send.textContent = "Send";

  const preview = document.createElement("div");
  preview.className = "composer-mentions";
  preview.hidden = true;

  el.append(textarea, preview, send);
  const menu: MentionMenu | null = opts.seats ? attachMentionMenu(textarea, el, opts.seats) : null;

  // Per-thread drafts, keyed by handle. `current` is the thread the textarea's live value
  // currently belongs to (or `null` before the first `setThread` call) -- NOT necessarily the
  // last key written to `drafts`, since the textarea's value can have changed by keystrokes
  // since the last `setThread` call without this map hearing about it. That is deliberate: no
  // keystroke is copied into `drafts` until the moment a `setThread` call is about to move the
  // textarea to a different thread (or `focus()`/`draftOf` need a value for a thread that is
  // NOT the live one) and needs somewhere honest to put the outgoing text.
  const drafts = new Map<string, string>();
  let current: string | null = null;

  const refreshMentions = (): void => {
    const tokens = mentionTokens(textarea.value, opts.mentionableSeats?.() ?? []);
    preview.textContent = "";
    preview.hidden = tokens.length === 0;
    for (const t of tokens) {
      const chip = document.createElement("span");
      chip.className = t.seat ? "composer-mention minted" : "composer-mention plain";
      chip.textContent = t.token;
      if (t.seat) chip.style.color = agentColor(t.seat);
      preview.appendChild(chip);
    }
  };

  const doSend = (): void => {
    if (current === null) return;
    const text = textarea.value.trim();
    if (text === "") return; // an empty (or whitespace-only) draft sends nothing
    opts.onSend(current, text);
    textarea.value = "";
    drafts.set(current, "");
    refreshMentions();
    textarea.focus();
  };

  send.addEventListener("click", () => doSend());
  textarea.addEventListener("input", refreshMentions);

  // Enter sends; Shift+Enter makes a newline (the textarea's own default, left alone).
  textarea.addEventListener("keydown", (e) => {
    if (menu?.handleKey(e)) return;
    if (e.key !== "Enter" || e.shiftKey) return;
    e.preventDefault();
    doSend();
  });

  return {
    el,

    setThread(handle) {
      // A repaint with the SAME thread (main.ts's `paintPane` on every doc change while the
      // Study pane stays open) must do NOTHING -- not even refresh mentions. Mention inputs
      // (roster, record authors, which thread is open) did not change; touching the textarea
      // or calling `mentionableSeats()` would be wasted work on the keypress paint path.
      if (handle === current) return;

      // Save the OUTGOING thread's draft as the textarea's CURRENT value (not whatever was
      // last saved for it) -- a keystroke typed since the previous `setThread` call must not be
      // lost when the reader switches threads.
      if (current !== null) drafts.set(current, textarea.value);
      current = handle;

      // Caret state is read BEFORE the value is overwritten below, and restored only when the
      // node already held focus -- a repaint that finds the composer unfocused has no caret to
      // preserve, and forcing one in would itself be a small version of the bug this guards
      // against (stealing focus nobody asked for).
      const hadFocus = document.activeElement === textarea;
      const start = textarea.selectionStart ?? 0;
      const end = textarea.selectionEnd ?? 0;

      textarea.value = handle === null ? "" : (drafts.get(handle) ?? "");
      refreshMentions();
      menu?.refresh();

      if (hadFocus) {
        textarea.focus();
        const max = textarea.value.length;
        textarea.setSelectionRange(Math.min(start, max), Math.min(end, max));
      }
    },

    draftOf(handle) {
      return handle === current ? textarea.value : (drafts.get(handle) ?? "");
    },

    refreshMentions() {
      refreshMentions();
      menu?.refresh();
    },

    focus() {
      textarea.focus();
    },
  };
};

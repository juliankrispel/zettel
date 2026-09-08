// The composer: one field, one owed label, nothing else.
//
// WHY A PLAIN <textarea>, NOT `web/composer.ts`'s RICH COMPOSER. That module (382 lines) pairs
// Preact chrome (`composer-view.tsx`) with `reply-editor.ts`'s opaque rich editor,
// `composer-layout.ts`'s geometry, `mention-menu.ts`'s `@`-autocomplete dropdown, and
// `floating-toolbar.tsx` for its own formatting bar. Board 1PH-0 shows one field and one label.
// Reusing it would drag in Preact chrome, a block vocabulary, and a grant-flow this slice
// explicitly does not build.
//
// AND THE FENCE WOULD NOT CATCH IT. `fence.test.ts`'s floating-toolbar rule pins `select.ts` to
// exactly one imported name and then greps every OTHER file for `/floating-toolbar/` -- but that
// loop is filtered to `f.includes("/.shell/zoom/")`, so it only ever reads zoom's own modules.
// `web/composer.ts` lives outside that directory, and its `import { attachFloatingToolbar }`
// sits in a file the loop never opens; the `FORBIDDEN` list is name-equality over the walked
// graph and lists neither. An indirect edge from a zoom module into the classic toolbar would
// land SILENTLY today -- which is why Task 3's added pin is load-bearing rather than decorative.

import type { Editor } from "@zettel/editor";
import type { Allocator, Doc } from "@zettel/model";
import { buildReplyRich, seatsInDoc } from "@zettel/marginalia";
import { blocksFromText, composerOwed } from "./compose.ts";

export interface Composer {
  setThread(handle: string | null, doc: Doc, timeOf: (replyHandle: string) => number | undefined): void;
  destroy(): void;
}

export interface ComposerOptions {
  readonly host: HTMLElement;
  readonly editor: () => Editor | null;
  readonly alloc: Allocator;
  readonly self: string;
  readonly onRefusal: (reason?: string) => void;
  readonly onSent?: () => void;
}

export const mountComposer = (opts: ComposerOptions): Composer => {
  const { host } = opts;
  const doc = host.ownerDocument;

  const row = doc.createElement("div");
  row.className = "zoom-composer";
  const input = doc.createElement("textarea");
  input.className = "zoom-composer-input";
  input.rows = 1;
  input.placeholder = "Reply…";
  input.setAttribute("aria-label", "Reply to this conversation");
  const owed = doc.createElement("span");
  owed.className = "zoom-composer-owed";
  owed.hidden = true;
  row.append(input, owed);
  host.append(row);
  host.hidden = true;

  let handle: string | null = null;
  const drafts = new Map<string, string>();

  // SEATS COME FROM `seatsInDoc`, NOT `seatsFromEnvelopes`, AND ONLY AT SEND TIME.
  // `seatsFromEnvelopes` is O(1) per txn and is the right choice on a HOT path -- the classic
  // surface recomputes the mentionable set on every keystroke for live autocomplete. This
  // composer has no autocomplete, so it calls `seatsInDoc` exactly once, when Enter is pressed:
  // a cold, rare call is what that function's own doc comment says it is for.
  const send = (): void => {
    const ed = opts.editor();
    if (ed === null || handle === null) return;
    const draft = input.value;
    if (draft.trim() === "") return;
    try {
      const blocks = blocksFromText(draft, seatsInDoc(ed.doc));
      const txn = buildReplyRich(ed.doc, ed.agent, opts.alloc, handle, blocks);
      ed.dispatchRoot(txn.ops);
      opts.onRefusal();
      drafts.delete(handle);
      input.value = "";
      opts.onSent?.();
    } catch (error) {
      opts.onRefusal(error instanceof Error ? error.message : String(error));
    }
  };

  // THE ESCAPE HANDSHAKE, PRECISELY. Three parties see Escape on this page, and they do not sit
  // in one ordering.
  //
  // Against `main.ts`'s ROUTER the composer wins by tree position and nothing else is needed: the
  // router listens on `document` in the BUBBLE phase, bubbling runs target-to-root, so this
  // bubble-phase listener on the textarea fires first and calls `preventDefault()` before the
  // event reaches `document` -- regardless of registration order.
  //
  // Against `select.ts`'s FLOAT the composer does NOT win. That listener is on `document` in the
  // CAPTURE phase (`select.ts:212`), and capture runs root-to-target -- so `document` sees the
  // key BEFORE the textarea does, whatever the textarea has attached. If the float consumed
  // Escape there it would take it out from under a focused composer, and no listener added here
  // could prevent that.
  //
  // It does not, and the reason is BEHAVIOURAL, not structural: `onKeyDown` returns early unless
  // the float was genuinely open (`select.ts:198-199` -- `hide()` reports `true` only when it
  // actually closed an open float), and the float cannot be open at Level 2, because it opens
  // only on a measurable selection inside the editor, which is hidden above Level 0. That is an
  // invariant rather than a guarantee, so the browser gate must PROVE it, not assume it: a unit
  // test in jsdom would only agree with whichever ordering the test itself set up.
  //
  // First Escape blurs the textarea (a free, lossless dismissal -- the draft stays in `drafts`
  // regardless of focus); a second Escape, with the composer no longer focused, reaches the
  // router unimpeded and climbs a level exactly as it does today.
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "Enter" && !event.shiftKey && !event.metaKey && !event.ctrlKey
      && !event.altKey && !event.isComposing) {
      event.preventDefault();
      send();
      return;
    }
    if (event.key === "Escape" && !event.defaultPrevented && !event.isComposing) {
      event.preventDefault();
      input.blur();
    }
  };
  input.addEventListener("keydown", onKeyDown);

  return {
    setThread: (nextHandle, currentDoc, timeOf) => {
      if (nextHandle !== handle) {
        // A THREAD CHANGE, NOT A PEER'S COMMIT. Every commit repaints (main.ts's onCommit chain),
        // which calls setThread with the SAME handle -- only here, on an actual switch, may the
        // textarea's live value change. Touching it on every call would clobber the caret mid-
        // keystroke whenever a peer's reply lands while this seat is composing.
        if (handle !== null) drafts.set(handle, input.value);
        handle = nextHandle;
        host.hidden = handle === null;
        if (handle !== null) {
          input.value = drafts.get(handle) ?? "";
          input.setSelectionRange(input.value.length, input.value.length);
        }
      }
      if (handle === null) return;
      // Recomputed on every call, thread change or not: a peer's reply landing right now may be
      // the one that first names this seat, and the label must catch up without a refocus.
      //
      // THE REST STATE MUST NEVER SIGNAL A DRAFT EXISTS. `owed`'s visibility is driven ONLY by
      // `composerOwed` -- never by whether `input.value` is non-empty. A draft's presence is
      // visible only as the field's literal contents, never as a badge, dot, or
      // `--obligation`-styled treatment (W9 clause 3).
      const state = composerOwed(currentDoc, opts.self, handle, timeOf);
      owed.hidden = state === null;
      if (state !== null) {
        owed.textContent = "● waiting on you";
        owed.title = state.reason;
        owed.setAttribute("aria-label", state.reason);
      }
    },
    destroy: () => {
      input.removeEventListener("keydown", onKeyDown);
      host.replaceChildren();
    },
  };
};

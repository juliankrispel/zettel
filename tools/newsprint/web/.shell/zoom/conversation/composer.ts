// The composer: one field, and nothing else.
//
// THE OWED LABEL LEFT THIS FILE (board 2B8-0). "● waiting on you" used to sit at this row's
// right-hand end; it is now the left-hand end of `conversation/foot.ts`'s row, beside the Resolve
// that answers it, with its reason spelled out instead of hidden in a `title`. Resolving is not a
// way of writing, so the act does not belong in the field -- and neither does the sentence that
// explains why you might.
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
import type { Allocator } from "@zettel/model";
import { buildReplyRich, seatsInDoc } from "@zettel/marginalia";
import { blocksFromText } from "./compose.ts";

/**
 * WHAT THIS COMPOSER ANSWERS. At Level 2 that is the thread ("Reply…"); at Level 3 it is a
 * person's turn inside it, and board 22W-0 rules the field must say so: "The composer names who
 * you are answering ('Reply to archivist…') because the head is a person's turn, not a passage."
 *
 * `replyTo` is what makes the reply a BRANCH member rather than another top-level turn --
 * `buildReplyRich`'s sixth argument, which Z2b deliberately omitted because there was no level to
 * send from. Nothing here mentions anyone: board 22W-0's "sending here never mentions anyone by
 * itself" is a fact about this file having no mention machinery at all, not a rule it enforces.
 */
export interface ComposerTarget {
  readonly thread: string;
  /** The turn being answered, or null at Level 2 where the thread itself is the target. */
  readonly replyTo: string | null;
  /** That turn's printed name ("archivist"), or null at Level 2. */
  readonly answering: string | null;
}

export interface Composer {
  /**
   * WHAT THIS FIELD ANSWERS, AND NOTHING ABOUT WHAT IS OWED.
   *
   * Was `setThread(target, doc, timeOf)` -- the extra two arguments existed solely to feed the
   * "● waiting on you" label this row used to carry at its right-hand end. That label moved to
   * `conversation/foot.ts` (board 2B8-0), on the row that also carries Resolve, so the composer
   * no longer reads the Doc at all outside `send()`. Keeping the parameters and ignoring them
   * would say the field still derives something from the record, which it does not.
   */
  setThread(target: ComposerTarget | null): void;
  /**
   * Put the caret in the field.
   *
   * `Reply` on a turn (board 2B8-0) targets this composer at that turn, and a target the reader
   * then has to go and click into is half a gesture. The method exists rather than a
   * `querySelector` from the call site because what "the field" is belongs to this module -- a
   * rich composer replaces the textarea and this stays true.
   */
  focus(): void;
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
  row.append(input);
  host.append(row);
  host.hidden = true;

  let target: ComposerTarget | null = null;
  // KEYED BY THE WHOLE TARGET, NOT BY THE THREAD. A draft written at Level 3 answers one person's
  // turn; the same thread's Level 2 field answers everybody. Keying on the thread alone would
  // carry a half-typed branch reply up a level and send it to the wrong place.
  const keyOf = (of: ComposerTarget): string => `${of.thread}\n${of.replyTo ?? ""}`;
  const drafts = new Map<string, string>();

  // SEATS COME FROM `seatsInDoc`, NOT `seatsFromEnvelopes`, AND ONLY AT SEND TIME.
  // `seatsFromEnvelopes` is O(1) per txn and is the right choice on a HOT path -- the classic
  // surface recomputes the mentionable set on every keystroke for live autocomplete. This
  // composer has no autocomplete, so it calls `seatsInDoc` exactly once, when Enter is pressed:
  // a cold, rare call is what that function's own doc comment says it is for.
  const send = (): void => {
    const ed = opts.editor();
    if (ed === null || target === null) return;
    const draft = input.value;
    if (draft.trim() === "") return;
    try {
      const blocks = blocksFromText(draft, seatsInDoc(ed.doc));
      // THE SIXTH ARGUMENT IS THE WHOLE OF LEVEL 3's WRITE. `buildReplyRich(doc, agent, alloc,
      // thread, paras, replyTo?)` refuses whole-write when `replyTo` names anything that is not a
      // reply boundary this thread has ever held (comments.ts:596), so a stale handle arrives as a
      // refusal in `opts.onRefusal`, never as a dangling reference in the record.
      const txn = buildReplyRich(
        ed.doc, ed.agent, opts.alloc, target.thread, blocks, target.replyTo ?? undefined,
      );
      ed.dispatchRoot(txn.ops);
      opts.onRefusal();
      drafts.delete(keyOf(target));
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
    setThread: (next) => {
      const before = target === null ? null : keyOf(target);
      const after = next === null ? null : keyOf(next);
      if (after !== before) {
        // A TARGET CHANGE, NOT A PEER'S COMMIT. Every commit repaints (main.ts's onCommit chain),
        // which calls setThread with the SAME target -- only here, on an actual switch, may the
        // textarea's live value change. Touching it on every call would clobber the caret mid-
        // keystroke whenever a peer's reply lands while this seat is composing. Compared by KEY,
        // not by object identity: every repaint builds a fresh target object with the same fields.
        if (before !== null) drafts.set(before, input.value);
        target = next;
        host.hidden = target === null;
        if (target !== null) {
          input.value = drafts.get(after!) ?? "";
          input.setSelectionRange(input.value.length, input.value.length);
        }
      } else {
        // Same target, but the ANSWERING NAME can still change under it: a retraction of the turn
        // being answered, or the very first paint after a handle-only target was built. Keeping the
        // latest object rather than the one from the previous call is what keeps the placeholder
        // and the send in step without touching the field.
        target = next;
      }
      if (target === null) return;
      // Board 22W-0: the composer names who you are answering, because the head is a person's
      // turn. At Level 2 there is no person to name and it says "Reply…" exactly as it always has.
      const label = target.answering === null ? "Reply…" : `Reply to ${target.answering}…`;
      input.placeholder = label;
      input.setAttribute(
        "aria-label",
        target.answering === null ? "Reply to this conversation" : `Reply to ${target.answering}`,
      );
    },
    focus: () => input.focus(),
    destroy: () => {
      input.removeEventListener("keydown", onKeyDown);
      host.replaceChildren();
    },
  };
};

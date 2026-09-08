// Mounts the conversation page: a named thread's passage as head, and its turns underneath.
// Task 4 (zoom-shell spec §5) — this is what the level router's `#c/<handle>` shows once it is
// wired up in ../main.ts, replacing the "Arrives in Z2." placeholder for that one level.
//
// OWNS NOTHING BUT PAINT. `readThreads(opts.doc())` is called fresh on every `show`/`refresh`, so
// there is no cached thread to go stale — the record, read live through `opts.doc()`, is the only
// state this module trusts. `times` (createTimeLookup) is the one piece of state that DOES
// persist across calls, because attribution requires a walk of the txn files and `refresh()`
// exists precisely so a caller can say "the files changed" without rebuilding this whole page.

import { materialize, type Doc } from "@zettel/model";
import { readThreads } from "@zettel/marginalia";
import { crumbLabelOf, sentenceAround } from "./context.ts";
import { createTimeLookup } from "./times.ts";
import { turnsOf } from "./turns.ts";
import { renderConversation } from "./view.ts";

export interface ConversationPage {
  /** Render the named thread's turns. Re-reads the doc fresh on every call. */
  show(handle: string): void;
  hide(): void;
  /** The doc or the txn files changed under an already-open conversation: repaint it. */
  refresh(): void;
  destroy(): void;
  /**
   * The passage of whatever conversation is currently shown, or `null` when none is (hidden,
   * unknown, or retracted). The crumb (../topbar.ts, via ../mount.ts's `setConversation`) reads
   * this to name the open conversation as its own segment -- this file already computed the
   * passage for the head, so the crumb gets it for free rather than re-deriving it.
   */
  label(): string | null;
  /**
   * After a reply lands, bring the newest turn into view. A no-op with nothing rendered yet.
   *
   * The page does not scroll for a sent reply on its own: `renderConversation`'s repaint replaces
   * the host's children and nothing more, so in a conversation long enough to scroll, the reply
   * this seat just sent lands below the fold, unseen. `../mount.ts` wires the composer's `onSent`
   * to this (through `ZoomPageOptions.onReplySent`).
   */
  scrollToLast(): void;
}

export interface ConversationPageOptions {
  readonly host: HTMLElement;
  readonly doc: () => Doc;
  readonly files: () => readonly { readonly json: string }[];
  readonly self: string;
}

const GONE = "This conversation is gone.";

export const mountConversationPage = (opts: ConversationPageOptions): ConversationPage => {
  const times = createTimeLookup();
  let handle: string | null = null;
  // The crumb's own segment (../topbar.ts, via label() above) -- kept in step with whatever
  // `paint()` last actually rendered, not recomputed independently, so it can never disagree with
  // the head.
  let currentLabel: string | null = null;

  const renderGone = (): void => {
    const doc = opts.host.ownerDocument;
    const p = doc.createElement("p");
    p.className = "zoom-convo-gone";
    p.textContent = GONE;
    opts.host.replaceChildren(p);
  };

  const paint = (): void => {
    if (handle === null) return;
    // Default reading (no `showDeleted`) already drops retracted threads, so an unrecognised
    // handle and a deleted one arrive here the same way -- absent from the list. The explicit
    // `.deleted` check is belt-and-braces against that default ever changing underneath this file.
    const doc = opts.doc();
    const thread = readThreads(doc).find((t) => t.handle === handle);
    if (thread === undefined || thread.deleted) { currentLabel = null; renderGone(); return; }
    times.refresh(opts.files());
    // Spec §4 / board 1PH-0: the passage with the rest of its sentence dimmed around it. A
    // record-scoped thread (spec §3.3) has no anchor to derive a sentence from -- `anchorText` is
    // "" for it unconditionally, so before/after fall back to empty rather than asking
    // `sentenceAround` to make sense of a null range.
    const context = thread.anchor === null
      ? { before: "", passage: thread.anchorText, after: "" }
      : sentenceAround(materialize(doc), thread.anchor.from, thread.anchor.to);
    // The HEAD gets the full passage (`context.passage`, rendered by `renderConversation` below)
    // -- only the CRUMB's own segment is capped. A block-anchored thread's passage is a whole
    // sentence, which for a `zettel comment <block-handle>` thread is a whole paragraph; a crumb
    // names the place, it doesn't quote it.
    currentLabel = crumbLabelOf(context.passage);
    renderConversation(opts.host, {
      context,
      turns: turnsOf(thread.replies, times.of),
      self: opts.self,
    });
  };

  return {
    show: (next) => {
      handle = next;
      opts.host.hidden = false;
      paint();
    },
    hide: () => {
      opts.host.hidden = true;
      // Clears `handle` too, not just the host's visibility (C1, final review): `paint()`'s only
      // guard is `handle === null`, so leaving it set here meant every later `refresh()` -- wired
      // to `onCommit`, which fires on every commit for the life of the page -- re-read the doc,
      // re-walked the txn files, and re-rendered into a hidden element forever after a reader
      // opened a conversation once and left it. Measured: 2.07ms of wasted work per commit,
      // growing with record history, the same shape as the reading-was-quadratic finding.
      handle = null;
      currentLabel = null;
    },
    refresh: () => paint(),
    destroy: () => {
      handle = null;
      currentLabel = null;
      opts.host.replaceChildren();
    },
    label: () => currentLabel,
    // `block: "nearest"` rather than `"end"`: a turn already fully in view must not be dragged to
    // the bottom of the viewport just because a reply landed, which is what a reader on a short
    // conversation would otherwise see on every send.
    scrollToLast: () => {
      const turns = opts.host.querySelectorAll<HTMLElement>(".zoom-turn");
      turns[turns.length - 1]?.scrollIntoView({ block: "nearest" });
    },
  };
};

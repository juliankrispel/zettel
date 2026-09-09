// Mounts the conversation page: a named thread's turns, under the passage header it shares
// with Level 1 (passage-door design §4 -- the header is `opts.header`, a permanent sibling).
// Task 4 (zoom-shell spec §5) — this is what the level router's `#c/<handle>` shows once it is
// wired up in ../main.ts, replacing the "Arrives in Z2." placeholder for that one level.
//
// OWNS NOTHING BUT PAINT. `readThreads(opts.doc())` is called fresh on every `show`/`refresh`, so
// there is no cached thread to go stale — the record, read live through `opts.doc()`, is the only
// state this module trusts. `times` (createTimeLookup) is the one piece of state that DOES
// persist across calls, because attribution requires a walk of the txn files and `refresh()`
// exists precisely so a caller can say "the files changed" without rebuilding this whole page.

import type { Doc } from "@zettel/model";
import { readThreads } from "@zettel/marginalia";
import { contextOf } from "../passage.ts";
import type { PassageHeader } from "../passage-header.ts";
import { crumbLabelOf } from "./context.ts";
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
  /**
   * THE PASSAGE, WHICH IS NOT THIS PAGE'S TO OWN ANY MORE (passage-door design §4). One component
   * serves Level 1 and Level 2 both, and it lives in a host `renderConversation` never replaces --
   * `paint()` below only tells it what to say.
   */
  readonly header: PassageHeader;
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
    if (thread === undefined || thread.deleted) {
      currentLabel = null;
      // A conversation that is gone has no passage to pin either -- leaving the header standing
      // over the gone line would quote a sentence about a thread the page just said is not there.
      opts.header.render(null);
      renderGone();
      return;
    }
    times.refresh(opts.files());
    // Spec §4 / board 1PH-0: the passage with the rest of its sentence dimmed around it.
    // `contextOf` is this derivation MOVED to ../passage.ts, unchanged, so Level 1 and Level 2
    // cannot drift on what "the passage" means.
    const context = contextOf(thread, doc);
    // The HEADER gets the full passage (`context.passage`) -- only the CRUMB's own segment is
    // capped. A block-anchored thread's passage is a whole sentence, which for a
    // `zettel comment <block-handle>` thread is a whole paragraph; a crumb names the place, it
    // doesn't quote it.
    currentLabel = crumbLabelOf(context.passage);
    opts.header.render(context);
    renderConversation(opts.host, { turns: turnsOf(thread.replies, times.of), self: opts.self });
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
      opts.header.render(null);
    },
    refresh: () => paint(),
    destroy: () => {
      handle = null;
      currentLabel = null;
      opts.header.render(null);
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

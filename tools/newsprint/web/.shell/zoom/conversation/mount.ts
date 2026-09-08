// Mounts the conversation page: a named thread's passage as head, and its turns underneath.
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
    const thread = readThreads(opts.doc()).find((t) => t.handle === handle);
    if (thread === undefined || thread.deleted) { renderGone(); return; }
    times.refresh(opts.files());
    renderConversation(opts.host, {
      // Sentence-boundary "before"/"after" context is left empty on purpose (task-4 brief):
      // `Thread.anchorText` gives the passage itself cleanly, but deriving clean surrounding
      // prose from `materialize(doc)` needs sentence-boundary logic this task has no tested
      // source for -- an invented heuristic here would read as a bug, not a feature.
      context: { before: "", passage: thread.anchorText, after: "" },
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
    },
    refresh: () => paint(),
    destroy: () => {
      handle = null;
      opts.host.replaceChildren();
    },
  };
};

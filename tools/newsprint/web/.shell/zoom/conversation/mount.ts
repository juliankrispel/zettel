// Mounts the conversation page: a named thread's turns, under the passage header it shares
// with Level 1 (passage-door design §4 -- the header is `opts.header`, a permanent sibling).
// Task 4 (zoom-shell spec §5) — this is what the level router's `#c/<handle>` shows once it is
// wired up in ../main.ts, replacing the "Arrives in Z2." placeholder for that one level.
//
// AND `#t/<handle>` TOO, WHICH IS THE POINT (board 22W-0). "There is no 'thread of a thread'
// component — there is one page, rendered at a node." A branch is this same page with a different
// node: `show(thread)` renders the turns nobody is answering under the pinned passage;
// `showTurn(turn)` renders the turns answering THAT turn, under the turn itself. One `paint()`,
// one set of dresses, one composer, one crumb derivation. What differs is three lines in `paint()`
// and which head the page carries — see `nodeOf` below.
//
// OWNS NOTHING BUT PAINT. `readThreads(opts.doc())` is called fresh on every `show`/`refresh`, so
// there is no cached thread to go stale — the record, read live through `opts.doc()`, is the only
// state this module trusts. `times` (createTimeLookup) is the one piece of state that DOES
// persist across calls, because attribution requires a walk of the txn files and `refresh()`
// exists precisely so a caller can say "the files changed" without rebuilding this whole page.

import type { Doc } from "@zettel/model";
import { readThreads, type Reply, type Thread } from "@zettel/marginalia";
import { contextOf } from "../passage.ts";
import type { PassageHeader } from "../passage-header.ts";
import { conversationTree, replyCountLabel } from "./branch.ts";
import type { ComposerTarget } from "./composer.ts";
import { crumbLabelOf } from "./context.ts";
import { createTimeLookup, dayLabelOf, shortTime } from "./times.ts";
import { turnsOf } from "./turns.ts";
import { displayFormOf, renderConversation, type BranchHead } from "./view.ts";

/** Which node of the tree the page is rendered at (spec §2's levels 2 and 3). */
type Node = { readonly kind: "thread" | "turn"; readonly handle: string };

export interface ConversationPage {
  /** Render the named thread's turns. Re-reads the doc fresh on every call. */
  show(handle: string): void;
  /** Render the named TURN as the head, and the turns answering it beneath (Level 3). */
  showTurn(handle: string): void;
  hide(): void;
  /** The doc or the txn files changed under an already-open conversation: repaint it. */
  refresh(): void;
  destroy(): void;
  /**
   * The crumb's segments after the record, outermost first — one per level below the document,
   * which is spec §2's "the crumb grows by one segment per level" stated as data. Level 2 is
   * `[passage]`; Level 3 is `[passage, "archivist, 3h ago"]`. Empty when nothing is shown
   * (hidden, unknown, or retracted).
   *
   * This file already computed both — the passage for the header, the head turn for the page — so
   * the crumb gets them for free rather than re-deriving either.
   */
  trail(): readonly string[];
  /**
   * Which thread, and which turn inside it, the composer answers. `null` when nothing is shown.
   * Level 2 answers the thread; Level 3 answers the head turn, which is what makes a reply sent
   * there a branch member rather than another top-level turn.
   */
  composerTarget(): ComposerTarget | null;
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
  /** A reply-count row is a door down: zoom to that turn (`#t/<handle>`). */
  readonly open: (turn: string) => void;
}

const GONE = "This conversation is gone.";
const TURN_GONE = "This turn is gone.";

/** The thread carrying a live reply by this name, or null. */
const threadOfTurn = (threads: readonly Thread[], handle: string): Thread | null =>
  threads.find((t) => !t.deleted && t.replies.some((r) => r.handle === handle)) ?? null;

export const mountConversationPage = (opts: ConversationPageOptions): ConversationPage => {
  const times = createTimeLookup();
  let node: Node | null = null;
  // Kept in step with whatever `paint()` last actually rendered, not recomputed independently, so
  // neither the crumb nor the composer can disagree with what is on screen.
  let currentTrail: readonly string[] = [];
  let currentTarget: ComposerTarget | null = null;

  const renderGone = (sentence: string): void => {
    const doc = opts.host.ownerDocument;
    const p = doc.createElement("p");
    p.className = "zoom-convo-gone";
    p.textContent = sentence;
    opts.host.replaceChildren(p);
  };

  const clear = (sentence: string): void => {
    currentTrail = [];
    currentTarget = null;
    // A conversation that is gone has no passage to pin either -- leaving the header standing
    // over the gone line would quote a sentence about a thread the page just said is not there.
    opts.header.render(null);
    renderGone(sentence);
  };

  /** Level 2: the passage is the head, and the turns are the ones nobody is answering. */
  const paintThread = (thread: Thread, doc: Doc): void => {
    const tree = conversationTree(thread);
    // Spec §4 / board 1PH-0: the passage with the rest of its sentence dimmed around it.
    // `contextOf` is this derivation MOVED to ../passage.ts, unchanged, so Level 1 and Level 2
    // cannot drift on what "the passage" means.
    const context = contextOf(thread, doc);
    // The HEADER gets the full passage (`context.passage`) -- only the CRUMB's own segment is
    // capped. A block-anchored thread's passage is a whole sentence, which for a
    // `zettel comment <block-handle>` thread is a whole paragraph; a crumb names the place, it
    // doesn't quote it.
    currentTrail = [crumbLabelOf(context.passage)];
    currentTarget = { thread: thread.handle, replyTo: null, answering: null };
    opts.header.render(context);
    renderConversation(opts.host, {
      turns: turnsOf(tree.heads, times.of),
      self: opts.self,
      replies: tree.countOf,
      open: opts.open,
      head: null,
    });
  };

  /** Level 3: the turn is the head, and the turns are the ones answering it. */
  const paintTurn = (thread: Thread, doc: Doc, head: Reply): void => {
    const tree = conversationTree(thread);
    const children = tree.childrenOf(head.handle);
    const turns = turnsOf(children, times.of);
    const headTime = times.of(head.handle);
    // NOTHING ABOVE THE HEAD BUT THE CRUMB (board 22W-0). The passage header is Level 2's head; a
    // branch has its own, so the shared element is cleared rather than left standing over a page
    // that already has one.
    opts.header.render(null);
    const when = headTime === undefined ? null : shortTime(headTime);
    currentTrail = [
      crumbLabelOf(contextOf(thread, doc).passage),
      when === null ? displayFormOf(head.author) : `${displayFormOf(head.author)}, ${when}`,
    ];
    currentTarget = {
      thread: thread.handle,
      replyTo: head.handle,
      answering: displayFormOf(head.author),
    };
    // "One rule, then replies. The rule carries the count and the first day" (board 22W-0). The
    // first day is the first REPLY's day, not the head's: the rule sits between them and announces
    // what comes after it. A branch nobody has answered yet gets no rule -- there is nothing for it
    // to count and nothing beneath it to date.
    const firstDay = turns.map((t) => t.time).find((t) => t !== undefined);
    const parts = [replyCountLabel(children.length)];
    if (firstDay !== undefined) parts.push(dayLabelOf(firstDay));
    const branchHead: BranchHead = {
      turn: { reply: head, showName: true, startsRun: true, time: headTime, dayLabel: undefined },
      // "with its date spelled out because the branch may span days" -- `dayLabelOf`, the same
      // formatter the day rules use, rather than `shortTime`'s relative reading.
      date: headTime === undefined ? shortTime(headTime) : dayLabelOf(headTime),
      rule: children.length === 0 ? "" : parts.join(" · "),
    };
    renderConversation(opts.host, {
      turns,
      self: opts.self,
      replies: tree.countOf,
      open: opts.open,
      head: branchHead,
    });
  };

  const paint = (): void => {
    // Read into a local BEFORE anything async-looking or callback-shaped touches it: `node` is
    // module state a `hide()` can clear, and TypeScript will not narrow it inside the predicates
    // below anyway.
    const at = node;
    if (at === null) return;
    // Default reading (no `showDeleted`) already drops retracted threads, so an unrecognised
    // handle and a deleted one arrive here the same way -- absent from the list. The explicit
    // `.deleted` check is belt-and-braces against that default ever changing underneath this file.
    const doc = opts.doc();
    const threads = readThreads(doc);
    times.refresh(opts.files());
    if (at.kind === "turn") {
      const thread = threadOfTurn(threads, at.handle);
      const head = thread?.replies.find((r) => r.handle === at.handle);
      if (thread === null || head === undefined || head.deleted) { clear(TURN_GONE); return; }
      paintTurn(thread, doc, head);
      return;
    }
    const thread = threads.find((t) => t.handle === at.handle);
    if (thread === undefined || thread.deleted) { clear(GONE); return; }
    paintThread(thread, doc);
  };

  const enter = (next: Node): void => {
    node = next;
    opts.host.hidden = false;
    paint();
  };

  return {
    show: (next) => enter({ kind: "thread", handle: next }),
    showTurn: (next) => enter({ kind: "turn", handle: next }),
    hide: () => {
      opts.host.hidden = true;
      // Clears `node` too, not just the host's visibility (C1, final review): `paint()`'s only
      // guard is `node === null`, so leaving it set here meant every later `refresh()` -- wired
      // to `onCommit`, which fires on every commit for the life of the page -- re-read the doc,
      // re-walked the txn files, and re-rendered into a hidden element forever after a reader
      // opened a conversation once and left it. Measured: 2.07ms of wasted work per commit,
      // growing with record history, the same shape as the reading-was-quadratic finding.
      node = null;
      currentTrail = [];
      currentTarget = null;
      opts.header.render(null);
    },
    refresh: () => paint(),
    destroy: () => {
      node = null;
      currentTrail = [];
      currentTarget = null;
      opts.header.render(null);
      opts.host.replaceChildren();
    },
    trail: () => currentTrail,
    composerTarget: () => currentTarget,
    // `block: "nearest"` rather than `"end"`: a turn already fully in view must not be dragged to
    // the bottom of the viewport just because a reply landed, which is what a reader on a short
    // conversation would otherwise see on every send.
    scrollToLast: () => {
      const turns = opts.host.querySelectorAll<HTMLElement>(".zoom-turn");
      turns[turns.length - 1]?.scrollIntoView({ block: "nearest" });
    },
  };
};

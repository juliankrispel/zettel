import { answerTimes, seatStatus, type SeatAvailability } from "../../seat-availability.ts";
import type { PresenceSeat } from "../../../record-tools.tsx";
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

import { replyIsPending, type AgentWorkClaim } from "../../../agent-work.ts";
import type { Doc } from "@zettel/model";
import { readProposalVersions, readThreads, unansweredFor, mentionsIn, type Reply, type Thread } from "@zettel/marginalia";
import { mountDepartures } from "./departures.ts";
import { renderDecision, type AttachedSuggestion } from "./decision.ts";
import { contextOf } from "../passage.ts";
import type { PassageHeader } from "../passage-header.ts";
import { conversationTree, replyCountLabel, DEEP_THREADS, type ConversationTree } from "./branch.ts";
import type { ComposerTarget } from "./composer.ts";
import { crumbLabelOf } from "./context.ts";
import { createTimeLookup, dayLabelOf, shortTime } from "./times.ts";
import { turnsOf } from "./turns.ts";
import { displayFormOf, renderConversation, type BranchHead } from "./view.ts";
import type { ShelfMount } from "../../shelf-contract.ts";
import { shelfFromEntries } from "../../../record-links.ts";
import type { Shelf } from "../../../../../zettel-cli/src/shelf-names.ts";

/** Which node of the tree the page is rendered at (spec §2's levels 2 and 3). */
type Node = { readonly kind: "thread" | "turn"; readonly handle: string };

export interface ConversationPage {
  /** Render the named thread's turns. Re-reads the doc fresh on every call. */
  show(handle: string): void;
  /** Open the named turn’s flat thread; deeper legacy handles resolve to its root. */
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
   * Stop answering a particular turn; go back to whatever this level answers by default.
   *
   * CALLED WHEN A REPLY LANDS, and that is a ruling rather than a reading of the board. `Reply` on
   * a turn is one act -- "answer this person" -- and it is finished when the reply is sent. Leaving
   * the composer pointed at that turn afterwards would file every LATER message into the same
   * branch without the reader choosing it again; the branch is one click away through its own
   * "N replies ›" door, which is the door that exists for exactly that.
   */
  clearAnswering(): void;
  /**
   * After a reply lands, bring the newest turn into view. A no-op with nothing rendered yet.
   *
   * The page does not scroll for a sent reply on its own: `renderConversation`'s repaint replaces
   * the host's children and nothing more, so in a conversation long enough to scroll, the reply
   * this seat just sent lands below the fold, unseen. `../mount.ts` wires the composer's `onSent`
   * to this (through `ZoomPageOptions.onReplySent`).
   */
  scrollToLast(): void;
  focusReply(handle: string, highlight?: boolean): void;
}

export interface ConversationPageOptions {
  readonly records?: Pick<ShelfMount, "onIndex"> | null;
  readonly openRecord?: (name: string) => void;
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
  /**
   * The reader activated `Reply` on a turn, so `composerTarget()` has changed under this page
   * without a level change or a commit to announce it.
   *
   * A NOTIFICATION, NOT A TARGET. What changed is already readable through `composerTarget()`, so
   * this hands nothing over -- `../main.ts` re-reads and pushes it to the page exactly as it does
   * after a paint. One derivation of the target, one place it comes from.
   */
  readonly answered: () => void;
  readonly availability?: () => readonly SeatAvailability[] | null;
  readonly present?: () => readonly PresenceSeat[];
  readonly staffSeat?: (seat: string) => void;
  readonly working?: () => readonly AgentWorkClaim[];
  readonly decide?: (handle: string, verb: "accept" | "reject") => void;
  /**
   * Whether a branch is a LEVEL. Defaults to `DEEP_THREADS` (off since 2026-09-24), so the page
   * shows one flat list and no reply-count doors. Level 3 and everything that feeds it is still
   * here and still tested -- its tests pass `true`, which is the only caller that does.
   */
  readonly deepThreads?: boolean;
}

const GONE = "This conversation is gone.";
const TURN_GONE = "This turn is gone.";

/** The thread carrying a live reply by this name, or null. */
const threadOfTurn = (threads: readonly Thread[], handle: string): Thread | null =>
  threads.find((t) => !t.deleted && t.replies.some((r) => r.handle === handle)) ?? null;

export const mountConversationPage = (opts: ConversationPageOptions): ConversationPage => {
  const deep = opts.deepThreads ?? DEEP_THREADS;
  let shelf: Shelf | null = null;
  const times = createTimeLookup();
  const departures = mountDepartures(opts.host);
  let node: Node | null = null;
  /*
   * WHICH TURN THE READER CHOSE TO ANSWER, AND WHY IT IS STATE.
   *
   * `paint()` runs on every commit -- a peer's reply repaints this page -- and it recomputes
   * `currentTarget` from scratch each time. A target set by a click would therefore last exactly
   * until the next thing anybody wrote. So the CHOICE is remembered here and re-applied on every
   * paint, rather than the target being written once; the turn is checked live each time, so a
   * turn that is retracted while it is being answered drops the reader back to the level's own
   * default instead of leaving a composer pointed at a tombstone.
   */
  let answering: string | null = null;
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
    departures.paint([], () => {
      opts.header.render(null);
      renderGone(sentence);
    });
  };

  /**
   * The level's own target, with the reader's `Reply` choice laid over it if there is one and the
   * turn it named is still live. One function so Level 2 and Level 3 cannot disagree about what an
   * answered turn means.
   */
  const targetFor = (thread: Thread, tree: ConversationTree, fallback: ComposerTarget): ComposerTarget => {
    if (answering === null) return fallback;
    const turn = tree.turnOf(answering);
    // `turnOf` ALONE ANSWERS THIS, and the `|| turn.deleted` that stood beside it is gone rather
    // than kept. `readThreads`'s default drops retracted replies from `thread.replies` entirely
    // (branch.test.ts: "the retracted turn is off the default view"), so `live` never holds one and
    // that clause could not be turned red -- proven by mutation, 2026-09-10. A guard whose partner
    // hides it is exactly what this file's own `branch.ts` sibling was collapsed for.
    if (turn === null) { answering = null; return fallback; }
    const root = tree.rootOf(turn.handle)!;
    return { thread: thread.handle, replyTo: root.handle, answering: displayFormOf(root.author),
      ...(turn.handle === root.handle ? {} : { reference: { handle: turn.handle, author: turn.author, text: turn.text } }) };
  };

  const staffFor = (thread: Thread, doc: Doc, threads: readonly Thread[]) => {
    const suggestions = new Map<string, AttachedSuggestion[]>();
    const versions = readProposalVersions(doc, threads);
    for (const proposal of threads) {
      const link = proposal.proposal?.conversation;
      if (link?.thread !== thread.handle) continue;
      const group = suggestions.get(link.reply) ?? [];
      group.push({ thread: proposal, versions: versions.get(proposal.handle)!,
        reason: thread.replies.find(reply => reply.handle === link.reply)?.text });
      suggestions.set(link.reply, group);
    }
    const absences = new Map<string, { seat: string; label: string }[]>();
    const availability = opts.availability?.();
    if (availability != null && opts.staffSeat) {
      const answers = answerTimes(threads, times.of);
      const candidates = new Set(thread.replies.flatMap(reply => [
        ...reply.blocks.flatMap(block => (block.objects ?? []).map(object => object.seat)),
        ...[...reply.text.matchAll(/@([\w-]+\/[\w-]+)/g)].map(match => match[1]!),
      ]).filter(seat => seat.includes("/")));
      // ponytail: one authoritative owed read per mentioned seat; share a bulk reading if large threads make this costly.
      for (const seat of candidates) {
        const row = availability.find(row => row.seat === seat);
        const present = opts.present?.() ?? [];
        const working = opts.working?.() ?? [];
        if (row?.available && !present.some(p => p.agent === seat) && !working.some(p => p.seat === seat)) continue;
        const owed = unansweredFor(doc, seat).find(owed => owed.thread === thread.handle);
        if (!owed) continue;
        const mention = thread.replies.findLast(reply => mentionsIn(reply, seat));
        if (!mention) continue;
        const rows = absences.get(mention.handle) ?? [];
        rows.push({ seat, label: seatStatus(seat, { present, working, availability, answers }) });
        absences.set(mention.handle, rows);
      }
    }
    return { absences, staffSeat: opts.staffSeat, suggestions, ...(opts.decide === undefined ? {} : { decide: opts.decide }),
      working: (opts.working?.() ?? []).filter((claim) => !thread.resolved && claim.thread === thread.handle && replyIsPending(thread, claim)) };
  };

  /** Level 2: the passage is the head, and the turns are the ones nobody is answering. */
  const paintThread = (thread: Thread, doc: Doc, threads: readonly Thread[]): void => {
    const tree = conversationTree(thread, deep);
    // Spec §4 / board 1PH-0: the passage with the rest of its sentence dimmed around it.
    // `contextOf` is this derivation MOVED to ../passage.ts, unchanged, so Level 1 and Level 2
    // cannot drift on what "the passage" means.
    const versions = thread.proposal === undefined ? undefined : readProposalVersions(doc, threads).get(thread.handle)!;
    const around = contextOf(thread, doc);
    // Pending insertions share the sequence with the old text; the header quotes its clean reading.
    const context = thread.proposal?.status === "open" ? { ...around, passage: versions!.original } : around;
    // The HEADER gets the full passage (`context.passage`) -- only the CRUMB's own segment is
    // capped. A block-anchored thread's passage is a whole sentence, which for a
    // `zettel comment <block-handle>` thread is a whole paragraph; a crumb names the place, it
    // doesn't quote it.
    currentTrail = [crumbLabelOf(context.passage)];
    currentTarget = targetFor(thread, tree, { thread: thread.handle, replyTo: null, answering: null });
    opts.header.render(context);
    departures.paint(tree.heads.map((turn) => turn.handle), () => {
      renderConversation(opts.host, {
        shelf, ...(opts.openRecord ? { openRecord: opts.openRecord } : {}),
        ...staffFor(thread, doc, threads),
        turns: turnsOf(tree.heads, times.of),
        self: opts.self,
        replies: tree.countOf,
        // FLAT, A TURN'S PLACE SAYS NOTHING about what it answers, so the label carries it -- the
        // one thing the second level knew that this one did not. Deep, every turn at this level is
        // a branch root or a top-level point, so none of them has a reference and this is inert.
        reference: tree.referenceOf,
        open: opts.open,
        // `Reply` on a turn STARTS A BRANCH, so it is offered only where branches are a level.
        // `renderConversation` already draws no button for a null answer.
        answer: deep ? answerTurn : null,
        head: null,
      });
      if (thread.proposal !== undefined) {
        const link = thread.proposal.conversation;
        const reason = threads.find(parent => parent.handle === link?.thread)?.replies.find(reply => reply.handle === link?.reply)?.text;
        opts.host.prepend(renderDecision(opts.host.ownerDocument, thread, versions!, opts.decide, reason));
      }
    });
  };

  /** Level 3: the turn is the head, and the turns are the ones answering it. */
  const paintTurn = (thread: Thread, doc: Doc, head: Reply, threads: readonly Thread[]): void => {
    const tree = conversationTree(thread, deep);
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
    currentTarget = targetFor(thread, tree, {
      thread: thread.handle,
      replyTo: head.handle,
      answering: displayFormOf(head.author),
    });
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
    departures.paint([head.handle, ...children.map((turn) => turn.handle)], () => renderConversation(opts.host, {
      shelf, ...(opts.openRecord ? { openRecord: opts.openRecord } : {}),
      ...staffFor(thread, doc, threads),
      turns,
      self: opts.self,
      replies: () => 0,
      reference: tree.referenceOf,
      open: (handle) => focusReply(handle),
      answer: answerTurn,
      head: branchHead,
    }));
  };

  /*
   * `Reply` ON A TURN. Repaints before announcing: `opts.answered` is a signal to go and read
   * `composerTarget()`, and that reading has to be of the state the paint produced, not of the
   * one it is about to replace.
   */
  const answerTurn = (handle: string): void => {
    if (node?.kind === "thread") {
      answering = handle;
      paint();
      opts.open(handle);
      opts.answered();
      return;
    }
    answering = handle;
    paint();
    opts.answered();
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
      // FLAT, A LINK TO A REPLY IS A LINK TO ITS THREAD: there is no page of "the turns answering
      // this one" to open, so the thread paints and the named turn is brought into view. Every link
      // written while branches were a level still lands, on the turn it named.
      if (!deep) {
        const flatThread = threadOfTurn(threads, at.handle);
        const turn = flatThread == null ? null : conversationTree(flatThread, deep).turnOf(at.handle);
        if (flatThread === null || turn == null || turn.deleted) { clear(TURN_GONE); return; }
        paintThread(flatThread, doc, threads);
        focusReply(at.handle);
        return;
      }
      const thread = threadOfTurn(threads, at.handle);
      const head = thread == null ? null : conversationTree(thread, deep).rootOf(at.handle);
      if (thread === null || head == null || head.deleted) { clear(TURN_GONE); return; }
      paintTurn(thread, doc, head, threads);
      return;
    }
    const thread = threads.find((t) => t.handle === at.handle);
    if (thread === undefined || thread.deleted) { clear(GONE); return; }
    paintThread(thread, doc, threads);
  };

  const enter = (next: Node): void => {
    departures.reset();
    node = next;
    // A NEW LEVEL ANSWERS ITSELF. Carrying a turn choice across a zoom would point the composer at
    // a turn that may not even be on the page any more.
    answering = null;
    opts.host.hidden = false;
    paint();
  };

  const focusReply = (handle: string, highlight = true): void => departures.afterPaint(() => {
    const turn = [...opts.host.querySelectorAll<HTMLElement>(".zoom-turn[data-handle]")]
      .find(el => el.dataset["handle"] === handle);
    if (!turn) return;
    const page = opts.host.ownerDocument;
    const passage = page.getElementById("zoom-passage");
    const inset = passage && !passage.hidden ? passage.offsetHeight + 73 : 80;
    const previous = turn.previousElementSibling;
    const context = highlight ? 0 : Math.min(previous?.previousElementSibling?.getBoundingClientRect().height ?? 0, 160) + 44;
    turn.style.scrollMarginTop = `${inset + context}px`;
    if (highlight) {
      turn.dataset["focused"] = "";
      turn.addEventListener("animationend", () => { delete turn.dataset["focused"]; }, { once: true });
    }
    turn.tabIndex = -1;
    turn.focus({ preventScroll: true });
    turn.scrollIntoView?.({ block: "start", behavior: opts.host.ownerDocument.defaultView?.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
  });

  // The editor and replies share one served index. An unread shelf makes no claim about names;
  // a later reading must repaint an open conversation even when its record has not changed.
  const stopRecords = opts.records?.onIndex(index => {
    shelf = index.error === undefined ? shelfFromEntries(index.docs) : null;
    paint();
  });

  return {
    show: (next) => enter({ kind: "thread", handle: next }),
    showTurn: (next) => enter({ kind: "turn", handle: next }),
    hide: () => {
      departures.reset();
      opts.host.hidden = true;
      answering = null;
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
    clearAnswering: () => {
      if (answering === null) return;
      answering = null;
      paint();
    },
    destroy: () => {
      stopRecords?.();
      opts.host.onclick = null;
      departures.reset();
      node = null;
      answering = null;
      currentTrail = [];
      currentTarget = null;
      opts.header.render(null);
      opts.host.replaceChildren();
    },
    trail: () => currentTrail,
    composerTarget: () => currentTarget,
    focusReply,
    // A turn already in view must not be dragged down just because a reply landed.
    scrollToLast: () => departures.afterPaint(() => {
      const turns = opts.host.querySelectorAll<HTMLElement>(".zoom-turn");
      const turn = turns[turns.length - 1];
      if (!turn) return;
      const page = opts.host.ownerDocument;
      // Sticky chrome occludes content without changing its layout box.
      turn.style.scrollMarginBottom = `${(page.getElementById("zoom-level-foot")?.offsetHeight ?? 0) + 24}px`;
      turn.style.scrollMarginTop = `${(page.getElementById("zoom-passage")?.offsetHeight ?? 0) + 73}px`;
      turn.scrollIntoView({ block: "nearest" });
    }),
  };
};

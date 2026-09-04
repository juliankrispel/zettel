import { isLiveClaim, pidEquals, resolveAnchor, retiredSet, type Doc, type FallbackSink, type MarkOp, type PositionId, type Run } from "@zettel/model";
import type { Decoration } from "@zettel/projection";
import { COMMENT_MARK, readThreads, type Thread } from "@zettel/marginalia";
import { classFor } from "./thread-class.ts";
import { agentShaped } from "./attribution.ts";

// THE THREE STATES, one predicate each, all from `readThreads`.
//
// An ORPHAN is ZERO-WIDTH, not null: readThreads resolves a dead anchor to its collapse point
// (measured on the real record -- thread 379.anVsaWFu, {from:1125,to:1125}, anchorText ""), so
// the predicate is `to === from` and never `anchor === null`.
export interface ThreadView {
  readonly thread: Thread;
  /** Mirrors `Thread.scope` so a row or pane can branch without reaching into the thread. */
  readonly scope: Thread["scope"];
  readonly open: boolean;
  readonly orphaned: boolean;
  readonly resolved: boolean;
}

export const ORPHAN_SENTENCE = "the text this thread pointed at was deleted";

type ThreadReader = typeof readThreads;
let threadReader: ThreadReader = readThreads;

export interface ThreadClassification {
  open: ThreadView[];
  group: ThreadView[];
  counts: { resolved: number; orphaned: number };
}

interface ThreadCacheEntry {
  readonly lineage: symbol;
  readonly markOps: Doc["markOps"];
  readonly unplaced: Doc["unplaced"];
  readonly store: Doc["store"];
  readonly liveLength: number;
  readonly fullLength: number;
  readonly anchorMarksByHandle: ReadonlyMap<string, MarkOp>;
  readonly classification: ThreadClassification;
}

// One keystroke's worth of edit, expressed in the PREVIOUS doc's live-offset space
// (`at` names the same offset in both docs: the start of the inserted text, or the
// gap the removed atoms left behind). Exactly one of `text`/`removed` is non-empty.
interface PureEdit {
  readonly at: number;
  readonly removed: number;
  readonly text: string;
}

// A decline carries the reason WITH it, tagged at the branch that decided it. `sumtree.ts` took
// the same shape (`FastEdit | Declined`) for the same reason: a bare `null` discards which branch
// declined, and re-deriving it at the call site is a second implementation of the guard that can
// disagree with the first.
interface Declined {
  readonly declined: ThreadFallbackReason;
}

const declined = (reason: ThreadFallbackReason): Declined => ({ declined: reason });
const isDeclined = (r: PureEdit | Declined): r is Declined => "declined" in r;

const maxThreadCacheEntries = 64;
const threadCache = new Map<symbol, ThreadCacheEntry[]>();
const threadCacheOrder: ThreadCacheEntry[] = [];
let previousThreadEntry: ThreadCacheEntry | null = null;

export const debugResetThreadCacheForTest = (): void => {
  threadCache.clear();
  threadCacheOrder.length = 0;
  previousThreadEntry = null;
};

export const debugSetThreadReaderForTest = (reader: ThreadReader): (() => void) => {
  const previous = threadReader;
  debugResetThreadCacheForTest();
  threadReader = reader;
  return () => {
    threadReader = previous;
    debugResetThreadCacheForTest();
  };
};

// ADR 022 as amended: this layer has a recompute-from-scratch path, so it must COUNT its
// invocations through an observable sink, not merely name its clients above. Module-level and
// injectable, matching `debugSetThreadReaderForTest` next to it.
//
// THE REASON VOCABULARY, and why it is five strings rather than one ternary. Until 2026-08-03 this
// layer reported `cold-start` or `unlisted-shape-or-mark-change`; the whole-branch review proved
// the pair unpinned (swapping the ternary's arms, and then replacing the whole expression with the
// constant `"z"`, left the entire suite green) and the second string FUSED causes whose triage
// answers differ. Each reason below is tagged AT THE BRANCH THAT DECIDES IT — never re-derived at
// the call site, the rule `projector.ts` and `sumtree.ts` already follow — and each is pinned by a
// positive control asserting the exact reason list in `thread-cache.test.ts`.
//
//   reason               client, and what a triager does about it
//   ───────────────────  ───────────────────────────────────────────────────────────────────────
//   cold-start           No previous entry at all: the first classify of a session, or the first
//                        after `debugResetThreadCacheForTest`. LEGITIMATE — nothing to do.
//   mark-log-changed     `d.markOps` is a different array: a comment, a resolve, a bold. The
//                        anchor marks themselves moved, so no cached classification describes the
//                        new doc. Expected once per mark txn; a BURST of these is the alarm.
//   foreign-lineage      The store did not advance exactly one step from the cached entry: an
//                        unrelated doc, or a batch/multi-op arrival (audit row 6, note 2). This is
//                        the known gap the batch PIN in `thread-cache.test.ts` holds open.
//   unlisted-shape       A single-step successor whose arithmetic matched none of the three
//                        whitelisted shapes, or matched one and found the atoms scattered. THE
//                        DEFECT CLASS: every prior incident on this layer arrived as this reason.
//   unpatchable-anchor   The edit WAS recognised, but `translateClassification` could not patch
//                        some thread's anchor text and refused to publish a stale string. Also a
//                        defect-class reason, and a different one — the whitelist is right and the
//                        patch arithmetic is wrong.
//
// `unlisted-shape` and `foreign-lineage` were one string before the split. They are separated
// because a triager dismisses the second (known, pinned, tracked on the roadmap) and must NOT
// dismiss the first.
export type ThreadFallbackReason =
  | "cold-start"
  | "mark-log-changed"
  | "foreign-lineage"
  | "unlisted-shape"
  | "unpatchable-anchor";

let fallbackSink: FallbackSink = () => {};

export const debugSetFallbackSinkForTest = (sink: FallbackSink): (() => void) => {
  const previous = fallbackSink;
  fallbackSink = sink;
  return () => { fallbackSink = previous; };
};

const viewOf = (t: Thread): ThreadView => {
  // A RECORD-SCOPED thread has no anchor by construction and is never an orphan (spec §4.3):
  // orphan-ness is a fact about prose that died, and there was never any prose.
  const orphaned = t.scope === "anchored" && (t.anchor === null || t.anchor.to === t.anchor.from);
  return { thread: t, scope: t.scope, orphaned, resolved: t.resolved, open: !t.resolved && !orphaned };
};

// Spec unplaced-islands §1.2/§2: an `island-file` (a new filing) or an `island`-change
// (resolve/reopen/react) on an UNPLACED thread touches NEITHER `d.store` NOR `d.markOps` -- it
// only replaces `d.unplaced` with a fresh `Map` (`applyOp`'s unplaced branches always mint one,
// even for a single changed entry, so reference equality is exact, matching the `markOps` check
// beside it). Before this thread could exist, EVERY thread-relevant op touched the store (a
// splice) or `markOps` (a mark), so this key never needed a third field. Without it, resolving
// or reacting to an unplaced thread is invisible to this cache: `entry.markOps === d.markOps`
// still matches the pre-resolve entry, and the STALE classification (still "open", still
// unreacted) is returned outright -- `pureEditFromPrevious` is never even reached to decline it.
const cacheEntryFor = (d: Doc): ThreadCacheEntry | undefined =>
  threadCache.get(d.store.lineage)?.find((entry) => entry.markOps === d.markOps && entry.unplaced === d.unplaced);

const atomText = (run: Run, index: number): string => {
  if (run.kind === "text") return run.text[index] ?? "";
  if (run.kind === "marker") return " ";
  return "\ufffc";
};

const forEachAtom = (
  run: Run,
  visit: (id: PositionId, text: string) => void,
): void => {
  if (run.kind === "text") {
    for (let i = 0; i < run.text.length; i++)
      visit({ agent: run.startId.agent, counter: run.startId.counter + i }, atomText(run, i));
    return;
  }
  visit(run.id, atomText(run, 0));
};

const forEachLiveAtom = (
  run: Run,
  visit: (id: PositionId, text: string) => void,
): void => {
  if (run.deleted) return; // a deletion tombstones the RUN, so its atoms must still be walked -- see forEachAtom
  forEachAtom(run, visit);
};

const liveAnchorMarksByHandle = (d: Doc): ReadonlyMap<string, MarkOp> => {
  const retired = retiredSet(d.markOps);
  const marks = new Map<string, MarkOp>();
  for (const op of d.markOps) {
    if (op.type === COMMENT_MARK && op.action === "add" && isLiveClaim(op, retired)) marks.set(String(op.value), op);
  }
  return marks;
};

// Offsets must be a contiguous ascending run; returns its start, or null.
const contiguousStart = (offsets: number[], expectedCount: number): number | null => {
  if (offsets.length !== expectedCount || expectedCount === 0) return null;
  offsets.sort((a, b) => a - b);
  const at = offsets[0]!;
  for (let i = 0; i < offsets.length; i++) if (offsets[i] !== at + i) return null;
  return at;
};

const pureEditFromPrevious = (d: Doc, previous: ThreadCacheEntry): PureEdit | Declined => {
  // ONE `||` guard became three ordered clauses, and the order is load-bearing rather than
  // stylistic: a mark-only transaction REUSES the store, so its `prevLineage` is that store's own
  // predecessor and never `previous.lineage`. Testing lineage first would report `foreign-lineage`
  // for a bold and send a triager after the batch gap; testing markOps first would report
  // `mark-log-changed` for an unrelated document, whose mark log also differs. Neither clause
  // alone separates them; the store-identity test does.
  //
  // SAME STORE OBJECT ⇒ the mark log or the unplaced-island map (or both) moved. A doc matching
  // on `markOps` AND `unplaced` too would have been served by `cacheEntryFor` above and never
  // reached here — and `previousThreadEntry` is always the most recently remembered entry, which
  // is the last thing the LRU evicts, so "cached entry gone but store+markOps+unplaced identical"
  // is not a state this can be in. Either cause gets the identical, correct treatment: decline
  // and force a full re-read, so this reason string covers both without needing a third.
  if (d.store.lineage === previous.lineage) return declined("mark-log-changed");
  // The store moved, but not by exactly one step from the entry we hold: an unrelated document, or
  // a batch / multi-op arrival (audit row 6, note 2).
  if (d.store.prevLineage !== previous.lineage) return declined("foreign-lineage");
  // One step forward AND the mark log moved with it: a transaction carrying a splice and a mark.
  if (d.markOps !== previous.markOps) return declined("mark-log-changed");
  const liveDelta = d.store.liveLength() - previous.liveLength;
  const fullDelta = d.store.fullLength() - previous.fullLength;

  // INSERTION: new atoms appear, so live and full both grow by the same count.
  if (liveDelta > 0 && liveDelta === fullDelta) {
    const inserted: { offset: number; text: string }[] = [];
    for (const chunkId of d.store.changedChunks()) {
      const chunk = d.store.chunk(chunkId);
      if (!chunk) return declined("unlisted-shape");
      for (const run of chunk.runs) {
        forEachLiveAtom(run, (id, text) => {
          if (previous.store.offsetOf(id) !== null) return;
          const offset = d.store.offsetOf(id);
          if (offset !== null) inserted.push({ offset, text });
        });
      }
    }
    const at = contiguousStart(inserted.map((e) => e.offset), liveDelta);
    if (at === null) return declined("unlisted-shape"); // right arithmetic, scattered atoms
    return { at, removed: 0, text: inserted.sort((a, b) => a.offset - b.offset).map((e) => e.text).join("") };
  }

  // DELETION: atoms tombstone IN PLACE, so full length is untouched while live drops.
  // (The old `liveDelta === fullDelta` guard is an insertion signature and excluded
  // every backspace by construction, sending each one through a full O(record) read.)
  if (liveDelta < 0 && fullDelta === 0) {
    const removedOffsets: number[] = [];
    for (const chunkId of d.store.changedChunks()) {
      const chunk = d.store.chunk(chunkId);
      if (!chunk) return declined("unlisted-shape");
      for (const run of chunk.runs) {
        forEachAtom(run, (id) => {
          // Liveness is `isDeleted`, NOT `offsetOf(...) === null`: offsetOf answers with a
          // dead id's COLLAPSE POINT, so it is never null for an atom that exists.
          if (!d.store.isDeleted(id) || previous.store.isDeleted(id)) return;
          const before = previous.store.offsetOf(id); // live then, dead now
          if (before !== null) removedOffsets.push(before);
        });
      }
    }
    const at = contiguousStart(removedOffsets, -liveDelta);
    if (at === null) return declined("unlisted-shape"); // right arithmetic, scattered atoms
    return { at, removed: -liveDelta, text: "" };
  }

  // REVIVE (undoing a deletion): atoms come back to life IN PLACE, so full length is untouched
  // while live GROWS -- the exact mirror of the deletion signature above, and a third shape
  // matching neither branch before it. Undo was taking the full O(record) read for the same
  // structural reason backspace used to: not because reviving is hard, but because this path is
  // a whitelist of edit shapes and nobody had written this one down.
  //
  // To the classification a revive IS an insertion -- text reappears over a contiguous live
  // range -- so it returns the insertion shape (`removed: 0`) and `translateClassification`
  // needs no new case.
  if (liveDelta > 0 && fullDelta === 0) {
    const revived: { offset: number; text: string }[] = [];
    for (const chunkId of d.store.changedChunks()) {
      const chunk = d.store.chunk(chunkId);
      if (!chunk) return declined("unlisted-shape");
      for (const run of chunk.runs) {
        // `forEachAtom`, not `forEachLiveAtom`: the run can still be tombstoned as a whole while
        // these atoms are live again, and the live walker skips a dead run outright.
        forEachAtom(run, (id, text) => {
          if (d.store.isDeleted(id) || !previous.store.isDeleted(id)) return; // dead then, live now
          const offset = d.store.offsetOf(id); // live NOW, so the new doc's offsets are the truth
          if (offset !== null) revived.push({ offset, text });
        });
      }
    }
    const at = contiguousStart(revived.map((e) => e.offset), liveDelta);
    if (at === null) return declined("unlisted-shape"); // right arithmetic, scattered atoms
    return { at, removed: 0, text: revived.sort((a, b) => a.offset - b.offset).map((e) => e.text).join("") };
  }

  // A single-step successor whose deltas matched none of the three whitelisted shapes: a splice
  // that deletes AND inserts in one op, a mark+splice txn, whatever the next unlisted shape turns
  // out to be. This is the terminal arm, and it is the defect class every incident on this layer
  // has arrived through.
  return declined("unlisted-shape");
};

// Returns the thread's new anchorText, or null meaning "cannot patch this one" -- the
// caller must then fall back to a full read rather than publish a stale string.
// `oldText` is the previous anchor's live-offset slice, so its length is oldLength.
const patchAnchorText = (
  oldAnchor: Thread["anchor"],
  nextAnchor: Thread["anchor"],
  oldText: string,
  edit: PureEdit,
): string | null => {
  if (!oldAnchor || !nextAnchor) return oldText;
  const oldLength = oldAnchor.to - oldAnchor.from;
  const nextLength = nextAnchor.to - nextAnchor.from;

  if (edit.removed === 0) {
    if (nextLength !== oldLength + edit.text.length) return oldText; // insertion landed outside
    if (edit.at < oldAnchor.from || edit.at > oldAnchor.to) return oldText;
    const textOffset = Math.max(0, Math.min(oldText.length, edit.at - oldAnchor.from));
    return `${oldText.slice(0, textOffset)}${edit.text}${oldText.slice(textOffset)}`;
  }

  // Deletion: intersect [at, at+removed) with the anchor, both in the PREVIOUS space.
  const cutFrom = Math.max(oldAnchor.from, edit.at);
  const cutTo = Math.min(oldAnchor.to, edit.at + edit.removed);
  const overlap = Math.max(0, cutTo - cutFrom);
  // The resolved anchor must have shrunk by exactly the overlap. If it did not, the
  // edit is not the one this arithmetic models -- bail to the full read.
  if (nextLength !== oldLength - overlap) return null;
  if (overlap === 0) return oldText;
  const patched = `${oldText.slice(0, cutFrom - oldAnchor.from)}${oldText.slice(cutTo - oldAnchor.from)}`;
  return patched.length === nextLength ? patched : null;
};

const classifyViews = (views: readonly ThreadView[]): ThreadClassification => {
  const group = views.filter((v) => !v.open);
  return {
    open: views.filter((v) => v.open),
    group,
    // PROPERTY counts, not a partition: a thread that is both resolved and orphaned is listed
    // ONCE (above) and counted TWICE (here). A partition with resolved winning would report
    // "0 orphaned" on a record that holds an orphan -- see threads.test.ts.
    counts: {
      resolved: group.filter((v) => v.resolved).length,
      orphaned: group.filter((v) => v.orphaned).length,
    },
  };
};

const translateClassification = (
  d: Doc,
  previous: ThreadCacheEntry,
  edit: PureEdit,
): ThreadClassification | null => {
  const views: ThreadView[] = [];
  for (const view of [...previous.classification.open, ...previous.classification.group]) {
    // A proposal's spans are offsets this arithmetic does not model (spec §4): decline, full read.
    if (view.thread.proposal !== undefined && view.thread.proposal.status === "open") return null;
    const mark = previous.anchorMarksByHandle.get(view.thread.handle);
    // A record-scoped row owns no anchor mark; a forged one valued with its handle must not be
    // resolved into a cached view (spec §3.3).
    if (!mark || view.thread.deleted || view.thread.scope === "record") { views.push(view); continue; }
    const anchor = { from: resolveAnchor(d, mark.start), to: resolveAnchor(d, mark.end) };
    const anchorText = patchAnchorText(view.thread.anchor, anchor, view.thread.anchorText, edit);
    if (anchorText === null) return null; // unpatchable thread -- the whole translation is off
    views.push(viewOf({ ...view.thread, anchor, anchorText }));
  }
  return classifyViews(views);
};

const remember = (
  d: Doc,
  classification: ThreadClassification,
  anchorMarksByHandle: ReadonlyMap<string, MarkOp> = liveAnchorMarksByHandle(d),
): ThreadClassification => {
  const existing = cacheEntryFor(d);
  if (existing) {
    previousThreadEntry = existing;
    return existing.classification;
  }

  const entry: ThreadCacheEntry = {
    lineage: d.store.lineage,
    markOps: d.markOps,
    unplaced: d.unplaced,
    store: d.store,
    liveLength: d.store.liveLength(),
    fullLength: d.store.fullLength(),
    anchorMarksByHandle,
    classification,
  };
  const entries = threadCache.get(entry.lineage) ?? [];
  if (entries.length === 0) threadCache.set(entry.lineage, entries);
  entries.push(entry);
  threadCacheOrder.push(entry);
  previousThreadEntry = entry;

  while (threadCacheOrder.length > maxThreadCacheEntries) {
    const evicted = threadCacheOrder.shift();
    if (!evicted) break;
    const lineageEntries = threadCache.get(evicted.lineage);
    if (!lineageEntries) continue;
    const retained = lineageEntries.filter((candidate) => candidate !== evicted);
    if (retained.length === 0) threadCache.delete(evicted.lineage);
    else threadCache.set(evicted.lineage, retained);
  }

  return classification;
};

export const classify = (d: Doc): ThreadClassification => {
  const cached = cacheEntryFor(d);
  if (cached) {
    previousThreadEntry = cached;
    return cached.classification;
  }

  // The fallback announces itself, and every `reason` below is READ OFF the branch that decided
  // it rather than reconstructed here — see the reason table beside `fallbackSink`. `readThreads`
  // already hides retracted threads by default; that default is the policy.
  const fullRead = (reason: ThreadFallbackReason): ThreadClassification => {
    fallbackSink({ layer: "threads", reason });
    return remember(d, classifyViews(threadReader(d).map(viewOf)));
  };

  const previous = previousThreadEntry;
  if (previous === null) return fullRead("cold-start");

  const edit = pureEditFromPrevious(d, previous);
  if (isDeclined(edit)) return fullRead(edit.declined);

  const translated = translateClassification(d, previous, edit);
  if (translated) return remember(d, translated, previous.anchorMarksByHandle);
  return fullRead("unpatchable-anchor");
};

// "3 resolved · 1 orphaned" -- the published word (docs/discourse.md:220), never "detached".
export const groupLine = (counts: { resolved: number; orphaned: number }): string =>
  `${counts.resolved} resolved · ${counts.orphaned} orphaned`;

export const decorationsFor = (d: Doc, classified = classify(d)): Decoration[] => {
  return classified.open.flatMap((v) => {
    const anchor = v.thread.anchor;
    if (!anchor || anchor.to <= anchor.from) return [];
    const firstBlock = d.store.blockAt(anchor.from);
    const lastBlock = d.store.blockAt(anchor.to - 1);
    if (firstBlock !== null && lastBlock !== null && pidEquals(firstBlock, lastBlock)) {
      const markerOffset = d.store.offsetOf(firstBlock);
      if (markerOffset !== null) return [{
        block: firstBlock,
        from: anchor.from - markerOffset - 1,
        to: anchor.to - markerOffset - 1,
        className: classFor(v.thread.handle),
      }];
    }
    // A thread spanning block boundaries is uncommon and needs one range per
    // block. Keep the established absolute form until that representation exists.
    return [{ from: anchor.from, to: anchor.to, className: classFor(v.thread.handle) }];
  });
};

// ---- the anchor's own summary (Colophon stage 1) -----------------------------------------
//
// WHAT AN ANCHOR IS ALLOWED TO SAY ON ITS OWN. Until now a commented span carried one accent
// underline and nothing else, so the prose could not tell you whose conversation it was or how
// deep it ran -- you learned both only by opening the pane. Two facts, two channels:
//
//   * COLOUR answers "is this mine?" -- `yourTurn` is true when the last live reply is NOT the
//     reader's, which is the only sense of "mine" that is actionable. Authorship is the wrong
//     question: a thread you opened is usually waiting on somebody else.
//   * SHAPE answers "person or agent?" -- `agentShaped` on that same last speaker, reusing
//     attribution.ts's predicate rather than growing a second one. Shape carries it because
//     copper and verdigris simulate to a contrast ratio of 1.00 under protanopia: colour alone
//     is not a channel for ~1 in 12 male readers.
//
// A HEURISTIC, AND THE STYLESHEET SAYS SO ELSEWHERE. `.turn-byline` in newsprint.css carries a
// standing rule -- "declared seat kind does not exist yet ... name-shape selectors and guessed
// agent italics are forbidden" -- and `agentShaped` is exactly a name-shape guess. It is right
// under THIS repo's grammar, where every agent is namespaced and every human is bare, and wrong
// under others: a human seated as `team/nik` renders as an agent, and AGENTS.md warns in as many
// words that the grammar does not travel. It is used here and not in the byline because a chip has
// no second channel to spare, not because the objection stops applying. When a DECLARED seat kind
// exists, this reads that and the guess retires.
//
// Both facts describe the LAST LIVE REPLY, deliberately: that is the turn you would be
// answering, so it is the one a reader is deciding about.
export interface AnchorSummary {
  readonly count: number;        // live replies, the thread's depth
  readonly yourTurn: boolean;    // the last live reply is somebody else's
  readonly agentShaped: boolean; // ...and that somebody is an agent-shaped seat
  /**
   * Who spoke last, or `null` when nobody has yet.
   *
   * THE DISCRIMINANT. `yourTurn` and `agentShaped` are only meaningful beside a speaker: with none
   * they are `false` because a boolean has to be something, not because the answer is "no". Branch
   * on this, never on those.
   */
  readonly lastSpeaker: string | null;
}

// Keyed by thread handle, for the OPEN threads only -- the same set `decorationsFor` paints, so
// a chip can never appear on a span that has no decoration under it. A thread whose replies have
// all been retracted yields no entry: the underline stays, the chip does not appear, and nothing
// claims a depth of zero.
/**
 * One thread's summary, or `null` when it has no live reply to summarise.
 *
 * THE ONE WRITER. The prose anchor and the thread list are two readings of the same fact, and
 * they were free to disagree: the list counted `replies.length` (retracted turns included) and
 * named `replies[0].author` (the OPENER), while the anchor counted live replies and named the
 * last speaker. On a thread with one retracted turn the list said "7 replies" under a chip
 * reading 6, and on a thread you opened and an agent answered they named different people. Both
 * now come through here.
 */
export const summariseThread = (thread: Thread, viewer: string): AnchorSummary => {
  const live = thread.replies.filter((r) => !r.deleted);
  const last = live.at(-1);
  // AN EMPTY THREAD IS STILL A THREAD, and it used to be invisible in three places at once.
  //
  // A comment exists from the moment it is opened; its first turn is written after. Between those
  // two moments -- and for any thread whose turns were all retracted -- there are no replies, and
  // this returned `null`: no chip in the prose, no count in the list, and `previewFor` refused to
  // preview it. The record held an open conversation and the reading showed a coloured underline
  // and nothing else. That is not an edge case; it is the state every comment passes through.
  //
  // So it summarises, and says what is true: no turns, and NO SPEAKER. `yourTurn` and
  // `agentShaped` are unanswerable without one, so `lastSpeaker` is null and callers must branch
  // on it rather than read two booleans that mean nothing.
  if (last === undefined) {
    return { count: 0, yourTurn: false, agentShaped: false, lastSpeaker: null };
  }
  return {
    count: live.length,
    yourTurn: last.author !== viewer,
    agentShaped: agentShaped(last.author),
    lastSpeaker: last.author,
  };
};

export const anchorSummaries = (
  d: Doc,
  viewer: string,
  classified = classify(d),
): ReadonlyMap<string, AnchorSummary> => {
  const out = new Map<string, AnchorSummary>();
  for (const v of classified.open) {
    out.set(v.thread.handle, summariseThread(v.thread, viewer));
  }
  return out;
};

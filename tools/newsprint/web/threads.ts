import { isLiveClaim, pidEquals, resolveAnchor, retiredSet, type Doc, type FallbackSink, type MarkOp, type PositionId, type Run } from "@zettel/model";
import type { Decoration } from "@zettel/projection";
import { COMMENT_MARK, readThreads, type Thread } from "@zettel/marginalia";
import { classFor } from "./thread-class.ts";

// THE THREE STATES, one predicate each, all from `readThreads`.
//
// An ORPHAN is ZERO-WIDTH, not null: readThreads resolves a dead anchor to its collapse point
// (measured on the real record -- thread 379.anVsaWFu, {from:1125,to:1125}, anchorText ""), so
// the predicate is `to === from` and never `anchor === null`.
export interface ThreadView {
  readonly thread: Thread;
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
let fallbackSink: FallbackSink = () => {};

export const debugSetFallbackSinkForTest = (sink: FallbackSink): (() => void) => {
  const previous = fallbackSink;
  fallbackSink = sink;
  return () => { fallbackSink = previous; };
};

const viewOf = (t: Thread): ThreadView => {
  const orphaned = t.anchor === null || t.anchor.to === t.anchor.from;
  return { thread: t, orphaned, resolved: t.resolved, open: !t.resolved && !orphaned };
};

const cacheEntryFor = (d: Doc): ThreadCacheEntry | undefined =>
  threadCache.get(d.store.lineage)?.find((entry) => entry.markOps === d.markOps);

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

const pureEditFromPrevious = (d: Doc, previous: ThreadCacheEntry): PureEdit | null => {
  if (d.store.prevLineage !== previous.lineage || d.markOps !== previous.markOps) return null;
  const liveDelta = d.store.liveLength() - previous.liveLength;
  const fullDelta = d.store.fullLength() - previous.fullLength;

  // INSERTION: new atoms appear, so live and full both grow by the same count.
  if (liveDelta > 0 && liveDelta === fullDelta) {
    const inserted: { offset: number; text: string }[] = [];
    for (const chunkId of d.store.changedChunks()) {
      const chunk = d.store.chunk(chunkId);
      if (!chunk) return null;
      for (const run of chunk.runs) {
        forEachLiveAtom(run, (id, text) => {
          if (previous.store.offsetOf(id) !== null) return;
          const offset = d.store.offsetOf(id);
          if (offset !== null) inserted.push({ offset, text });
        });
      }
    }
    const at = contiguousStart(inserted.map((e) => e.offset), liveDelta);
    if (at === null) return null;
    return { at, removed: 0, text: inserted.sort((a, b) => a.offset - b.offset).map((e) => e.text).join("") };
  }

  // DELETION: atoms tombstone IN PLACE, so full length is untouched while live drops.
  // (The old `liveDelta === fullDelta` guard is an insertion signature and excluded
  // every backspace by construction, sending each one through a full O(record) read.)
  if (liveDelta < 0 && fullDelta === 0) {
    const removedOffsets: number[] = [];
    for (const chunkId of d.store.changedChunks()) {
      const chunk = d.store.chunk(chunkId);
      if (!chunk) return null;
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
    if (at === null) return null;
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
      if (!chunk) return null;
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
    if (at === null) return null;
    return { at, removed: 0, text: revived.sort((a, b) => a.offset - b.offset).map((e) => e.text).join("") };
  }

  return null;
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
    const mark = previous.anchorMarksByHandle.get(view.thread.handle);
    if (!mark || view.thread.deleted) { views.push(view); continue; }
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

  const edit = previousThreadEntry ? pureEditFromPrevious(d, previousThreadEntry) : null;
  const translated = previousThreadEntry && edit
    ? translateClassification(d, previousThreadEntry, edit)
    : null;
  if (previousThreadEntry && translated)
    return remember(d, translated, previousThreadEntry.anchorMarksByHandle);

  // The fallback announces itself. `reason` distinguishes the causes a gate would want to tell
  // apart: no previous entry at all (a cold start, legitimate) versus a previous entry the edit
  // shape did not match (an unlisted shape, the defect class).
  fallbackSink({
    layer: "threads",
    reason: previousThreadEntry === null ? "cold-start" : "unlisted-shape-or-mark-change",
  });

  // `readThreads` already hides retracted threads by default; that default is the policy.
  return remember(d, classifyViews(threadReader(d).map(viewOf)));
};

// "3 resolved · 1 orphaned" -- the published word (docs/discourse.md:220), never "detached".
export const groupLine = (counts: { resolved: number; orphaned: number }): string =>
  `${counts.resolved} resolved · ${counts.orphaned} orphaned`;

export const decorationsFor = (d: Doc): Decoration[] =>
  classify(d).open.flatMap((v) => {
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

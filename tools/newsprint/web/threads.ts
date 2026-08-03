import { isLiveClaim, pidEquals, resolveAnchor, retiredSet, type Doc, type MarkOp, type PositionId, type Run } from "@zettel/model";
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

interface PureInsertion {
  readonly at: number;
  readonly length: number;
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

const forEachLiveAtom = (
  run: Run,
  visit: (id: PositionId, text: string) => void,
): void => {
  if (run.deleted) return;
  if (run.kind === "text") {
    for (let i = 0; i < run.text.length; i++)
      visit({ agent: run.startId.agent, counter: run.startId.counter + i }, atomText(run, i));
    return;
  }
  visit(run.id, atomText(run, 0));
};

const liveAnchorMarksByHandle = (d: Doc): ReadonlyMap<string, MarkOp> => {
  const retired = retiredSet(d.markOps);
  const marks = new Map<string, MarkOp>();
  for (const op of d.markOps) {
    if (op.type === COMMENT_MARK && op.action === "add" && isLiveClaim(op, retired)) marks.set(String(op.value), op);
  }
  return marks;
};

const pureInsertionFromPrevious = (d: Doc, previous: ThreadCacheEntry): PureInsertion | null => {
  if (d.store.prevLineage !== previous.lineage || d.markOps !== previous.markOps) return null;
  const liveDelta = d.store.liveLength() - previous.liveLength;
  const fullDelta = d.store.fullLength() - previous.fullLength;
  if (liveDelta <= 0 || liveDelta !== fullDelta) return null;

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

  if (inserted.length !== liveDelta) return null;
  inserted.sort((a, b) => a.offset - b.offset);
  const at = inserted[0]?.offset;
  if (at === undefined) return null;
  for (let i = 0; i < inserted.length; i++) {
    if (inserted[i]!.offset !== at + i) return null;
  }
  return { at, length: inserted.length, text: inserted.map((entry) => entry.text).join("") };
};

const patchAnchorText = (
  oldAnchor: Thread["anchor"],
  nextAnchor: Thread["anchor"],
  oldText: string,
  insertion: PureInsertion,
): string => {
  if (!oldAnchor || !nextAnchor) return oldText;
  const oldLength = oldAnchor.to - oldAnchor.from;
  const nextLength = nextAnchor.to - nextAnchor.from;
  if (nextLength !== oldLength + insertion.length) return oldText;
  if (insertion.at < oldAnchor.from || insertion.at > oldAnchor.to) return oldText;
  const textOffset = Math.max(0, Math.min(oldText.length, insertion.at - oldAnchor.from));
  return `${oldText.slice(0, textOffset)}${insertion.text}${oldText.slice(textOffset)}`;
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
  insertion: PureInsertion,
): ThreadClassification => {
  const views = [...previous.classification.open, ...previous.classification.group].map((view) => {
    const mark = previous.anchorMarksByHandle.get(view.thread.handle);
    if (!mark || view.thread.deleted) return view;
    const anchor = { from: resolveAnchor(d, mark.start), to: resolveAnchor(d, mark.end) };
    const thread: Thread = {
      ...view.thread,
      anchor,
      anchorText: patchAnchorText(view.thread.anchor, anchor, view.thread.anchorText, insertion),
    };
    return viewOf(thread);
  });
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

  const insertion = previousThreadEntry ? pureInsertionFromPrevious(d, previousThreadEntry) : null;
  if (previousThreadEntry && insertion)
    return remember(d, translateClassification(d, previousThreadEntry, insertion), previousThreadEntry.anchorMarksByHandle);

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

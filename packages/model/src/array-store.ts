// ─────────────────────────────────────────────────────────────────────────────
// arrayStore — COST CLASS: O(n) per read, except `offsetOf` / `isDeleted`, which share one scan
// per store version (an id lookup built on first use); `applySplice` rebuilds unconditionally.
//
// BY DESIGN, and not a gap. This is the ORACLE backend the differential harness proves `sumTree`
// against (packages/fuzz/src/differential.test.ts and its neighbours): its simplicity IS its
// correctness argument, and any incrementalization here would have to be verified against
// something, which is precisely the job it exists to do for someone else. Callers inherit the
// linear cost; PRODUCTION USES `sumTree` (`editor.ts:116` seeds it, `serialize.ts:53` deserializes
// into it), with `arrayStore` backing bounded island slot docs.
//
// The id lookup is the one exception (island slot docs are not always small: a paste into a large
// cell asked once per position); it answers every id, so there is still no fallback. It has
// NO fast path, hence no fallback site, hence no `FallbackSink` and no
// zero-fallback gate — the instrumentation rule is explicitly scoped to layers
// that HAVE a fast path (a layer that is unconditionally O(document) gets no sink and no gate;
// a sink here would report "always", which is a fact and not an alarm). Stated here so a
// future reader meets the fact instead of re-deriving it.
// ─────────────────────────────────────────────────────────────────────────────
import { pid, pidEquals, type PositionId } from "./ids.js";
import { runLength, liveLength as runLiveLength, type Run, type TextRun } from "./runs.js";
import { spliceRuns } from "./ops.js";
import type { RunStore, Chunk, ChunkId } from "./store.js";

// Helper: return {found, within} for a position id within a run (scans FULL space)
const runContains = (r: Run, id: PositionId): { found: boolean; within?: number } => {
  if (r.kind === "text") {
    const t = r as TextRun;
    if (t.startId.peer === id.peer) {
      const within = id.counter - t.startId.counter;
      if (within >= 0 && within < t.text.length) return { found: true, within };
    }
    return { found: false };
  }
  // Atom run (marker, island, inline-object)
  if (pidEquals(r.id, id)) return { found: true, within: 0 };
  return { found: false };
};

// Helper: extract the id for a position within a run (text: pid at offset, atom: the run's id)
const atomOrTextIdAt = (r: Run, i: number): PositionId => {
  if (r.kind === "text") {
    const t = r as TextRun;
    return pid(t.startId.peer, t.startId.counter + i);
  }
  return r.id;
};

// LIVE space: walk live positions, return id at live offset
const positionIdAt = (runs: readonly Run[], offset: number): PositionId => {
  let acc = 0;
  for (const r of runs) {
    if (r.deleted) continue; // dead runs contribute no live positions
    const len = runLength(r);
    if (offset < acc + len) return atomOrTextIdAt(r, offset - acc);
    acc += len;
  }
  throw new RangeError(`offset ${offset} out of range (live count ${acc})`);
};

// Where each id is: per peer, the runs' counter ranges in counter order, each with the live offset
// before its run. One scan, built the first time a store is asked for an id, so a paste asking
// once per position (ops.ts heldId) reads the runs once, not once per position.
interface Span { readonly lo: number; readonly len: number; readonly at: number; readonly fullAt: number; readonly run: Run }
const spansOf = (runs: readonly Run[]): ReadonlyMap<string, readonly Span[]> => {
  const byPeer = new Map<string, Span[]>();
  let at = 0;
  let fullAt = 0;
  for (const run of runs) {
    const len = runLength(run);
    if (len === 0) continue; // an empty text run holds no id, and would hide one sharing its start
    const { peer, counter } = atomOrTextIdAt(run, 0);
    const own = byPeer.get(peer) ?? [];
    byPeer.set(peer, own);
    own.push({ lo: counter, len, at, fullAt, run });
    at += runLiveLength(run);
    fullAt += len;
  }
  for (const own of byPeer.values()) own.sort((p, q) => p.lo - q.lo);
  return byPeer;
};
const spanOf = (spans: ReadonlyMap<string, readonly Span[]>, id: PositionId): Span | undefined => {
  const own = spans.get(id.peer) ?? [];
  let lo = 0, hi = own.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1, s = own[mid]!;
    if (id.counter < s.lo) hi = mid - 1;
    else if (id.counter >= s.lo + s.len) lo = mid + 1;
    else return s;
  }
  return undefined;
};

// LIVE space: nearest preceding marker id for a live offset (O(n) scan, skips dead runs).
// A marker AT `offset` itself doesn't count as preceding it — only markers strictly before.
const blockAt = (runs: readonly Run[], offset: number): PositionId | null => {
  let acc = 0;
  let last: PositionId | null = null;
  for (const r of runs) {
    if (r.deleted) continue;
    if (acc >= offset) break;
    if (r.kind === "marker") last = r.id;
    acc += runLength(r);
  }
  return last;
};

// IN-PLACE replacement of the single-position (atom) run identified by `id`. See
// RunStore.replaceRun's doc comment (store.ts) for the full contract. `arrayStore`
// is the trivial reference impl: find the run, validate, splice it in, bump version.
const replaceRun = (runs: readonly Run[], id: PositionId, newRun: Run): Run[] => {
  // Match by containment (not position 0) so a mid-text-run id yields the "text run
  // not supported" error, matching sumTree (the differential checks throw-parity).
  const idx = runs.findIndex((r) => {
    if (r.kind === "text") return r.startId.peer === id.peer && id.counter >= r.startId.counter && id.counter < r.startId.counter + r.text.length;
    return pidEquals(atomOrTextIdAt(r, 0), id);
  });
  if (idx === -1) throw new Error(`replaceRun: no run found with id ${id.peer}:${id.counter}`);
  const oldRun = runs[idx]!;
  if (oldRun.kind === "text") {
    throw new Error(`replaceRun: only single-position runs (marker/island/inline-object) are supported; got a text run at ${id.peer}:${id.counter}`);
  }
  if (newRun.kind === "text" || runLength(newRun) !== 1) {
    throw new Error(`replaceRun: newRun must be a single-position atom (marker/island/inline-object), not text or multi-position (got ${newRun.kind}, len ${runLength(newRun)})`);
  }
  if (!pidEquals(atomOrTextIdAt(newRun, 0), id)) {
    throw new Error(`replaceRun: newRun's id must equal the replaced run's id (${id.peer}:${id.counter})`);
  }
  const next = runs.slice();
  next[idx] = newRun;
  return next;
};

// The reference RunStore backend: wraps a flat readonly Run[]. Not a class (project rule) —
// a frozen closure object. One chunk ("root"), version bumped on each applySplice.
// `version` doubles as the store `epoch` (a whole-store monotonic counter — arrayStore
// has one chunk so its per-chunk version IS the store sequence number). `changed` is the
// single-step changedChunks delta: this trivial backend always reports its one `"root"`
// chunk as changed on any edit (an over-approximation is a correct HINT — completeness is
// what matters, not minimality; see the design spec's "changedChunks is a HINT" section),
// `[]` on the base store.
export const arrayStore = (runs: readonly Run[], version = 0, changed: readonly ChunkId[] = [], prevLineage: symbol | undefined = undefined): RunStore => {
  const lineage = Symbol("store"); // process-unique identity for THIS store version
  let built: ReadonlyMap<string, readonly Span[]> | undefined;
  const spans = () => (built ??= spansOf(runs));
  const store: RunStore = {
    liveLength: () => runs.reduce((n, r) => n + runLiveLength(r), 0),
    fullLength: () => runs.reduce((n, r) => n + runLength(r), 0),
    chunks: function* () {
      yield { id: "root", version, runs, liveLength: runs.reduce((n, r) => n + runLiveLength(r), 0) } satisfies Chunk;
    },
    chunk: (id) => id === "root" ? { id: "root", version, runs, liveLength: runs.reduce((n, r) => n + runLiveLength(r), 0) } : undefined,
    runs: () => runs,
    // O(n), slot-bounded, BY DESIGN -- this is the oracle backend (see the file header).
    runsFrom: function* (id) {
      let started = false;
      for (const r of runs) {
        if (!started) {
          if (!runContains(r, id).found) continue;
          started = true;
        }
        yield r;
      }
    },
    // O(n), BY DESIGN -- arrayStore is the oracle/slot-doc backend. The production outer-doc
    // SumTree implementation prunes island-free subtrees by summary.
    liveIslands: function* () {
      for (const r of runs) if (r.kind === "island" && r.deleted !== true) yield r;
    },
    positionIdAt: (o) => positionIdAt(runs, o),
    // LIVE offset for a live id; for a dead one, the collapse point (the live count before it).
    offsetOf: (id) => {
      const s = spanOf(spans(), id);
      return s === undefined ? null : s.run.deleted ? s.at : s.at + id.counter - s.lo;
    },
    fullOffsetOf: (id) => {
      const s = spanOf(spans(), id);
      return s === undefined ? null : s.fullAt + id.counter - s.lo;
    },
    isDeleted: (id) => spanOf(spans(), id)?.run.deleted === true,
    blockAt: (o) => blockAt(runs, o),
    epoch: () => version,
    lineage,
    prevLineage,
    changedChunks: () => changed,
    // Always []: every arrayStore holds exactly one chunk, "root", so none can vanish.
    removedChunks: () => [],
    applySplice: (deleteIds, reviveIds, livenessId, after, content) => arrayStore(spliceRuns(runs, deleteIds, reviveIds, livenessId, after, content), version + 1, ["root"], lineage),
    replaceRun: (id, newRun) => arrayStore(replaceRun(runs, id, newRun), version + 1, ["root"], lineage),
  };
  return Object.freeze(store);
};

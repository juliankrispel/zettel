// ─────────────────────────────────────────────────────────────────────────────
// arrayStore — COST CLASS: O(n) per read; `applySplice` rebuilds unconditionally.
//
// BY DESIGN, and not a gap. This is the ORACLE backend the differential harness proves `sumTree`
// against (packages/fuzz/src/differential.test.ts and its neighbours): its simplicity IS its
// correctness argument, and any incrementalization here would have to be verified against
// something, which is precisely the job it exists to do for someone else. Callers inherit the
// linear cost; PRODUCTION USES `sumTree` (`editor.ts:116` seeds it, `serialize.ts:53` deserializes
// into it), with `arrayStore` backing bounded island slot docs.
//
// It therefore has NO fast path, hence no fallback site, hence no `FallbackSink` and no
// zero-fallback gate — ADR 022's amended instrumentation clause is explicitly scoped to layers
// that HAVE a fast path ("a layer that is unconditionally O(record) ... gets no sink and no gate";
// a sink here would report "always", which is a fact and not an alarm). This layer was formally
// excluded from the 2026-08-03 fallback-observability sweep for that reason. Header stated so a
// future auditor meets the fact here instead of re-deriving it — see row 12 of
// docs/superpowers/audits/2026-08-03-keypress-fallback-audit.md.
// ─────────────────────────────────────────────────────────────────────────────
import { pid, pidEquals, type PositionId } from "./ids.js";
import { runLength, liveLength as runLiveLength, type Run, type TextRun } from "./runs.js";
import { spliceRuns } from "./ops.js";
import type { RunStore, Chunk, ChunkId } from "./store.js";

// Helper: return {found, within} for a position id within a run (scans FULL space)
const runContains = (r: Run, id: PositionId): { found: boolean; within?: number } => {
  if (r.kind === "text") {
    const t = r as TextRun;
    if (t.startId.agent === id.agent) {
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
    return pid(t.startId.agent, t.startId.counter + i);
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

// LIVE space for live ids, collapse-point for dead ids: scans FULL space, returns LIVE offset
const offsetOf = (runs: readonly Run[], id: PositionId): number | null => {
  let acc = 0;
  for (const r of runs) {
    const here = runContains(r, id); // does this run cover `id`? (agent+counter range for text, id equality for atoms)
    if (here.found) {
      if (r.deleted) return acc; // collapse point: live count before the dead id
      return r.kind === "text" ? acc + (here.within ?? 0) : acc; // live position's own offset
    }
    acc += runLiveLength(r);
  }
  return null;
};

// FULL space: check if id is in a deleted run
const isDeleted = (runs: readonly Run[], id: PositionId): boolean => {
  for (const r of runs) if (runContains(r, id).found) return r.deleted === true;
  return false;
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
    if (r.kind === "text") return r.startId.agent === id.agent && id.counter >= r.startId.counter && id.counter < r.startId.counter + r.text.length;
    return pidEquals(atomOrTextIdAt(r, 0), id);
  });
  if (idx === -1) throw new Error(`replaceRun: no run found with id ${id.agent}:${id.counter}`);
  const oldRun = runs[idx]!;
  if (oldRun.kind === "text") {
    throw new Error(`replaceRun: only single-position runs (marker/island/inline-object) are supported; got a text run at ${id.agent}:${id.counter}`);
  }
  if (newRun.kind === "text" || runLength(newRun) !== 1) {
    throw new Error(`replaceRun: newRun must be a single-position atom (marker/island/inline-object), not text or multi-position (got ${newRun.kind}, len ${runLength(newRun)})`);
  }
  if (!pidEquals(atomOrTextIdAt(newRun, 0), id)) {
    throw new Error(`replaceRun: newRun's id must equal the replaced run's id (${id.agent}:${id.counter})`);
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
    offsetOf: (id) => offsetOf(runs, id),
    isDeleted: (id) => isDeleted(runs, id),
    blockAt: (o) => blockAt(runs, o),
    epoch: () => version,
    lineage,
    prevLineage,
    changedChunks: () => changed,
    applySplice: (deleteIds, reviveIds, livenessId, after, content) => arrayStore(spliceRuns(runs, deleteIds, reviveIds, livenessId, after, content), version + 1, ["root"], lineage),
    replaceRun: (id, newRun) => arrayStore(replaceRun(runs, id, newRun), version + 1, ["root"], lineage),
  };
  return Object.freeze(store);
};

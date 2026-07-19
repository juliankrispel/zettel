import {
  cellKey, liveRowIds, liveColIds, arrayStore, resolveAnchor, pidEquals, liveLength as runLiveLength,
  type ChunkId, type Doc, type PositionId, type Run,
} from "@zettel/model";
import type { ProjTree } from "./tree.js";
import { assembleForest, type SegItem } from "./segment.js";
import { createIncrementalMarkIndex, type IncrementalMarkIndex, type MarkIndex } from "./mark-index.js";
import { project as projectPure } from "./project.js";

export interface Projector {
  project(doc: Doc): ProjTree;
  recomputes(): number; // chunks recomputed on the last project() call
}

interface CacheEntry {
  readonly version: number;
  readonly runs: readonly Run[]; // kept so a future dirty pass can tighten `splicedFrom` (see commonPrefixLiveLength)
  readonly items: readonly SegItem[];
}

const chunkLiveLength = (runs: readonly Run[]): number => runs.reduce((n, r) => n + runLiveLength(r), 0);

// Yield live positions' ids, in doc order, skipping tombstones — the atom
// granularity a mark anchor actually resolves to (one id per character for text,
// one id for marker/inline-object/island). Mirrors array-store.ts's
// atomOrTextIdAt/positionIdAt id derivation (startId.counter + i for text runs).
function* liveIdsOf(runs: readonly Run[]): Generator<PositionId> {
  for (const r of runs) {
    if (r.deleted) continue;
    if (r.kind === "text") {
      for (let i = 0; i < r.text.length; i++) yield { agent: r.startId.agent, counter: r.startId.counter + i };
    } else {
      yield r.id;
    }
  }
}

// How many LIVE positions, counted from the start of this chunk, are IDENTICAL
// (same PositionId, in order) between `oldRuns` and `newRuns`. Used to TIGHTEN
// `splicedFrom` beyond a dirty chunk's coarse `lo`: a chunk can be up to
// LEAF_TARGET positions wide (or, for arrayStore, the WHOLE doc), so the true
// edit can land anywhere inside it — `lo` alone is a correct but often very loose
// lower bound. Position ids are never reused (fresh from an allocator), so a
// longest-common-prefix walk can't overshoot past the true edit point by
// coincidental collision — the first index where the ids differ IS the edit's
// start. Early-exits at the first mismatch: O(edit's own depth into the chunk),
// not O(chunk size). Purely a PERFORMANCE tightening — `chunk.lo` alone (used
// when there's no cached `runs` to diff against, e.g. a brand-new chunk id) is
// already a correct, if coarser, bound; see mark-index.ts's `sync` for why any
// safe lower bound is sufficient for correctness.
const commonPrefixLiveLength = (oldRuns: readonly Run[], newRuns: readonly Run[]): number => {
  const a = liveIdsOf(oldRuns);
  const b = liveIdsOf(newRuns);
  let p = 0;
  for (;;) {
    const na = a.next();
    const nb = b.next();
    if (na.done || nb.done) return p;
    if (!pidEquals(na.value, nb.value)) return p;
    p++;
  }
};

// Rebuild one chunk's SegItem[] from its runs, resolving attrs via the mark index
// (attrsAt(offset) is defined to equal attributesAt(doc, offset) exactly — Task 5's
// contract) rather than re-walking doc.markOps per character. Mirrors segment.ts's
// per-run item shape so the output slots into assembleForest unchanged.
const buildChunkItems = (runs: readonly Run[], chunkLo: number, idx: MarkIndex): SegItem[] => {
  const items: SegItem[] = [];
  let offset = chunkLo;
  for (const r of runs) {
    if (r.deleted) continue; // tombstone: invisible to projection, no offset advance
    if (r.kind === "marker") {
      const attrs = idx.attrsAt(offset);
      const blockType = typeof attrs["blockType"] === "string" ? (attrs["blockType"] as string) : r.markerType;
      const parentAttr = attrs["parent"];
      const parent = parentAttr === "root" ? undefined : (parentAttr as PositionId | undefined) ?? r.parent;
      items.push({ kind: "marker", block: { id: r.id, blockType, parent } });
      offset += 1;
      continue;
    }
    if (r.kind === "inline-object") {
      items.push({ kind: "inline", node: { kind: "inline-object", id: r.id, objectType: r.objectType, props: r.props } });
      offset += 1;
      continue;
    }
    if (r.kind === "island") {
      let slots: Record<string, ProjTree> = {};
      let grid: ProjTree[][] | undefined;
      if (r.islandType === "table") {
        const rowIds = liveRowIds(r), colIds = liveColIds(r);
        grid = rowIds.map((rowId) => colIds.map((colId) => projectPure(r.slots[cellKey(rowId, colId)] ?? { store: arrayStore([]), markOps: [] })));
      } else {
        for (const [slotId, slotDoc] of Object.entries(r.slots)) slots[slotId] = projectPure(slotDoc);
      }
      items.push({ kind: "inline", node: grid ? { kind: "island", id: r.id, islandType: r.islandType, props: r.props, slots, grid } : { kind: "island", id: r.id, islandType: r.islandType, props: r.props, slots } });
      offset += 1;
      continue;
    }
    // text: one inline item per character (pre-seam-merge; assembleForest coalesces).
    for (let i = 0; i < r.text.length; i++) {
      const ch = r.text[i]!;
      const attrs = idx.attrsAt(offset++);
      items.push({ kind: "inline", node: { kind: "text", text: ch, attrs } });
    }
  }
  return items;
};

// projector(): a stateful, per-chunk-memoized wrapper around `project` that is
// bit-identical to `project(doc)` after every op. Cache key: chunk id -> {version,
// items}. Dirty detection is DELTA-DRIVEN, not fingerprint-based (see "The enabling
// theorem" in docs/m2-incremental-redesign.md): a chunk's projected content changes
// iff (a) its runs changed (store `version` bumped — "splice-dirty"), or (b) a mark
// op whose resolved interval overlaps it was added/removed since the last call
// ("mark-dirty"). `doc.markOps` is APPEND-ONLY (add/removeMark, turnInto, indent all
// append a MarkOp), so the mark delta between calls is exactly the new tail
// `markOps.slice(prevMarkOpCount)` — no need to re-derive coverage for marks that
// existed on the previous call, and no need to fingerprint every chunk to find out
// which ones a mark touches. No classes — a factory closing over mutable cache
// state, returning a frozen object.
export const projector = (): Projector => {
  let cache = new Map<ChunkId, CacheEntry>(); // chunk id -> {version, items}; version doubles as "prevChunkVersion"
  let prevMarkOpCount = 0;
  let markIndex: IncrementalMarkIndex | null = null; // built on the first call, synced thereafter (Task 9)
  let lastRecomputes = 0;

  const project = (doc: Doc): ProjTree => {
    // Pass 1: materialize chunk list with live-offset bounds [lo, hi) — needed both
    // for splice-dirty (version diff) and for mark-dirty (interval-overlap test).
    // O(chunks); replaces the old O(chunks) loop that ALSO paid for a fingerprint.
    const chunks: { id: ChunkId; runs: readonly Run[]; version: number; lo: number; hi: number }[] = [];
    let lo = 0;
    for (const chunk of doc.store.chunks()) {
      const hi = lo + chunkLiveLength(chunk.runs);
      chunks.push({ id: chunk.id, runs: chunk.runs, version: chunk.version, lo, hi });
      lo = hi;
    }

    // Splice-dirty: new chunk id, or version bumped vs the cached entry. Tracked
    // separately from mark-dirty below — the mark index's sync (Mechanism 2) only
    // cares about chunks whose RUNS actually changed, not ones dirtied solely by
    // an overlapping mark add/remove (those never move any anchor).
    const spliceDirty = new Set<ChunkId>();
    for (const c of chunks) {
      const cached = cache.get(c.id);
      if (!cached || cached.version !== c.version) spliceDirty.add(c.id);
    }
    const dirty = new Set<ChunkId>(spliceDirty);

    // Mark-dirty: resolve ONLY the new ops appended since the last call (markOps is
    // append-only), and dirty every chunk each one's resolved [s,e) overlaps. Anchors
    // are resolved directly (resolveAnchor is O(1) dispatch + a doc.store lookup, no
    // prebuilt index needed).
    const newOps = doc.markOps.slice(prevMarkOpCount);
    for (const op of newOps) {
      const s = resolveAnchor(doc, op.start);
      const e = resolveAnchor(doc, op.end);
      for (const c of chunks) {
        if (s < c.hi && e > c.lo) dirty.add(c.id); // half-open overlap: s < hi && e > lo
      }
    }

    // Advance the mark index: the first call builds it fresh from `doc` (nothing to
    // sync from yet); every later call syncs it via mark-append + a splice
    // re-resolve boundary. `splicedFrom` is a SAFE LOWER BOUND on where this call's
    // edit(s) began: chunk.lo of the FIRST splice-dirty chunk (in doc order) is
    // always safe (every chunk before it is, by definition, unchanged — same
    // version — so its cumulative live length is identical in the old and new
    // doc), TIGHTENED by commonPrefixLiveLength when we still have that chunk's
    // previous `runs` to diff against (the common case — chunk ids are stable
    // ~85% of keystrokes). createIncrementalMarkIndex's sync re-resolves (not
    // arithmetic-shifts) every cached boundary >= this bound and leaves everything
    // below it untouched — see mark-index.ts's header comment for why any safe
    // lower bound (tight or not) is sufficient for CORRECTNESS; tightening it here
    // is purely a performance win (fewer boundaries re-resolved per keystroke).
    if (markIndex === null) {
      markIndex = createIncrementalMarkIndex(doc);
    } else {
      let splicedFrom: number | null = null;
      for (const c of chunks) {
        if (spliceDirty.has(c.id)) {
          const prevEntry = cache.get(c.id);
          splicedFrom = prevEntry ? c.lo + commonPrefixLiveLength(prevEntry.runs, c.runs) : c.lo;
          break;
        }
      }
      markIndex.sync(doc, { newOps, splicedFrom });
    }
    const idx: MarkIndex = markIndex;

    const nextCache = new Map<ChunkId, CacheEntry>();
    const allItems: SegItem[] = [];
    let recomputeCount = 0;
    for (const c of chunks) {
      const isDirty = dirty.has(c.id);
      const items = isDirty ? buildChunkItems(c.runs, c.lo, idx) : cache.get(c.id)!.items;
      if (isDirty) recomputeCount++;
      nextCache.set(c.id, { version: c.version, runs: c.runs, items });
      allItems.push(...items);
    }

    cache = nextCache; // evicts any chunk id absent from this pass
    prevMarkOpCount = doc.markOps.length;
    lastRecomputes = recomputeCount;
    return assembleForest(allItems);
  };

  return Object.freeze({ project, recomputes: () => lastRecomputes });
};

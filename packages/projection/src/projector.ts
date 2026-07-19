import {
  cellKey, liveRowIds, liveColIds, arrayStore, resolveAnchor, liveLength as runLiveLength,
  type ChunkId, type Doc, type PositionId, type Run,
} from "@zettel/model";
import type { ProjTree } from "./tree.js";
import { assembleForest, type SegItem } from "./segment.js";
import { buildMarkIndex, type MarkIndex } from "./mark-index.js";
import { project as projectPure } from "./project.js";

export interface Projector {
  project(doc: Doc): ProjTree;
  recomputes(): number; // chunks recomputed on the last project() call
}

interface CacheEntry {
  readonly version: number;
  readonly items: readonly SegItem[];
}

const chunkLiveLength = (runs: readonly Run[]): number => runs.reduce((n, r) => n + runLiveLength(r), 0);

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

    // Splice-dirty: new chunk id, or version bumped vs the cached entry.
    const dirty = new Set<ChunkId>();
    for (const c of chunks) {
      const cached = cache.get(c.id);
      if (!cached || cached.version !== c.version) dirty.add(c.id);
    }

    // Mark-dirty: resolve ONLY the new ops appended since the last call (markOps is
    // append-only), and dirty every chunk each one's resolved [s,e) overlaps. Anchors
    // are resolved directly (resolveAnchor is O(1) dispatch + a doc.store lookup, no
    // prebuilt index needed) — building the full MarkIndex is deferred to the rebuild
    // step below, and skipped entirely when nothing ends up dirty.
    const newOps = doc.markOps.slice(prevMarkOpCount);
    for (const op of newOps) {
      const s = resolveAnchor(doc, op.start);
      const e = resolveAnchor(doc, op.end);
      for (const c of chunks) {
        if (s < c.hi && e > c.lo) dirty.add(c.id); // half-open overlap: s < hi && e > lo
      }
    }

    // Rebuild only the dirty chunks (resolving attrs via a freshly-built MarkIndex,
    // built once and reused across every dirty chunk this pass); reuse cached items
    // for every clean chunk. Built lazily — if nothing is dirty (e.g. re-projecting
    // an unchanged doc), no MarkIndex is built at all.
    const idx: MarkIndex | undefined = dirty.size > 0 ? buildMarkIndex(doc) : undefined;

    const nextCache = new Map<ChunkId, CacheEntry>();
    const allItems: SegItem[] = [];
    let recomputeCount = 0;
    for (const c of chunks) {
      const isDirty = dirty.has(c.id);
      const items = isDirty ? buildChunkItems(c.runs, c.lo, idx!) : cache.get(c.id)!.items;
      if (isDirty) recomputeCount++;
      nextCache.set(c.id, { version: c.version, items });
      allItems.push(...items);
    }

    cache = nextCache; // evicts any chunk id absent from this pass
    prevMarkOpCount = doc.markOps.length;
    lastRecomputes = recomputeCount;
    return assembleForest(allItems);
  };

  return Object.freeze({ project, recomputes: () => lastRecomputes });
};

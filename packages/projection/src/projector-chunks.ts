import {
  resolveAnchorInStore,
  type Anchor, type ChunkId, type Doc, type MarkStore, type Run, type Schema,
} from "@zettel/model";
import type { InlineNode, ProjTree } from "./tree.js";
import { key as blockKey, segmentRuns, type RawBlock, type SegItem } from "./segment.js";
import { project as projectPure } from "./project.js";
import { phaseAdd, phaseStart, reportProjectorFallback } from "./projector-phases.js";

// A chunk's items decomposed at its own local marker boundaries: `leading` continues
// whichever block was already open before the chunk; each `piece` opens a new block.
export interface ChunkSegments {
  readonly leading: readonly InlineNode[];
  readonly pieces: readonly { readonly block: RawBlock; readonly inline: readonly InlineNode[] }[];
}

export interface ChunkShape {
  readonly leadingEmpty: boolean;
  readonly pieceKeys: readonly string[];
}

export interface ChunkCacheEntry {
  readonly version: number;
  readonly items: readonly SegItem[];
  readonly segments: ChunkSegments;
  readonly shape: ChunkShape;
}

export interface ChunkAt {
  readonly id: ChunkId;
  readonly runs: readonly Run[];
  readonly version: number;
  readonly lo: number;
  readonly hi: number;
}

export interface ChunkDelta {
  readonly dirty: ReadonlySet<ChunkId>;
  readonly dirtyChunks: readonly ChunkAt[];
  readonly goneChunks: readonly ChunkId[];
  readonly shapeMoved: boolean;
  readonly resetReason: string | null;
  readonly recomputeCount: number;
  readonly cache: ReadonlyMap<ChunkId, ChunkCacheEntry>;
}

export interface ChunkStage {
  update(
    doc: Doc,
    markerChunkOf: (blockKey: string) => ChunkId | undefined,
    onForeignLineage: () => void,
  ): ChunkDelta;
  reset(): void;
}

const segmentChunkItems = (items: readonly SegItem[]): ChunkSegments => {
  const leading: InlineNode[] = [];
  const pieces: { block: RawBlock; inline: InlineNode[] }[] = [];
  let current: InlineNode[] | null = null;
  for (const item of items) {
    if (item.kind === "marker") {
      const inline: InlineNode[] = [];
      pieces.push({ block: item.block, inline });
      current = inline;
      continue;
    }
    (current ?? leading).push(item.node);
  }
  return { leading, pieces };
};

const chunkShape = (s: ChunkSegments): ChunkShape =>
  ({ leadingEmpty: s.leading.length === 0, pieceKeys: s.pieces.map((p) => blockKey(p.block.id)) });

const shapeEqual = (a: ChunkShape, b: ChunkShape): boolean =>
  a.leadingEmpty === b.leadingEmpty && a.pieceKeys.length === b.pieceKeys.length &&
  a.pieceKeys.every((k, i) => k === b.pieceKeys[i]);

const firstChunkIndexAfter = (chunks: readonly { readonly hi: number }[], s: number): number => {
  let lo = 0, hi = chunks.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (chunks[mid]!.hi > s) hi = mid; else lo = mid + 1;
  }
  return lo;
};

const buildChunkItems = (
  doc: Doc,
  runs: readonly Run[],
  chunkLo: number,
  chunkHi: number,
  projectSlot: (d: Doc) => ProjTree,
  schema: Schema,
  anchorCache: Map<Anchor, number>,
): SegItem[] => {
  if (chunkLo === chunkHi) return [];
  const t0Overlap = phaseStart();
  const slice = doc.marks.slice(doc.store, chunkLo, chunkHi, anchorCache);
  phaseAdd("pass2_overlap", t0Overlap);
  const t0Fold = phaseStart();
  const items = segmentRuns(runs, chunkLo, slice, { schema, projectSlot });
  phaseAdd("pass2_fold", t0Fold);
  return items;
};

/** Stages 1 & 2 of incremental projection: lineage guard, splice/mark dirty chunk detection,
 *  per-chunk MarkSlice item cache, local boundary decomposition, and slot-doc memoization. */
export const createChunkStage = (schema: Schema): ChunkStage => {
  let cache = new Map<ChunkId, ChunkCacheEntry>();
  let lastLineage: symbol | undefined = undefined;
  let lastMarks: MarkStore | undefined = undefined;
  // Keyed on immutable slot Doc identity; sound across lineages and GC-safe via WeakMap.
  const slotMemo = new WeakMap<Doc, ProjTree>();
  const projectSlot = (d: Doc): ProjTree => {
    const hit = slotMemo.get(d);
    if (hit !== undefined) return hit;
    const tree = projectPure(d, undefined, { schema });
    slotMemo.set(d, tree);
    return tree;
  };

  const reset = (): void => {
    cache = new Map();
    lastLineage = undefined;
    lastMarks = undefined;
  };

  const update = (
    doc: Doc,
    markerChunkOf: (key: string) => ChunkId | undefined,
    onForeignLineage: () => void,
  ): ChunkDelta => {
    let builtChunks: ChunkAt[] | undefined;
    const allChunks = (): ChunkAt[] => {
      if (builtChunks) return builtChunks;
      const t0Pass1 = phaseStart();
      builtChunks = [];
      let lo = 0;
      for (const chunk of doc.store.chunks()) {
        const hi = lo + chunk.liveLength;
        builtChunks.push({ id: chunk.id, runs: chunk.runs, version: chunk.version, lo, hi });
        lo = hi;
      }
      phaseAdd("pass1_chunklist", t0Pass1);
      return builtChunks;
    };
    const chunkList = (ids: ReadonlySet<ChunkId>): ChunkAt[] => {
      if (builtChunks) return builtChunks.filter((c) => ids.has(c.id));
      const out: ChunkAt[] = [];
      for (const id of ids) {
        const chunk = doc.store.chunk(id);
        const first = chunk?.runs[0];
        const lo = first && doc.store.offsetOf(first.kind === "text" ? first.startId : first.id);
        if (!chunk || lo === undefined || lo === null) return allChunks().filter((c) => ids.has(c.id));
        out.push({ id, runs: chunk.runs, version: chunk.version, lo, hi: lo + chunk.liveLength });
      }
      return out.sort((a, b) => a.lo - b.lo);
    };

    const t0Splice = phaseStart();
    const lineage = doc.store.lineage;
    let resetReason: string | null = null;
    const markDelta = lastMarks === undefined ? null : doc.marks.opsSince(lastMarks);
    if (lastLineage !== undefined && (
      (lineage !== lastLineage && doc.store.prevLineage !== lastLineage) ||
      markDelta === null
    )) {
      onForeignLineage();
      resetReason = "foreign-lineage";
    }

    let spliceDirty: Set<ChunkId>;
    let removedIds: readonly ChunkId[] | undefined;
    if (lastLineage !== undefined && lineage === lastLineage) {
      removedIds = [];
      spliceDirty = new Set<ChunkId>();
    } else if (lastLineage !== undefined && doc.store.prevLineage === lastLineage) {
      spliceDirty = new Set(doc.store.changedChunks());
      removedIds = doc.store.removedChunks();
    } else {
      reportProjectorFallback("unverified-successor");
      spliceDirty = new Set<ChunkId>();
      for (const c of allChunks()) {
        const cached = cache.get(c.id);
        if (!cached || cached.version !== c.version) spliceDirty.add(c.id);
      }
    }
    lastLineage = lineage;
    const dirty = new Set<ChunkId>(spliceDirty);
    phaseAdd("splice_dirty", t0Splice);

    // Mark-dirty: resolve only ops appended since last pass via MarkStore.opsSince.
    const newOps = lastMarks === undefined ? [] : (markDelta ?? []);
    const t0Mark = phaseStart();
    const markerChunk = (s: number): ChunkId | undefined => {
      if (removedIds === undefined) return undefined;
      const cid = markerChunkOf(blockKey(doc.store.positionIdAt(s)));
      return cid === undefined || removedIds.includes(cid) ? undefined : cid;
    };
    const anchorCache = new Map<Anchor, number>();
    const anchorAt = (a: Anchor): number => {
      let v = anchorCache.get(a);
      if (v === undefined) anchorCache.set(a, (v = resolveAnchorInStore(doc.store, a)));
      return v;
    };
    for (const op of newOps) {
      const s = anchorAt(op.start);
      const e = anchorAt(op.end);
      const own = e === s + 1 ? markerChunk(s) : undefined;
      if (own !== undefined) { dirty.add(own); continue; }
      const chunks = allChunks();
      let i = firstChunkIndexAfter(chunks, s);
      while (i < chunks.length && chunks[i]!.lo < e) {
        dirty.add(chunks[i]!.id);
        i++;
      }
    }
    phaseAdd("mark_dirty", t0Mark);

    const t0Pass2 = phaseStart();
    let recomputeCount = 0;
    let shapeMoved = false;
    const dirtyChunks = chunkList(dirty);
    for (const c of dirtyChunks) {
      const items = buildChunkItems(doc, c.runs, c.lo, c.hi, projectSlot, schema, anchorCache);
      const segments = segmentChunkItems(items);
      const shape = chunkShape(segments);
      const oldShape = cache.get(c.id)?.shape;
      if (!oldShape || !shapeEqual(oldShape, shape)) shapeMoved = true;
      cache.set(c.id, { version: c.version, items, segments, shape });
      recomputeCount++;
    }
    phaseAdd("pass2_total", t0Pass2);
    lastMarks = doc.marks;

    let goneChunks = removedIds;
    if (goneChunks === undefined) {
      const ids = new Set(allChunks().map((c) => c.id));
      goneChunks = [...cache.keys()].filter((id) => !ids.has(id));
    }
    if (goneChunks.length > 0) shapeMoved = true;
    for (const id of goneChunks) cache.delete(id);

    return { dirty, dirtyChunks, goneChunks, shapeMoved, resetReason, recomputeCount, cache };
  };

  return { update, reset };
};

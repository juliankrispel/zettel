import {
  cellKey, liveRowIds, liveColIds, arrayStore, resolveAnchor, pidEquals, liveLength as runLiveLength,
  type ChunkId, type Doc, type PositionId, type Run,
} from "@zettel/model";
import type { InlineNode, ProjTree } from "./tree.js";
import { IMPLICIT, key as blockKey, buildForest, mergeInline, type AssembledBlock, type RawBlock, type SegItem } from "./segment.js";
import { createIncrementalMarkIndex, type IncrementalMarkIndex, type MarkIndex } from "./mark-index.js";
import { project as projectPure } from "./project.js";

export interface Projector {
  project(doc: Doc): ProjTree;
  recomputes(): number; // chunks recomputed on the last project() call
  blockRecomputes(): number; // blocks re-assembled on the last project() call (Task 10)
}

// A chunk's items, decomposed at its OWN local marker boundaries (Mechanism 3 —
// block-incremental assembly). `leading` is the inline run before this chunk's
// first local marker — it CONTINUES whichever block was already open when this
// chunk started (there may be none, e.g. genuinely the first content in the doc,
// in which case it seeds the IMPLICIT paragraph; or the chunk may have no marker
// at all, in which case `leading` is the chunk's ENTIRE inline content and
// `pieces` is empty). Each entry in `pieces` is a marker local to this chunk
// STARTING a new block, together with that block's inline content up to the next
// local marker or the end of the chunk. Purely a structural decomposition of this
// chunk's own items — never looks at any other chunk — so it's correct to compute
// once at chunk-(re)build time and reuse verbatim while the chunk stays clean.
interface ChunkSegments {
  readonly leading: readonly InlineNode[];
  readonly pieces: readonly { readonly block: RawBlock; readonly inline: readonly InlineNode[] }[];
}

const segmentChunkItems = (items: readonly SegItem[]): ChunkSegments => {
  const leading: InlineNode[] = [];
  const pieces: { block: RawBlock; inline: InlineNode[] }[] = [];
  let current: InlineNode[] | null = null; // null while still filling `leading`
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

interface CacheEntry {
  readonly version: number;
  readonly runs: readonly Run[]; // kept so a future dirty pass can tighten `splicedFrom` (see commonPrefixLiveLength)
  readonly items: readonly SegItem[];
  readonly segments: ChunkSegments;
}

// Per-block cache (Mechanism 3): the seam-merged inline content assembled for one
// block, keyed by the block's marker id (or the single IMPLICIT sentinel key for
// the doc's leading, marker-less block). Reused verbatim whenever NONE of the
// block's contributing chunks are dirty this call — see the dirty-propagation
// note in `project` for why that's always safe (a block whose id/contents could
// have changed always has at least one contributing chunk in the dirty set).
interface BlockCacheEntry {
  readonly inline: readonly InlineNode[];
}

// One binary search per new mark op (Task 8 review, Low finding): chunks are in
// document order with monotonically increasing `lo`/`hi` (chunk i+1's lo === chunk
// i's hi), so "first chunk whose hi > s" is a valid sorted-search key. Replaces a
// linear scan of ALL chunks per mark op with O(log chunks + overlapped-chunks).
const firstChunkIndexAfter = (chunks: readonly { readonly hi: number }[], s: number): number => {
  let lo = 0, hi = chunks.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (chunks[mid]!.hi > s) hi = mid; else lo = mid + 1;
  }
  return lo;
};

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
  let blockCache = new Map<string, BlockCacheEntry>(); // block key -> seam-merged inline (Task 10)
  let prevMarkOpCount = 0;
  let markIndex: IncrementalMarkIndex | null = null; // built on the first call, synced thereafter (Task 9)
  let lastRecomputes = 0;
  let lastBlockRecomputes = 0;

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
    // prebuilt index needed). Chunks are visited via `firstChunkIndexAfter`'s binary
    // search + a forward walk bounded by `e`, not a full linear scan (Task 8 review,
    // Low finding) — O(log chunks + overlapped) per op instead of O(chunks).
    const newOps = doc.markOps.slice(prevMarkOpCount);
    for (const op of newOps) {
      const s = resolveAnchor(doc, op.start);
      const e = resolveAnchor(doc, op.end);
      let i = firstChunkIndexAfter(chunks, s); // first chunk with hi > s
      while (i < chunks.length && chunks[i]!.lo < e) { // chunks sorted by lo: lo >= e means no further overlap
        dirty.add(chunks[i]!.id);
        i++;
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

    // Pass 2: rebuild dirty chunks' SegItem[] (and their local block decomposition —
    // Mechanism 3), reuse cached entries for clean chunks. O(dirty chunks' content).
    const nextCache = new Map<ChunkId, CacheEntry>();
    let recomputeCount = 0;
    for (const c of chunks) {
      const isDirty = dirty.has(c.id);
      if (isDirty) {
        const items = buildChunkItems(c.runs, c.lo, idx);
        nextCache.set(c.id, { version: c.version, runs: c.runs, items, segments: segmentChunkItems(items) });
        recomputeCount++;
      } else {
        nextCache.set(c.id, cache.get(c.id)!);
      }
    }
    cache = nextCache; // evicts any chunk id absent from this pass
    prevMarkOpCount = doc.markOps.length;
    lastRecomputes = recomputeCount;

    // Pass 3 (Mechanism 3 — block-incremental assembly): walk chunks in doc order,
    // using each chunk's cheap `segments` decomposition (never its raw item content
    // for CLEAN chunks) to re-derive the document's block list — O(chunks + markers),
    // not O(positions). A block's inline is only rebuilt (concat contributing chunks'
    // inline + `mergeInline` seam-merge) when at least one contributing chunk is
    // dirty; otherwise its previously-cached merged inline is reused verbatim.
    interface BlockAgg { readonly key: string; readonly block: RawBlock; readonly parts: (readonly InlineNode[])[]; dirty: boolean }
    const blocksOrder: BlockAgg[] = [];
    let current: BlockAgg | null = null;
    const openImplicit = (): BlockAgg => {
      if (current) return current;
      const agg: BlockAgg = { key: blockKey(IMPLICIT), block: { id: IMPLICIT, blockType: "paragraph", parent: undefined }, parts: [], dirty: false };
      blocksOrder.push(agg);
      current = agg;
      return agg;
    };
    for (const c of chunks) {
      const entry = cache.get(c.id)!;
      const isChunkDirty = dirty.has(c.id);
      // A dirty chunk's OWN decomposition (leading vs. pieces) may itself have
      // changed shape since last call (e.g. a marker newly inserted at its very
      // start now makes `leading` empty where it used to carry content) — so
      // whenever the chunk is dirty, the currently-open block must be marked
      // dirty REGARDLESS of whether `leading` happens to be empty this call; the
      // block's `parts` list built below (from THIS call's fresh segments) is
      // always correct either way, this only controls whether we trust the cache.
      if (entry.segments.leading.length > 0) {
        const agg = openImplicit();
        agg.parts.push(entry.segments.leading);
        if (isChunkDirty) agg.dirty = true;
      } else if (isChunkDirty && current) {
        current.dirty = true;
      }
      for (const piece of entry.segments.pieces) {
        const agg: BlockAgg = { key: blockKey(piece.block.id), block: piece.block, parts: [piece.inline], dirty: isChunkDirty };
        blocksOrder.push(agg);
        current = agg;
      }
    }
    if (blocksOrder.length === 0) {
      // Genuinely empty projection (no chunk anywhere contributed a marker or
      // non-empty leading inline this call) — synthesize the same empty IMPLICIT
      // paragraph `assembleForest`'s own fallback produces. MUST be forced dirty:
      // `current` stayed null for the whole walk precisely because no chunk had
      // non-empty leading THIS call, so no chunk ever got a chance to propagate its
      // dirtiness into a `current` block above — including the case where the doc
      // just became empty (e.g. the one live character was just deleted) and a
      // stale non-empty cache entry for this exact key is still sitting in
      // `blockCache` from before. Recomputing is O(1) here regardless (parts is
      // always empty), so there's no cost to always doing it.
      blocksOrder.push({ key: blockKey(IMPLICIT), block: { id: IMPLICIT, blockType: "paragraph", parent: undefined }, parts: [], dirty: true });
    }

    const nextBlockCache = new Map<string, BlockCacheEntry>();
    let blockRecomputeCount = 0;
    const assembled: AssembledBlock[] = blocksOrder.map((agg) => {
      if (!agg.dirty) {
        const cached = blockCache.get(agg.key);
        // A non-dirty block's key always existed identically last call (none of
        // its contributing chunks changed, so its `parts` are the same cached
        // SegItem inline as before) — `cached` should always be set here. The
        // `?? recompute` fallback below is defensive only: it can never change
        // correctness (it's the exact same concat+seam-merge dirty blocks use),
        // only cost, so it can't hide a real divergence from the differential gate.
        if (cached) {
          nextBlockCache.set(agg.key, cached);
          return { id: agg.block.id, blockType: agg.block.blockType, parent: agg.block.parent, inline: cached.inline };
        }
      }
      blockRecomputeCount++;
      const flat: InlineNode[] = ([] as InlineNode[]).concat(...agg.parts);
      const inline = mergeInline(flat);
      nextBlockCache.set(agg.key, { inline });
      return { id: agg.block.id, blockType: agg.block.blockType, parent: agg.block.parent, inline };
    });
    blockCache = nextBlockCache; // evicts any block key absent from this pass
    lastBlockRecomputes = blockRecomputeCount;

    return buildForest(assembled);
  };

  return Object.freeze({ project, recomputes: () => lastRecomputes, blockRecomputes: () => lastBlockRecomputes });
};

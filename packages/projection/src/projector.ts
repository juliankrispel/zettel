import {
  cellKey, liveRowIds, liveColIds, arrayStore, resolveAnchor, pidEquals, liveLength as runLiveLength,
  type ChunkId, type Doc, type PositionId, type Run,
} from "@zettel/model";
import type { InlineNode, ProjTree } from "./tree.js";
import {
  IMPLICIT, key as blockKey, buildForestFromCorrectedParents, mergeInline,
  type AssembledBlock, type RawBlock, type SegItem,
} from "./segment.js";
import { resolveParentDetailed } from "./corrections.js";
import { createPositionIndexedMarkIndex, foldAttrsAt, type PositionIndexedMarkIndex, type MarkIndex } from "./mark-index.js";
import { project as projectPure } from "./project.js";

// ── Sub-phase attribution (committed, env-flagged; zero-cost when off) ─────────
// Third milestone to need project() sub-phase attribution (M2, secondary-index,
// project-phase-sublinearization). A measurement needed three times is
// infrastructure, not scratch. `ZETTEL_PROJ_PHASES=1` (or setProjPhases(true))
// enables per-pass wall-time accumulation; OFF by default with only a boolean
// check per pass (no performance.now() calls) so it cannot perturb normal-path
// numbers. `setProjPhases`/`resetProjPhases`/`projPhaseTimings` are the bench API.
// NOTE: `pass2_total` WRAPS the whole pass-2 loop, so it already INCLUDES
// `pass2_overlap` + `pass2_fold` (which are the split inside `buildChunkItems`).
// Do NOT sum all fields — that double-counts pass 2. To get a non-overlapping
// total, use `pass2_total` OR (`pass2_overlap` + `pass2_fold` + pass-2 overhead),
// not both (see the bench's `base = summed - pass2Inner`).
export interface ProjPhaseTimings {
  pass1_chunklist: number; splice_dirty: number; mark_dirty: number; addops: number;
  pass2_overlap: number; pass2_fold: number; pass2_total: number; // pass2_total ⊇ overlap + fold
  pass3_blocks: number; pass4_forest: number; calls: number;
}
const phaseAcc: ProjPhaseTimings = {
  pass1_chunklist: 0, splice_dirty: 0, mark_dirty: 0, addops: 0,
  pass2_overlap: 0, pass2_fold: 0, pass2_total: 0, pass3_blocks: 0, pass4_forest: 0, calls: 0,
};
// `typeof process` guard: @zettel/projection is upstream of the browser view
// packages; a bare `process.env` at module load would throw ReferenceError when
// bundled without a process shim. The flag just defaults off there — setProjPhases
// still works.
let phasesOn = typeof process !== "undefined" && process.env["ZETTEL_PROJ_PHASES"] === "1";
export const setProjPhases = (on: boolean): void => { phasesOn = on; };
export const resetProjPhases = (): void => {
  (Object.keys(phaseAcc) as (keyof ProjPhaseTimings)[]).forEach((k) => { phaseAcc[k] = 0; });
};
export const projPhaseTimings = (): ProjPhaseTimings => ({ ...phaseAcc });
const _t = (): number => (phasesOn ? performance.now() : 0);
const _acc = (k: keyof ProjPhaseTimings, t0: number): void => { if (phasesOn) phaseAcc[k] += performance.now() - t0; };

export interface Projector {
  project(doc: Doc): ProjTree;
  recomputes(): number; // chunks recomputed on the last project() call
  blockRecomputes(): number; // blocks re-assembled on the last project() call (Task 10)
  forestRecomputes(): number; // blocks whose corrected-parent was (re)computed on the last project() call (Task 7 — incremental forest assembly)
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

// Rebuild one chunk's SegItem[] from its runs, resolving attrs via the mark index.
// Task 8: `idx.overlap(chunkLo, chunkHi)` is called ONCE for the whole chunk — not
// per character — gathering the (small, bounded) set of marks whose resolved span
// actually overlaps this chunk; every character/marker/inline-object/island offset
// in the chunk then folds THAT list locally via `foldAttrsAt` instead of
// re-querying the index per offset. That single per-chunk `overlap()` call is the
// O(log marks + overlap) win — folding `foldAttrsAt(overlapping, offset)` is
// defined to equal `attributesAt(doc, offset)` exactly (Task 5's contract,
// preserved by `overlap`'s doc.markOps-order guarantee). Mirrors segment.ts's
// per-run item shape so the output slots into assembleForest unchanged.
const buildChunkItems = (runs: readonly Run[], chunkLo: number, chunkHi: number, idx: MarkIndex): SegItem[] => {
  const items: SegItem[] = [];
  const t0Overlap = _t();
  const overlapping = idx.overlap(chunkLo, chunkHi);
  _acc("pass2_overlap", t0Overlap);
  let offset = chunkLo;
  const t0Fold = _t();
  for (const r of runs) {
    if (r.deleted) continue; // tombstone: invisible to projection, no offset advance
    if (r.kind === "marker") {
      const attrs = foldAttrsAt(overlapping, offset);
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
      const attrs = foldAttrsAt(overlapping, offset++);
      items.push({ kind: "inline", node: { kind: "text", text: ch, attrs } });
    }
  }
  _acc("pass2_fold", t0Fold);
  return items;
};

// PositionId-or-undefined equality — `undefined` means "root", so it's compared
// directly rather than routed through `pidEquals` (which expects two real ids).
const parentIdEquals = (a: PositionId | undefined, b: PositionId | undefined): boolean =>
  a === undefined || b === undefined ? a === b : pidEquals(a, b);

// The pre-Task-7 behavior, still needed as the sound fallback whenever the
// incremental valve (below) can't prove a bounded recompute is safe: resolve every
// block's corrected parent fresh, and build the tree from that map — bit-identical
// to `buildForest(assembled)`, but also hands back the corrected-parent map so the
// caller can re-seed its cache instead of throwing that work away.
// `anyCycle`: true iff ANY block resolved with reason === "cycle" this pass —
// the projector's cache of that fact (`hadCycle`, see below) can only be
// refreshed on a pass that actually computes `reason` for every block, which a
// full recompute does for free while it's already walking `assembled`.
const fullRecompute = (
  assembled: readonly AssembledBlock[], byId: ReadonlyMap<string, RawBlock>,
): { readonly tree: ProjTree; readonly correctedParent: Map<string, PositionId | undefined>; readonly anyCycle: boolean } => {
  const correctedParent = new Map<string, PositionId | undefined>();
  let anyCycle = false;
  for (const b of assembled) {
    const { parent, reason } = resolveParentDetailed({ id: b.id, blockType: b.blockType, parent: b.parent }, byId);
    correctedParent.set(blockKey(b.id), parent);
    if (reason === "cycle") anyCycle = true;
  }
  return { tree: buildForestFromCorrectedParents(assembled, correctedParent), correctedParent, anyCycle };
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
  let markIndex: PositionIndexedMarkIndex | null = null; // built on the first call, added to thereafter (Task 8)
  let lastRecomputes = 0;
  let lastBlockRecomputes = 0;

  // Task 7 — incremental forest assembly. `blockRawCache` mirrors each block's raw
  // (uncorrected) {blockType, parent} as of the last pass; `correctedParentCache` is
  // `resolveParent`'s output per block, also as of the last pass. Both are keyed by
  // `blockKey(block.id)` and always kept in sync (same keyset) EXCEPT mid-recompute
  // below. See the fast-path/valve/fallback decision in `project()`'s final pass.
  let blockRawCache = new Map<string, RawBlock>();
  let correctedParentCache = new Map<string, PositionId | undefined>();
  let lastForestRecomputes = 0;

  // True iff the MOST RECENTLY COMPUTED forest (fast path reuses the previous
  // one verbatim, so it carries the value forward unchanged) contained any block
  // whose corrected parent was cycle-promoted (reason === "cycle"). The valve's
  // formation check (`cycleDetected` below) only catches a cycle being CREATED
  // this pass — it says nothing about a cycle BREAKING. When an op instead
  // redirects a cycle member's raw parent so the loop opens, no block in THIS
  // pass's predicted set resolves via "cycle" anymore (the cycle is gone), so
  // `cycleDetected` stays false — but any block that sat OUTSIDE the predicted set
  // and was cycle-promoted to root on a PRIOR pass (its ancestor chain merely
  // passed through the cyclic pair — ADR 005) is never revisited, and keeps its
  // stale cached corrected-parent forever. Per the same "not provably bounded"
  // argument as cycle formation, the shrinking set of formerly-promoted blocks is
  // exactly the unbounded ripple the valve must guard against — so whenever the
  // previous forest had a cycle AND this pass moves any raw parent pointer, force
  // a full rebuild rather than trust the local patch. Only updated on passes that
  // actually compute `reason` for every block (full rebuilds) — a blockType-only
  // valve patch or the fast path can't change any parent chain, so they can't
  // change cycle status either, and leaving it sticky avoids paying for an extra
  // O(blocks) scan on those paths.
  let hadCycle = false;

  const project = (doc: Doc): ProjTree => {
    if (phasesOn) phaseAcc.calls++;
    // Pass 1: materialize chunk list with live-offset bounds [lo, hi) — needed both
    // for splice-dirty (version diff) and for mark-dirty (interval-overlap test).
    // O(chunks); replaces the old O(chunks) loop that ALSO paid for a fingerprint.
    const t0Pass1 = _t();
    const chunks: { id: ChunkId; runs: readonly Run[]; version: number; lo: number; hi: number }[] = [];
    let lo = 0;
    for (const chunk of doc.store.chunks()) {
      const hi = lo + chunkLiveLength(chunk.runs);
      chunks.push({ id: chunk.id, runs: chunk.runs, version: chunk.version, lo, hi });
      lo = hi;
    }
    _acc("pass1_chunklist", t0Pass1);

    // Splice-dirty: new chunk id, or version bumped vs the cached entry. Tracked
    // separately from mark-dirty below — the mark index's sync (Mechanism 2) only
    // cares about chunks whose RUNS actually changed, not ones dirtied solely by
    // an overlapping mark add/remove (those never move any anchor).
    const t0Splice = _t();
    const spliceDirty = new Set<ChunkId>();
    for (const c of chunks) {
      const cached = cache.get(c.id);
      if (!cached || cached.version !== c.version) spliceDirty.add(c.id);
    }
    const dirty = new Set<ChunkId>(spliceDirty);
    _acc("splice_dirty", t0Splice);

    // Mark-dirty: resolve ONLY the new ops appended since the last call (markOps is
    // append-only), and dirty every chunk each one's resolved [s,e) overlaps. Anchors
    // are resolved directly (resolveAnchor is O(1) dispatch + a doc.store lookup, no
    // prebuilt index needed). Chunks are visited via `firstChunkIndexAfter`'s binary
    // search + a forward walk bounded by `e`, not a full linear scan (Task 8 review,
    // Low finding) — O(log chunks + overlapped) per op instead of O(chunks).
    const t0Mark = _t();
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
    _acc("mark_dirty", t0Mark);

    // Advance the mark index (Task 8): the first call builds it fresh from `doc`
    // (nothing to add from yet); every later call just indexes the new tail of
    // `doc.markOps`. Unlike the M2 incremental index this replaces, splices need
    // NO re-resolve step at all — marks are ordered by startId/endId DOCUMENT
    // ORDER, which is stable under a splice (an insert only adds ids, never
    // reorders existing ones — see mark-index.ts's header comment), so nothing
    // cached here can go stale when only `runs` change. `addOps` is still called
    // every pass (with `newOps` possibly empty) purely to hand the index the
    // current `doc` for future `attrsAt`/`overlap` resolution.
    const t0Addops = _t();
    if (markIndex === null) {
      markIndex = createPositionIndexedMarkIndex(doc);
    } else {
      markIndex.addOps(doc, newOps);
    }
    const idx: MarkIndex = markIndex;
    _acc("addops", t0Addops);

    // Pass 2: rebuild dirty chunks' SegItem[] (and their local block decomposition —
    // Mechanism 3), reuse cached entries for clean chunks. O(dirty chunks' content).
    const t0Pass2 = _t();
    const nextCache = new Map<ChunkId, CacheEntry>();
    let recomputeCount = 0;
    for (const c of chunks) {
      const isDirty = dirty.has(c.id);
      if (isDirty) {
        const items = buildChunkItems(c.runs, c.lo, c.hi, idx);
        nextCache.set(c.id, { version: c.version, items, segments: segmentChunkItems(items) });
        recomputeCount++;
      } else {
        nextCache.set(c.id, cache.get(c.id)!);
      }
    }
    _acc("pass2_total", t0Pass2);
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
    const t0Pass3 = _t();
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
    _acc("pass3_blocks", t0Pass3);

    // Pass 4 (Task 7 — incremental forest assembly): `buildForest` recomputes
    // `resolveParent` for EVERY block and rebuilds the whole tree every call — the
    // remaining O(blocks) cost Mechanism 3 (Pass 3, above) didn't address, since a
    // block's INLINE going dirty says nothing about whether its CORRECTED PARENT
    // needs re-deriving. Cache blockId -> {raw, correctedParent} across calls (the
    // closure vars above) and skip the recompute whenever nothing that could move a
    // corrected parent happened.
    const t0Pass4 = _t();
    const byId = new Map<string, RawBlock>(
      assembled.map((b) => [blockKey(b.id), { id: b.id, blockType: b.blockType, parent: b.parent }]),
    );

    // A block's raw (uncorrected) {blockType, parent} can only differ from last pass
    // if ITS OWN chunk was rebuilt this call with a different value than cached
    // (clean chunks reuse byte-identical cached SegItems, so their blocks' raw info
    // is provably unchanged) — a brand-new block (no prior cache entry) counts too.
    // `removed` catches the dual case: a marker present last pass but tombstoned
    // this call, which can ORPHAN whatever referenced it as parent (ADR 005) even
    // though no indent/turnInto op was involved at all — bounding exactly which
    // survivors that touches needs a reverse raw-parent index this cache doesn't
    // keep, so it's routed straight to the full fallback below rather than guessed.
    // `anyParentChanged`: true iff an EXISTING block's raw `parent` field itself
    // differs from last pass (as opposed to only its `blockType`, or a brand-new
    // block with no prior cache entry to compare against). This is the specific
    // signal the cycle-break valve (below) keys on — a parent pointer moving is
    // the only kind of change that can open (or close) a cycle; a blockType-only
    // change can reparent local children via invalid-nesting but can never alter
    // any ancestor chain.
    const changedOrNewRoots = new Set<string>();
    let anyParentChanged = false;
    for (const [k, raw] of byId) {
      const prev = blockRawCache.get(k);
      if (!prev || prev.blockType !== raw.blockType || !parentIdEquals(prev.parent, raw.parent)) changedOrNewRoots.add(k);
      if (prev && !parentIdEquals(prev.parent, raw.parent)) anyParentChanged = true;
    }
    let removed = false;
    for (const k of blockRawCache.keys()) if (!byId.has(k)) { removed = true; break; }

    let tree: ProjTree;
    let forestRecomputeCount: number;

    if (changedOrNewRoots.size === 0 && !removed) {
      // Fast path: nothing that could move a corrected parent happened (plain
      // text/mark edits never touch a block's blockType/parent) — reuse the cached
      // corrected-parent map verbatim. NO resolveParent call this pass.
      tree = buildForestFromCorrectedParents(assembled, correctedParentCache);
      forestRecomputeCount = 0;
    } else if (removed) {
      const full = fullRecompute(assembled, byId);
      tree = full.tree;
      correctedParentCache = full.correctedParent;
      forestRecomputeCount = assembled.length;
      hadCycle = full.anyCycle;
    } else {
      // Valve: some block's blockType/parent changed (indent/turnInto, or a brand
      // new block). Predicted set = the changed/new blocks themselves + every block
      // whose CURRENT raw parent is one of them — containment validity depends on
      // the parent's blockType, so a type change can reparent its direct children
      // (design spec Piece 3). Recompute resolveParent for exactly that set.
      const predicted = new Set(changedOrNewRoots);
      for (const [k, raw] of byId) if (raw.parent && changedOrNewRoots.has(blockKey(raw.parent))) predicted.add(k);

      let cycleDetected = false;
      const patched = new Map<string, PositionId | undefined>();
      for (const k of predicted) {
        const raw = byId.get(k)!;
        const { parent, reason } = resolveParentDetailed(raw, byId);
        patched.set(k, parent);
        if (reason === "cycle") cycleDetected = true;
      }

      // Force a full rebuild either when THIS pass just formed a cycle
      // (`cycleDetected`), or when the PREVIOUS forest had one and this pass moved
      // a raw parent pointer (`hadCycle && anyParentChanged`) — the latter is the
      // cycle-BREAK case: redirecting a cycle member's parent so the loop opens
      // makes every block in `predicted` resolve cleanly again (no "cycle" reason
      // this pass), but a block OUTSIDE `predicted` that was cycle-promoted to
      // root last pass (its ancestor chain merely passed through the cyclic pair)
      // is never revisited by the local patch below and would keep its stale
      // cached corrected-parent forever.
      if (cycleDetected || (hadCycle && anyParentChanged)) {
        // Per ADR 005 + design spec Finding 3: a cycle's root-promotion (or its
        // reversal) ripples to EVERY block whose ancestor chain passes through the
        // cyclic pair, however far from the predicted set that block sits (walking
        // up from it re-enters the same cycle and re-triggers the "revisit" check)
        // — not provably bounded, so verify by falling back to a full rebuild
        // rather than trust the local patch. Correctness first.
        const full = fullRecompute(assembled, byId);
        tree = full.tree;
        correctedParentCache = full.correctedParent;
        forestRecomputeCount = assembled.length;
        hadCycle = full.anyCycle;
      } else {
        // orphaned-parent and invalid-nesting (the only other two reasons) are both
        // provably local: neither reads nor changes any OTHER block's raw info, and
        // `resolveParent` only ever consults raw blockType/parent fields — never a
        // corrected value — so nothing outside `predicted` can have moved. Patch
        // just those entries onto the cached map. Safe w.r.t. `hadCycle` too: no
        // raw parent pointer moved outside what `predicted` already accounts for
        // (either `anyParentChanged` is false, or `hadCycle` was already false —
        // either way no cycle could have opened or closed anywhere else), so
        // `hadCycle` is left exactly as it was.
        const nextCorrectedParent = new Map(correctedParentCache);
        for (const [k, v] of patched) nextCorrectedParent.set(k, v);
        tree = buildForestFromCorrectedParents(assembled, nextCorrectedParent);
        correctedParentCache = nextCorrectedParent;
        forestRecomputeCount = predicted.size;
      }
    }
    blockRawCache = byId;
    lastForestRecomputes = forestRecomputeCount;
    _acc("pass4_forest", t0Pass4);

    return tree;
  };

  return Object.freeze({
    project, recomputes: () => lastRecomputes, blockRecomputes: () => lastBlockRecomputes,
    forestRecomputes: () => lastForestRecomputes,
  });
};

import {
  resolveAnchor, pidEquals,
  type ChunkId, type Doc, type FallbackSink, type PositionId, type Run, type Schema,
} from "@zettel/model";
import type { BlockNode, ChildNode, InlineNode, ProjTree } from "./tree.js";
import {
  IMPLICIT, key as blockKey, mergeInline, buildClassAt, isBlockDecoration, resolveDecorations,
  deadMarkerTypeIn, encloseRootInvalid, isUnknownBlock, declaredAttrs, islandAttrs,
  type AbsoluteDecoration, type AssembledBlock, type DeadTypeResolver, type Decoration, type RawBlock, type SegItem,
} from "./segment.js";
import { resolveParentDetailed } from "./corrections.js";
import { createPositionIndexedMarkIndex, foldAttrsAt, type PositionIndexedMarkIndex, type MarkIndex } from "./mark-index.js";
import { project as projectPure } from "./project.js";
import { islandNode } from "./island-slot-docs.js";

// ── Sub-phase attribution (committed, env-flagged; zero-cost when off) ─────────
// project() sub-phase attribution, kept as infrastructure because it has been needed
// repeatedly. `ZETTEL_PROJ_PHASES=1` (or setProjPhases(true))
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

// ── The recompute-from-scratch paths, and how they announce themselves ─────────
//
// A layer with a
// recompute-from-scratch path must not only NAME the known clients of that path, it must COUNT
// its invocations through a sink a test can observe. Each fallback SITE describes its own
// clients; this is their collection, and every entry below is the `reason` string the sink
// emits, so the list cannot drift from the code without a gate noticing.
//
// | reason                 | site   | what it costs         | known clients |
// | ---------------------- | ------ | --------------------- | ------------- |
// | `unverified-successor` | pass 1 | O(chunks)             | any pass that cannot trust `changedChunks()`'s single-step delta — today exactly the two below, which is why it never appears alone |
// | `cold-start`           | pass 3 | O(chunks) + O(blocks) | the first `project()` on a fresh projector |
// | `foreign-lineage`      | pass 3 | O(chunks) + O(blocks) | a branch / cross-document doc; ALSO any store advanced more than ONE step since the last project — a multi-op transaction or an `applyExternal` batch |
// | `block-removed`        | pass 4 | O(blocks)             | a marker tombstoned, so a block key present last pass is gone — an ORPHAN risk whose blast radius this cache cannot bound |
// | `cycle-formed`         | pass 4 | O(blocks)             | an indent making a block its own ancestor |
// | `cycle-broken`         | pass 4 | O(blocks)             | an indent re-opening a cycle that stood on a previous pass |
//
// A leaf split, a moved block boundary (Enter, a marker deleted) and a retired chunk id are not
// fallbacks: pass 3 re-walks only the changed region (`runRegion`). They were `new-chunk-id`,
// `chunk-shape-changed` and `chunk-id-removed` until 2026-12-10.
//
// ONE report per FALLBACK TAKEN — not per pass, and not per cause. The passes hold independent
// fast paths, so a pass that misses two of them reports twice and has paid twice: a cold start
// is `unverified-successor` (pass 1's delta was unusable) AND `cold-start` (pass 3 had no block
// caches).
//
// Collapsing a co-occurring pair into one report was tried and REVERTED: pass 1's report looked
// redundant because it cannot fire today without pass 3 also falling back, but that coupling is a
// property of the current guards, not of the design. Breaking the successor check — the
// relaxation one might reach for to serve batches — put every keystroke through pass 1's
// O(chunks) scan with pass 3 still on its fast path, and the collapsed version reported nothing
// at all. A report that exists only while another fallback happens to co-occur is not observation.
//
// Injected module-level (not per projector instance) so a gate can observe every projector in the
// process with one call, mirroring `debugSetFallbackSinkForTest` in the model package.
let fallbackSink: FallbackSink = () => {};

export const debugSetFallbackSinkForTest = (sink: FallbackSink): (() => void) => {
  const previous = fallbackSink;
  fallbackSink = sink;
  return () => { fallbackSink = previous; };
};

export interface Projector {
  // `decorations`: an OPTIONAL per-offset `class` overlay
  // applied to covered text offsets AFTER the incremental block assembly. Omitted
  // or empty ⇒ byte-identical + reference-stable to the pre-decoration projector
  // (the no-deco path is completely untouched). Non-empty ⇒ exactly the blocks the
  // decorations overlap are re-assembled with the overlay; all other blocks keep
  // their cached (reference-stable) BlockNodes, and an UNCHANGED decoration set
  // across two projects yields reference-stable decorated blocks too (anti-churn).
  project(doc: Doc, decorations?: readonly Decoration[]): ProjTree;
  recomputes(): number; // chunks recomputed on the last project() call
  blockRecomputes(): number; // blocks re-assembled on the last project() call
  forestRecomputes(): number; // blocks whose corrected-parent was (re)computed on the last project() call (incremental forest assembly)
  // Test-only: whether the last project() call's pass 3 rebuilt from scratch (true: a cold
  // start, or the empty caches a foreign or unverified store leaves) or worked from last pass's
  // caches (false). Lets the targeted regressions assert an edit stays incremental.
  lastStructureDirty(): boolean;
  // Test-only: the last pass's ordered AssembledBlock[] — its object
  // identities are what the clean-block reference-stability regression checks (and
  // what pass 4 keys on).
  assembledBlocks(): readonly AssembledBlock[];
  // Test-only (pass-4 forest structural sharing): the count of BlockNodes
  // allocated on the last project() call. On a text edit this must stay ≤ dirty+depth
  // (the changed block's node + its ancestor path to root), never O(blocks).
  forestNodeAllocs(): number;
  // Test-only (pass-4 route-B): the count of `buildNode` invocations
  // (subtree roots visited) on the last project() call. On a text keystroke route-B
  // must keep this ≤ dirty+depth (skipping clean sibling subtrees without recursion),
  // NOT O(blocks) as route-A did.
  forestVisits(): number;
  // Test-only: inline offsets inspected by the decoration overlay on the last
  // project call. Block-relative decorations must stay proportional to their
  // decorated blocks, not the whole document.
  decorationInlineVisits(): number;
}

// A chunk's items, decomposed at its OWN local marker boundaries (Mechanism 3 —
// block-incremental assembly). `leading` is the inline run before this chunk's
// first local marker — it CONTINUES whichever block was already open when this
// chunk started (there may be none, e.g. genuinely the first content in the doc,
// in which case it seeds the IMPLICIT leading block; or the chunk may have no marker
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

// The block-sequence boundary signature of one chunk (the pass-3 valve).
// DERIVED from segmentChunkItems, which splits the sequence on EXACTLY
// `item.kind === "marker"` (islands/inline-objects are kind:"inline" — inline
// content, never boundaries). So the ONLY determinants of where this chunk's
// block boundaries fall are (a) whether its `leading` is empty — i.e. whether the
// chunk opens with content continuing the previously-open block or starts clean at
// a marker — and (b) the ordered list of marker ids that start its pieces. Neither
// a text keystroke nor a `turnInto` (a marker attr change; the id is unchanged)
// moves a boundary, so both leave the shape identical and take the fast path.
// If a future SegItem kind ever produces a sequence entry (a new boundary or a
// new piece), its identity MUST be added here, or inserting one mid-block would
// keep the shape identical, take the fast path, and produce a wrong sequence.
interface ChunkShape { readonly leadingEmpty: boolean; readonly pieceKeys: readonly string[] }
const chunkShape = (s: ChunkSegments): ChunkShape =>
  ({ leadingEmpty: s.leading.length === 0, pieceKeys: s.pieces.map((p) => blockKey(p.block.id)) });
const shapeEqual = (a: ChunkShape, b: ChunkShape): boolean =>
  a.leadingEmpty === b.leadingEmpty && a.pieceKeys.length === b.pieceKeys.length &&
  a.pieceKeys.every((k, i) => k === b.pieceKeys[i]);

interface CacheEntry {
  readonly version: number;
  readonly items: readonly SegItem[];
  readonly segments: ChunkSegments;
  readonly shape: ChunkShape;
}

// One binary search per new mark op: chunks are in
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

// Rebuild one chunk's SegItem[] from its runs, resolving attrs via the mark index.
// `idx.overlap(chunkLo, chunkHi)` is called ONCE for the whole chunk — not
// per character — gathering the (small, bounded) set of marks whose resolved span
// actually overlaps this chunk; every character/marker/inline-object/island offset
// in the chunk then folds THAT list locally via `foldAttrsAt` instead of
// re-querying the index per offset. That single per-chunk `overlap()` call is the
// O(log marks + overlap) win — folding `foldAttrsAt(overlapping, offset)` is
// defined to equal `attributesAt(doc, offset)` exactly (a contract
// preserved by `overlap`'s doc.markOps-order guarantee). Mirrors segment.ts's
// per-run item shape so the output slots into assembleForest unchanged.
// `projectSlot` is how an island's slot docs are projected. It is a PARAMETER
// rather than the bare `projectPure` import so the projector can hand down an instance-scoped
// memo (see `slotMemo` in `projector()`): a slot Doc is an immutable value, so the same Doc
// object must project to the same subtree, and re-walking it is pure waste. Without this, ANY
// chunk going dirty re-projected every island in it from scratch — on a long-lived
// document, changing one island's PROPS only (leaving all 30 of its slot docs
// reference-identical) cost 124-886 ms of re-projecting slots nobody had touched.
// Pinned by island-slot-reuse.test.ts.
const buildChunkItems = (runs: readonly Run[], chunkLo: number, chunkHi: number, idx: MarkIndex, projectSlot: (d: Doc) => ProjTree, schema: Schema): SegItem[] => {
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
      const declared = declaredAttrs(attrs, blockType, schema);
      items.push({
        kind: "marker",
        block: {
          id: r.id,
          blockType,
          parent,
          ...(declared === undefined ? {} : { attrs: declared }),
        },
      });
      offset += 1;
      continue;
    }
    if (r.kind === "inline-object") {
      items.push({ kind: "inline", node: { kind: "inline-object", id: r.id, objectType: r.objectType, props: r.props } });
      offset += 1;
      continue;
    }
    if (r.kind === "island") {
      items.push({ kind: "inline", node: islandNode(r, islandAttrs(() => foldAttrsAt(overlapping, offset), r, schema), projectSlot) });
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

// The non-incremental behavior, still needed as the sound fallback whenever the
// incremental valve (below) can't prove a bounded recompute is safe: resolve every
// block's corrected parent fresh, and hand back the corrected-parent map so the
// caller can build the tree (via `buildForestIncremental`) AND re-seed its cache
// instead of throwing that work away. There is no tree build here: the caller
// always routes through the memoizing builder so a full recompute still reuses any
// unchanged BlockNodes, rather than allocating a fresh node per block.
// `anyCycle`: true iff ANY block resolved with reason === "cycle" this pass —
// the projector's cache of that fact (`hadCycle`, see below) can only be
// refreshed on a pass that actually computes `reason` for every block, which a
// full recompute does for free while it's already walking `assembled`.
const fullRecompute = (
  assembled: readonly AssembledBlock[], byId: ReadonlyMap<string, RawBlock>, schema: Schema,
): { readonly correctedParent: Map<string, PositionId | undefined>; readonly anyCycle: boolean } => {
  const correctedParent = new Map<string, PositionId | undefined>();
  let anyCycle = false;
  for (const b of assembled) {
    const { parent, reason } = resolveParentDetailed({ id: b.id, blockType: b.blockType, parent: b.parent }, byId, schema);
    correctedParent.set(blockKey(b.id), parent);
    if (reason === "cycle") anyCycle = true;
  }
  return { correctedParent, anyCycle };
};

// projector(): a stateful, per-chunk-memoized wrapper around `project` that is
// bit-identical to `project(doc)` after every op. Cache key: chunk id -> {version,
// items}. Dirty detection is DELTA-DRIVEN, not fingerprint-based: a chunk's projected content changes
// iff (a) its runs changed (store `version` bumped — "splice-dirty"), or (b) a mark
// op whose resolved interval overlaps it was added/removed since the last call
// ("mark-dirty"). `doc.markOps` is APPEND-ONLY (add/removeMark, turnInto, indent all
// append a MarkOp), so the mark delta between calls is exactly the new tail
// `markOps.slice(prevMarkOpCount)` — no need to re-derive coverage for marks that
// existed on the previous call, and no need to fingerprint every chunk to find out
// which ones a mark touches. No classes — a factory closing over mutable cache
// state, returning a frozen object. A projector is bound to the schema it was created with:
// every reading it returns, island slots included, corrects nesting against that schema.
export const projector = (schema: Schema): Projector => {
  let cache = new Map<ChunkId, CacheEntry>(); // chunk id -> {version, items}; version doubles as "prevChunkVersion"
  let prevMarkOpCount = 0;
  // ISLAND SLOT MEMO. Keyed on the slot Doc's OBJECT IDENTITY, which is a sound key precisely
  // because Docs are immutable: `apply` returns a new Doc for any real change, so a hit means
  // the content provably did not change, and a miss (new object) always re-projects. This is
  // the island-boundary counterpart to the chunk cache — without it the incremental projector's
  // guarantees stopped dead at every island.
  //
  // A WeakMap, not a Map: entries die with the Docs they describe, so a long editing session
  // that churns through thousands of body revisions cannot accumulate them. Instance-scoped
  // (not module-level) so a projector's lifetime bounds its cache, matching every other cache
  // in here; nothing about correctness depends on the scope, since the key is identity.
  const slotMemo = new WeakMap<Doc, ProjTree>();
  const projectSlot = (d: Doc): ProjTree => {
    const hit = slotMemo.get(d);
    if (hit !== undefined) return hit;
    const tree = projectPure(d, undefined, { schema });
    slotMemo.set(d, tree);
    return tree;
  };
  // The LINEAGE token of the store we last projected — its process-unique identity, used to
  // verify TRUE succession before trusting the store's single-step `changedChunks()` delta.
  // Epoch arithmetic (`epoch === lastEpoch + 1`) is NOT enough: a sibling/branch/undo store
  // can share an epoch with an unrelated store and silently pass an arithmetic check, reusing
  // this projector's cache against the wrong document (silent stale projection). Identity
  // can't be spoofed. `undefined` at cold start ⇒ neither branch matches ⇒ the O(chunks)
  // version-diff fallback fires against the empty cache and correctly dirties every chunk.
  let lastLineage: symbol | undefined = undefined;
  let markIndex: PositionIndexedMarkIndex | null = null; // built on the first call, added to thereafter
  let lastRecomputes = 0;
  let lastBlockRecomputes = 0;
  let lastStructureDirty = true; // whether the last call took the fallback (test-only)

  // Pass-3 block caches. They let a keystroke rebuild ONLY the dirty blocks' AssembledBlocks
  // (O(dirty)) instead of re-allocating one per block (O(blocks)); every pass patches them in
  // place (a cold start patches empty ones).
  //  - `blockCache`: block key -> the whole (frozen) AssembledBlock, so a clean
  //    block is returned BY REFERENCE (the identity pass 4 will key on). Storing the
  //    whole block, not just its inline, is what makes reference-stability possible.
  //    Holds exactly the live blocks: a removed key is evicted, since `liveTypeOf` reads it.
  //  - `assembledCache`: last pass's ordered AssembledBlock[] output. A block's index in it is
  //    found by binary search on its marker's offset (`indicesOf`), not kept.
  //  - `blocksOfChunk`: chunk id -> the ordered block keys it feeds (its `leading`
  //    continues one block; each `piece` marker starts another).
  //  - `provenanceOfBlock`: the inverse — per block key, the ordered parts feeding
  //    its inline, so a dirty block's inline can be rebuilt by re-fetching those
  //    parts from the current chunk cache + mergeInline, WITHOUT the walk.
  let blockCache = new Map<string, AssembledBlock>();
  let assembledCache: AssembledBlock[] = [];
  let blocksOfChunk = new Map<ChunkId, string[]>();
  interface Provenance { readonly chunkId: ChunkId; readonly kind: "leading" | "piece"; readonly pieceIdx: number }
  let provenanceOfBlock = new Map<string, Provenance[]>();

  // Incremental forest assembly. `blockRawCache` mirrors each block's raw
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
  // passed through the cyclic pair) is never revisited, and keeps its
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

  // Pass-4 forest structural sharing. `nodeCache` maps a block key to the
  // memoized BlockNode AND the AssembledBlock it was built from (kept together in one
  // map so the reuse check below is a single lookup, not two), persisted across
  // keystrokes. `lastForestNodeAllocs` counts BlockNodes allocated on the last pass
  // (test-only, via `forestNodeAllocs()`) — the O(dirty) allocation the pass-4 exit
  // bar asserts. The corrected-parent / cycle valve (above) is UNTOUCHED: it still
  // decides the correctedParent map; this only replaces the TREE CONSTRUCTION.
  interface CachedNode { readonly node: BlockNode; readonly ab: AssembledBlock }
  let nodeCache = new Map<string, CachedNode>();
  let lastForestNodeAllocs = 0;
  const EMPTY_KIDS: readonly BlockNode[] = Object.freeze([]); // shared frozen [] for leaves

  // Pass-4 route-B (O(dirty+depth) traversal). The forest STRUCTURE is
  // persisted as block KEYS (never AssembledBlocks — those swap out on a text edit;
  // the current AB for a key is resolved O(1) as `blockCache.get(k)`).
  // Persisting keys across keystrokes that add or remove no block is sound because no key
  // comes or goes and `blockCache` carries the swapped dirty blocks.
  // Rebuilt (route-A's oracle-identical derivation) ONLY when `structureChanged`.
  //  - `childrenOfKeys`: parent key -> child keys (doc order).
  //  - `rootKeys`: root block keys (doc order).
  //  - `presentKeys`: the set of block keys present this pass.
  // `nodeCache` (above) stays exactly as route-A. `lastForestVisits` counts buildNode
  // invocations (test-only, via `forestVisits()`) — the O(dirty+depth) traversal the
  // route-B exit bar asserts (route-A visited every block).
  let childrenOfKeys = new Map<string, string[]>();
  let rootKeys: string[] = [];
  let presentKeys = new Set<string>();
  let lastForestVisits = 0;
  // The root children last pass returned (shadows included), and each root block key's index
  // in it (a shadow's members all map to the shadow's index). A text pass copies the list and
  // replaces only the roots it rebuilt; the index is rebuilt whenever the roots are regrouped.
  let lastChildren: readonly ChildNode[] = [];
  let rootIndexByKey = new Map<string, number>();

  // The Doc-backed tombstone type lookup for THIS pass. Refreshed at the top of every
  // projectBase call (the doc changes; the resolver must not outlive it) and consumed only
  // by the shadow enclosure, which is the sole thing that ever asks about a dead marker.
  let currentDeadTypeOf: DeadTypeResolver | undefined;

  // Paint decorations. The decoration overlay is a POST-PASS layered on
  // top of the untouched no-deco tree: `projectBase` runs exactly as before and its
  // caches are never perturbed; `applyDecorations` (below) transforms the resulting
  // tree, replacing ONLY the inline of blocks the decorations overlap. `decoNodeCache`
  // is keyed by block key and holds, per block, the base BlockNode it was derived from
  // (`input` — ref-identity detects an underlying content change), the applied
  // per-block class SIGNATURE (`sig` — detects a decoration-coverage change), and the
  // resulting decorated BlockNode (`out`). Reuse `out` by reference whenever `input`,
  // `sig`, AND all decorated children are unchanged ⇒ an unchanged decoration set over
  // an unchanged doc yields reference-stable decorated blocks (the anti-churn guarantee).
  interface DecoNode { readonly input: BlockNode; readonly sig: string; readonly out: BlockNode }
  let decoNodeCache = new Map<string, DecoNode>();
  let lastDecorationInlineVisits = 0;

  // Reset EVERY incremental cache to its cold-start value. Called when project() is handed a
  // store from a FOREIGN lineage — one that is neither the same as, nor the immediate successor
  // of, the store we last projected (a branch / undo / cross-document doc). Chunk ids AND block
  // keys COLLIDE across independent lineages (`buildTree` mints `c0,c1,…` from 0 for every doc),
  // so reusing ANY of these caches against a foreign doc corrupts the output — dirty-detection
  // alone is not enough, because pass-3/pass-4's structure caches (assembledCache, blockCache,
  // provenanceOfBlock, nodeCache, childrenOfKeys, …) assume forward lineage. After this the pass
  // runs exactly as a fresh projector()'s first call would (empty caches ⇒ everything rebuilt).
  const resetIncrementalState = (): void => {
    cache = new Map();
    prevMarkOpCount = 0;
    markIndex = null;
    lastStructureDirty = true;
    blockCache = new Map();
    assembledCache = [];
    blocksOfChunk = new Map();
    provenanceOfBlock = new Map();
    blockRawCache = new Map();
    correctedParentCache = new Map();
    hadCycle = false;
    nodeCache = new Map();
    childrenOfKeys = new Map();
    rootKeys = [];
    presentKeys = new Set();
    lastChildren = [];
    rootIndexByKey = new Map();
    decoNodeCache = new Map();
  };

  // Number of doc-live offsets an inline node occupies: one per UTF-16 code unit of
  // a text node (matching `segment`'s per-character offset advance), one for an
  // inline-object or island. Used to reconstruct each block's absolute offset span.
  const inlineSpan = (inline: readonly InlineNode[]): number => {
    let n = 0;
    for (const node of inline) n += node.kind === "text" ? node.text.length : 1;
    return n;
  };

  // Rebuild ONE block's inline WITH the decoration class overlay. Expands the
  // already-seam-merged inline back to per-offset nodes (matching `segment`'s
  // per-character stream), overlays `class` on each covered text offset exactly as
  // the pure `project` path does (`cls === undefined ? base : { ...base, class: cls }`;
  // class is never applied to inline-objects/islands), then re-seam-merges. Byte-
  // identical to `project(doc, decorations)` for this block because the base inline's
  // per-char attrs equal `attributesAt` and the class logic + `mergeInline` match.
  const decoratedInline = (
    inline: readonly InlineNode[], start: number, classAt: (offset: number) => string | undefined,
  ): readonly InlineNode[] => {
    const expanded: InlineNode[] = [];
    let offset = start;
    for (const node of inline) {
      if (node.kind === "text") {
        for (let i = 0; i < node.text.length; i++) {
          const cls = classAt(offset++);
          const attrs = cls === undefined ? node.attrs : { ...node.attrs, class: cls };
          expanded.push({ kind: "text", text: node.text[i]!, attrs });
        }
      } else {
        expanded.push(node);
        offset += 1;
      }
    }
    return mergeInline(expanded);
  };

  // Post-pass: overlay decorations onto the no-deco `base` tree. Uses
  // `assembledCache` (the base pass's ordered blocks) to reconstruct each block's
  // absolute inline-start offset — a marker consumes one offset, then the block's
  // inline follows — WITHOUT threading offsets through any incremental cache, so the
  // no-deco path stays pristine. Every block gets a per-block class signature (its
  // covered offsets, relative to the block start, so a pure positional shift with
  // unchanged relative coverage still reuses); a block is re-inlined iff its signature
  // is non-empty, and its decorated node is reused by reference whenever base node +
  // signature + decorated children are all unchanged.
  const applyDecorations = (base: ProjTree, doc: Doc, decorations: readonly Decoration[]): ProjTree => {
    if (decorations.every(isBlockDecoration)) return applyBlockDecorations(base, decorations);
    const classAt = buildClassAt(resolveDecorations(doc, decorations));
    // Absolute inline-start offset per block key (doc order = `assembledCache` order).
    const inlineStart = new Map<string, number>();
    let off = 0;
    for (const b of assembledCache) {
      if (!pidEquals(b.id, IMPLICIT)) off += 1; // real blocks have a marker offset; IMPLICIT (leading) has none
      inlineStart.set(blockKey(b.id), off);
      off += inlineSpan(b.inline);
    }
    const nextDecoCache = new Map<string, DecoNode>();
    const transform = (node: BlockNode): BlockNode => {
      const k = blockKey(node.id);
      const start = inlineStart.get(k) ?? 0;
      const end = start + inlineSpan(node.inline);
      // Per-block class signature over [start, end), keyed by RELATIVE offset so a
      // block whose absolute offsets merely shifted (an edit in an earlier block) but
      // whose base node + relative coverage are unchanged still reuses its cached node.
      let sig = "";
      for (let o = start; o < end; o++) {
        lastDecorationInlineVisits++;
        const cls = classAt(o);
        if (cls !== undefined) sig += `${o - start}:${cls};`;
      }
      const kids = node.children.map(transform);
      const childrenSame = kids.length === node.children.length && kids.every((c, i) => c === node.children[i]);
      const cached = decoNodeCache.get(k);
      if (cached && cached.input === node && cached.sig === sig && childrenSame) {
        nextDecoCache.set(k, cached);
        return cached.out;
      }
      const inline = sig === "" ? node.inline : decoratedInline(node.inline, start, classAt);
      // No change at all (no overlay on this block, children unchanged) ⇒ hand back the
      // base node itself — keeps undecorated blocks reference-stable with the base tree.
      const out = childrenSame && inline === node.inline
        ? node
        : Object.freeze({
          kind: "block",
          blockType: node.blockType,
          id: node.id,
          inline,
          children: kids,
          ...(node.unknown === true ? { unknown: true } : {}),
          ...(node.attrs === undefined ? {} : { attrs: node.attrs }),
        }) as BlockNode;
      nextDecoCache.set(k, { input: node, sig, out });
      return out;
    };
    // A shadow has no inline and no id, so no decoration can target it; recurse through it
    // to its real children and preserve its reference when none of them changed, so the
    // anti-churn guarantee (unchanged decorations over an unchanged doc yield
    // reference-stable nodes) still holds for a repaired document.
    const transformChild = (c: ChildNode): ChildNode => {
      if (c.kind !== "shadow") return transform(c);
      const kids = c.children.map(transform);
      return kids.length === c.children.length && kids.every((k, i) => k === c.children[i]) ? c : { ...c, children: kids };
    };
    const children = base.children.map(transformChild);
    decoNodeCache = nextDecoCache;
    return { kind: "root", children };
  };

  // Stable marker-relative decorations avoid the absolute-offset recovery pass
  // above. The common highlight case therefore constructs class maps only
  // for blocks that actually carry a highlight; clean blocks no longer have each
  // inline offset visited merely to produce an empty signature. Mixed/absolute
  // callers retain the generic path for exact legacy semantics.
  const applyBlockDecorations = (base: ProjTree, decorations: readonly Decoration[]): ProjTree => {
    const byBlock = new Map<string, AbsoluteDecoration[]>();
    for (const decoration of decorations) {
      if (!isBlockDecoration(decoration)) continue;
      const key = blockKey(decoration.block);
      const ranges = byBlock.get(key) ?? [];
      ranges.push({ from: decoration.from, to: decoration.to, className: decoration.className });
      if (ranges.length === 1) byBlock.set(key, ranges);
    }
    const classesByBlock = new Map<string, (offset: number) => string | undefined>();
    for (const [key, ranges] of byBlock) classesByBlock.set(key, buildClassAt(ranges));

    const nextDecoCache = new Map<string, DecoNode>();
    const transform = (node: BlockNode): BlockNode => {
      const key = blockKey(node.id);
      const classAt = classesByBlock.get(key);
      let sig = "";
      if (classAt !== undefined) {
        let offset = 0;
        for (const inline of node.inline) {
          const length = inline.kind === "text" ? inline.text.length : 1;
          for (let i = 0; i < length; i++) {
            lastDecorationInlineVisits++;
            const cls = classAt(offset++);
            if (cls !== undefined) sig += `${offset - 1}:${cls};`;
          }
        }
      }
      const kids = node.children.map(transform);
      const childrenSame = kids.length === node.children.length && kids.every((child, index) => child === node.children[index]);
      const cached = decoNodeCache.get(key);
      if (cached && cached.input === node && cached.sig === sig && childrenSame) {
        nextDecoCache.set(key, cached);
        return cached.out;
      }
      const inline = classAt === undefined || sig === "" ? node.inline : decoratedInline(node.inline, 0, classAt);
      const out = childrenSame && inline === node.inline
        ? node
        : Object.freeze({
          kind: "block",
          blockType: node.blockType,
          id: node.id,
          inline,
          children: kids,
          ...(node.unknown === true ? { unknown: true } : {}),
          ...(node.attrs === undefined ? {} : { attrs: node.attrs }),
        }) as BlockNode;
      nextDecoCache.set(key, { input: node, sig, out });
      return out;
    };
    // A shadow has no inline and no id, so no decoration can target it; recurse through it
    // to its real children and preserve its reference when none of them changed, so the
    // anti-churn guarantee (unchanged decorations over an unchanged doc yield
    // reference-stable nodes) still holds for a repaired document.
    const transformChild = (c: ChildNode): ChildNode => {
      if (c.kind !== "shadow") return transform(c);
      const kids = c.children.map(transform);
      return kids.length === c.children.length && kids.every((k, i) => k === c.children[i]) ? c : { ...c, children: kids };
    };
    const children = base.children.map(transformChild);
    decoNodeCache = nextDecoCache;
    return { kind: "root", children };
  };

  // Bit-identical to `buildForestFromCorrectedParents(assembled, correctedParent)`
  // (segment.ts — the pure-project() ORACLE, left untouched). Route-A reused unchanged
  // BlockNodes BY REFERENCE but rebuilt the key structure and VISITED every block each
  // pass (O(blocks) traversal). Route-B keeps route-A's reuse condition + frozen-node
  // contract UNCHANGED and adds two things:
  //   1. the key structure (`childrenOfKeys`/`rootKeys`/`presentKeys`) is PERSISTED
  //      across fast-path keystrokes and only rebuilt when `structureChanged`; and
  //   2. on a `!structureChanged` pass it SKIPS provably-clean subtrees without
  //      recursing into them, via up-front dirty propagation — so the traversal is
  //      O(dirty + ancestor depth), not O(blocks).
  //
  // The two modes:
  //   • `structureChanged` (rare — marker/indent/leaf-split/cycle): rebuild the key
  //     structure EXACTLY as the oracle does (a block whose corrected parent is
  //     present is that parent's child, else a root; doc order from iterating
  //     `assembled`), then run buildNode over the whole forest with the skip DISABLED.
  //     This IS route-A's proven-correct structural path.
  //   • `!structureChanged` (the common text keystroke): `dirtySet` = the dirty
  //     blocks (AssembledBlock changed this pass) ∪ their ancestors (walk up
  //     `correctedParent`). Completeness: on a non-structural pass a node's `children`
  //     array changes iff a DESCENDANT's AssembledBlock changed (no child was
  //     added/removed/reordered — that would be structural), so AB-changed ∪ ancestors
  //     is EXACTLY the set of nodes needing a rebuild; every other subtree is provably
  //     byte-identical to last pass and is grafted forward from `nodeCache`.
  //
  // `abOf(k)` resolves a key's CURRENT AssembledBlock in O(1) via pass 3's
  // `blockCache` — never rebuilt here. `structureChanged` MUST be
  // conservative (any doubt ⇒ true ⇒ the full structural path); a wrongly-false value
  // would serve a stale skipped subtree (guarded by the non-vacuity proof).
  //
  // The root list: a pass that is neither structural nor `regroup` (no block's type or parent
  // changed) keeps last pass's roots and their shadow grouping, which reads only those, so it
  // copies last pass's list and rebuilds only the roots in `dirtySet`, at their index; a rebuilt
  // root inside a shadow gets a new shadow, and every other shadow is reused. Such a pass also
  // updates `nodeCache` in place rather than starting a new one: no key comes or goes, so the
  // entries of the subtrees it skips stay valid.
  const buildForestIncremental = (
    assembled: readonly AssembledBlock[],
    correctedParent: ReadonlyMap<string, PositionId | undefined>,
    structureChanged: boolean,
    dirtyBlockKeys: ReadonlySet<string>,
    regroup = structureChanged,
  ): ProjTree => {
    const abOf = (k: string): AssembledBlock => blockCache.get(k)!; // O(1) current AB
    if (structureChanged) {
      // Rebuild the persisted key structure (the oracle's membership test).
      childrenOfKeys = new Map(); rootKeys = []; presentKeys = new Set();
      for (const b of assembled) presentKeys.add(blockKey(b.id));
      for (const b of assembled) {
        const k = blockKey(b.id);
        const cp = correctedParent.get(k);
        const cpk = cp ? blockKey(cp) : undefined;
        if (cpk !== undefined && presentKeys.has(cpk)) {
          const a = childrenOfKeys.get(cpk);
          if (a) a.push(k); else childrenOfKeys.set(cpk, [k]);
        } else rootKeys.push(k);
      }
    }
    // Dirty propagation (text mode only; in structural mode the skip is disabled so
    // this is unused). For each dirty key, walk up the corrected-parent chain adding
    // each ancestor, stopping at root or an already-marked node — O(dirty × depth).
    const dirtySet = new Set<string>();
    if (!structureChanged) {
      for (const k of dirtyBlockKeys) {
        let cur: string | undefined = k;
        while (cur !== undefined && !dirtySet.has(cur)) {
          dirtySet.add(cur);
          const cp = correctedParent.get(cur);
          cur = cp ? blockKey(cp) : undefined; // walk up to root
        }
      }
    }
    const nextCache = structureChanged ? new Map<string, CachedNode>() : nodeCache;
    let allocs = 0, visits = 0;
    const buildNode = (k: string): BlockNode => {
      visits++;
      const cached = nodeCache.get(k);
      // SKIP a provably-clean subtree: text mode + not dirty + cached ⇒ the whole
      // subtree (this node and all descendants) is unchanged. Carry the cached node
      // forward with NO recursion and NO `kids` array.
      // (`nextCache` is `nodeCache` itself on this path, so the subtree's descendant
      // entries stay; do not recurse here, that would defeat the skip.)
      if (!structureChanged && cached && !dirtySet.has(k)) { nextCache.set(k, cached); return cached.node; }
      const ab = abOf(k);
      const childKeys = childrenOfKeys.get(k);
      const kids = childKeys ? childKeys.map(buildNode) : EMPTY_KIDS; // children before parent
      // Route-A reuse (UNCHANGED): reuse iff this node's AB is ref-identical AND every
      // child was reused. Still fires for a pure-ancestor node whose own AB is
      // unchanged but a descendant changed — it rebuilds because a `kids` element
      // differs. Reuses a MOVED node's own subtree too (a BlockNode stores no parent;
      // only ancestor `children` arrays carry parentage), which is why the cycle-break
      // regression holds — do NOT key reuse on the parent.
      if (cached && cached.ab === ab && cached.node.children.length === kids.length && kids.every((c, i) => c === cached.node.children[i])) {
        nextCache.set(k, cached); // REUSE by reference — no allocation (wrapper reused too)
        return cached.node;
      }
      allocs++;
      // Field order MATCHES the oracle's `finalize` (segment.ts) exactly —
      // kind, blockType, id, inline, children — so the output is bit-identical
      // even under raw key-order-sensitive JSON.stringify, not just stableStringify.
      const node = Object.freeze({
        kind: "block",
        blockType: ab.blockType,
        id: ab.id,
        inline: ab.inline,
        children: kids,
        ...(isUnknownBlock(ab, schema) ? { unknown: true } : {}),
        ...(ab.attrs === undefined ? {} : { attrs: ab.attrs }),
      }) as BlockNode;
      nextCache.set(k, { node, ab });
      return node;
    };
    let children: ChildNode[];
    if (regroup) {
      // Shadow enclosure runs through the SAME function as the pure oracle
      // (`encloseRootInvalid`, segment.ts) rather than a parallel implementation, so the
      // differential harness cannot drift: identical inputs, identical code, identical tree.
      children = encloseRootInvalid(
        rootKeys.map((k) => ({ node: buildNode(k), ab: abOf(k) })),
        (k) => blockCache.get(k)?.blockType,
        currentDeadTypeOf,
        schema,
      );
      rootIndexByKey = new Map();
      children.forEach((c, i) => {
        if (c.kind === "block") rootIndexByKey.set(blockKey(c.id), i);
        else for (const m of c.children) rootIndexByKey.set(blockKey(m.id), i);
      });
    } else {
      children = lastChildren.slice();
      for (const k of dirtySet) {
        const i = rootIndexByKey.get(k);
        if (i === undefined) continue;
        const node = buildNode(k);
        const at = children[i]!;
        children[i] = at.kind === "block" ? node : { kind: "shadow", blockType: at.blockType, children: at.children.map((c) => (blockKey(c.id) === k ? node : c)) };
      }
    }
    lastChildren = children;
    nodeCache = nextCache;
    lastForestNodeAllocs = allocs;
    lastForestVisits = visits;
    return { kind: "root", children };
  };

  const projectBase = (doc: Doc): ProjTree => {
    if (phasesOn) phaseAcc.calls++;
    currentDeadTypeOf = deadMarkerTypeIn(doc);
    // Pass 1: the chunk list with live-offset bounds [lo, hi), O(chunks), built only for a pass
    // that needs every chunk: the version diff of an unverified store (and the cold walk it
    // feeds), and mark-dirty for new mark ops. A verified successor with no new mark ops reads
    // only its changed chunks (`chunkList` below).
    type ChunkAt = { id: ChunkId; runs: readonly Run[]; version: number; lo: number; hi: number };
    let builtChunks: ChunkAt[] | undefined;
    const allChunks = (): ChunkAt[] => {
      if (builtChunks) return builtChunks;
      const t0Pass1 = _t();
      builtChunks = [];
      let lo = 0;
      for (const chunk of doc.store.chunks()) {
        const hi = lo + chunk.liveLength;
        builtChunks.push({ id: chunk.id, runs: chunk.runs, version: chunk.version, lo, hi });
        lo = hi;
      }
      _acc("pass1_chunklist", t0Pass1);
      return builtChunks;
    };
    // The chunks with these ids, in document order. Without the full list, each is looked up and
    // placed by its first run's live offset (a dead run's is its collapse point: the same `lo`).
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

    // Splice-dirty: new chunk id, or version bumped vs the cached entry. Tracked
    // separately from mark-dirty below — the mark index's sync (Mechanism 2) only
    // cares about chunks whose RUNS actually changed, not ones dirtied solely by
    // an overlapping mark add/remove (those never move any anchor).
    const t0Splice = _t();
    const lineage = doc.store.lineage;
    // FOREIGN-lineage guard: this store is neither the same as, nor the immediate successor of,
    // the one we last projected (a branch / undo / cross-document doc). Our incremental caches
    // key on ids that collide across lineages, so reusing them would corrupt the output — reset
    // to cold start and fall through to the version-diff branch below (now against an EMPTY cache,
    // so every chunk is dirty and the whole doc is rebuilt correctly). This is what epoch
    // arithmetic could not detect: a same-epoch foreign store passed the fast path and served a
    // stale (indeed corrupted) tree.
    //
    // `resetReason` TAGS this branch as the cause of the cold caches the rest of the pass runs
    // against, at the site that knows it. Pass 3 cannot tell its two triggers apart from the
    // inside — a first-ever call and a post-reset pass both arrive with `lastLineage === undefined`
    // and empty caches — so deriving the reason down there would mean re-computing a fact this
    // branch already knew and threw away. Consumed by `structureDirtyReason` below.
    let resetReason: string | null = null;
    if (lastLineage !== undefined && lineage !== lastLineage && doc.store.prevLineage !== lastLineage) {
      resetIncrementalState();
      lastLineage = undefined; // treat the remainder of this pass as a cold start
      resetReason = "foreign-lineage";
    }
    let spliceDirty: Set<ChunkId>;
    // The chunk ids last pass held that this store does not: none for the same store, the store's
    // own single-step delta for a verified successor, and otherwise (undefined) found below by
    // comparing every chunk id with the cache's.
    let removedIds: readonly ChunkId[] | undefined;
    if (lastLineage !== undefined && lineage === lastLineage) {
      removedIds = [];
      // SAME store OBJECT as our last project() (a mark-only op — addMark / removeMark /
      // turnInto / indent — appends to doc.markOps but reuses the same immutable store, so
      // its identity is unchanged). No leaf's runs can have changed, so nothing is
      // splice-dirty — skip the O(chunks) scan. (Mark-dirty below still dirties the chunks
      // the new mark ops overlap; that path is independent.)
      spliceDirty = new Set<ChunkId>();
    } else if (lastLineage !== undefined && doc.store.prevLineage === lastLineage) {
      // TRUE immediate successor (this store's predecessor IS the one we last projected —
      // identity-verified, not epoch arithmetic): its single-step `changedChunks()` delta IS
      // the splice-dirty set — O(changed), not an O(chunks) version scan. A new chunk id
      // (leaf split) is in the delta; clean chunks are absent, so their cached entries reuse.
      spliceDirty = new Set(doc.store.changedChunks());
      removedIds = doc.store.removedChunks();
    } else {
      // Reached ONLY with an EMPTY cache: the cold start (first call), or immediately after the
      // foreign-lineage guard above ran `resetIncrementalState()` and cleared everything. So this
      // O(chunks) version diff (new chunk id, or a version bumped vs the cached entry) sees every
      // chunk as `!cached` ⇒ all dirty ⇒ full rebuild. (A foreign doc with a POPULATED cache never
      // reaches here — the guard resets first. This is the case epoch arithmetic wrongly skipped via
      // `=== lastEpoch`, silently serving a corrupted tree; identity + reset make it correct.)
      //
      // This branch reports for ITSELF, and names its own fact: the store handed to us is not a
      // verified single-step successor, so `changedChunks()`'s delta cannot be trusted and every
      // chunk's version is scanned instead. WHY it is unverified is pass 3's report to make
      // (`cold-start` / `foreign-lineage`), which is why this reason does not try to say.
      //
      // An earlier draft folded this into pass 3's single report, on the argument that this branch
      // cannot be reached without pass 3 also falling back (both need empty caches). That is true
      // of today's code and it made the gate blind: breaking the successor check above — the
      // relaxation one might reach for to serve batches — sent every keystroke through this
      // O(chunks) scan with warm caches, and the negative gate stayed green because pass 3 was
      // still happily on its fast path. Two fast paths, two fallbacks, two reports.
      fallbackSink({ layer: "projector", reason: "unverified-successor" });
      spliceDirty = new Set<ChunkId>();
      for (const c of allChunks()) {
        const cached = cache.get(c.id);
        if (!cached || cached.version !== c.version) spliceDirty.add(c.id);
      }
    }
    lastLineage = lineage;
    const dirty = new Set<ChunkId>(spliceDirty);
    _acc("splice_dirty", t0Splice);

    // Mark-dirty: resolve ONLY the new ops appended since the last call (markOps is
    // append-only), and dirty every chunk each one's resolved [s,e) overlaps. Anchors
    // are resolved directly (resolveAnchor is O(1) dispatch + a doc.store lookup, no
    // prebuilt index needed). Chunks are visited via `firstChunkIndexAfter`'s binary
    // search + a forward walk bounded by `e`, not a full linear scan — O(log chunks +
    // overlapped) per op instead of O(chunks).
    const t0Mark = _t();
    const newOps = doc.markOps.slice(prevMarkOpCount);
    for (const op of newOps) {
      const chunks = allChunks();
      const s = resolveAnchor(doc, op.start);
      const e = resolveAnchor(doc, op.end);
      let i = firstChunkIndexAfter(chunks, s); // first chunk with hi > s
      while (i < chunks.length && chunks[i]!.lo < e) { // chunks sorted by lo: lo >= e means no further overlap
        dirty.add(chunks[i]!.id);
        i++;
      }
    }
    _acc("mark_dirty", t0Mark);

    // Advance the mark index: the first call builds it fresh from `doc`
    // (nothing to add from yet); every later call just indexes the new tail of
    // `doc.markOps`. Splices need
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
    // Mechanism 3) in `cache`, in place; clean chunks keep their entries. O(dirty chunks'
    // content). An id that left the store is evicted below, where its absence is found.
    const t0Pass2 = _t();
    let recomputeCount = 0;
    // `structureDirtyReason` (pass 3's one fallback): non-null iff there are no caches to patch
    // (a cold start, or the empty caches the foreign-lineage guard leaves), so pass 3 walks every
    // chunk. It is a REASON, not a boolean, so the sink can name which one fired; `resetReason`
    // (pass 1) takes precedence over the bare `cold-start`: after the foreign-lineage guard the
    // caches ARE empty, but "foreign lineage" is why, and the emptiness is its symptom. A
    // `assembledCache` is never empty after a pass (the empty document has its IMPLICIT block).
    const structureDirtyReason: string | null = resetReason ?? (assembledCache.length === 0 ? "cold-start" : null);
    // Whether a block boundary may have moved: a dirty chunk's shape changed, or a chunk id came
    // (a leaf split) or went (a repack). Pass 3 then re-walks the changed region instead of
    // patching blocks in place; neither is a fallback.
    let shapeMoved = false;
    const dirtyChunks = chunkList(dirty);
    for (const c of dirtyChunks) {
      const items = buildChunkItems(c.runs, c.lo, c.hi, idx, projectSlot, schema);
      const segments = segmentChunkItems(items);
      const shape = chunkShape(segments);
      // Compare to the OLD cached shape (read BEFORE it's overwritten below). A missing old
      // entry means a brand-new chunk id.
      const oldShape = cache.get(c.id)?.shape;
      if (!oldShape || !shapeEqual(oldShape, shape)) shapeMoved = true;
      cache.set(c.id, { version: c.version, items, segments, shape });
      recomputeCount++;
    }
    _acc("pass2_total", t0Pass2);
    prevMarkOpCount = doc.markOps.length;
    lastRecomputes = recomputeCount;

    // Chunk-id REMOVAL (a vanished old id): blocks may have lived in it, so pass 3 re-walks, and its
    // cache entry is evicted. sumTree retires ids when its rebuild-first fallback repacks the tree
    // into fewer leaves. A verified successor names them (`removedChunks()`, O(removed)); any other
    // store is compared id by id with the cache, which holds exactly last pass's ids (O(chunks);
    // reached only with a cache emptied by a cold start or a foreign-lineage reset).
    let goneChunks = removedIds;
    if (goneChunks === undefined) {
      const ids = new Set(allChunks().map((c) => c.id));
      goneChunks = [...cache.keys()].filter((id) => !ids.has(id));
    }
    if (goneChunks.length > 0) shapeMoved = true;
    for (const id of goneChunks) cache.delete(id);

    // Pass 3 (Mechanism 3 — block-incremental assembly): derive the document's block list from
    // each chunk's cheap `segments` decomposition (never a CLEAN chunk's raw item content),
    // touching only the chunks that changed. A block's inline is only rebuilt (concat contributing
    // chunks' inline + `mergeInline` seam-merge) when at least one contributing chunk is dirty;
    // otherwise its previously-cached merged inline is reused verbatim. `prov`: the ordered parts
    // feeding this block's inline, captured DURING the walk so a later pass can rebuild a dirty
    // block's inline, or find the chunks around it, without re-walking.
    interface BlockAgg { readonly key: string; readonly block: RawBlock; readonly parts: (readonly InlineNode[])[]; readonly prov: Provenance[]; dirty: boolean }
    const t0Pass3 = _t();

    // The set of block keys whose AssembledBlock was rebuilt this pass (new keys included),
    // exposed to pass 4: its raw-field patch and route-B traversal read it.
    let dirtyBlockKeys = new Set<string>();

    // The block keys this pass added and removed (pass 4 reads them).
    const addedKeys = new Set<string>();
    const removedKeys = new Set<string>();

    // A block's position in document order: its marker's live offset (a dead marker reads as its
    // collapse point, so the order holds, with ties), and -1 for the leading IMPLICIT block.
    const offsetOfBlock = (id: PositionId): number => {
      if (pidEquals(id, IMPLICIT)) return -1;
      const o = doc.store.offsetOf(id);
      if (o === null) throw new Error(`projector: block ${blockKey(id)} has no position in the store`);
      return o;
    };
    // The first index in `blocks` (document order) whose block sits at or after offset `o`.
    const lowerBound = (blocks: readonly AssembledBlock[], o: number): number => {
      let lo = 0, hi = blocks.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (offsetOfBlock(blocks[mid]!.id) < o) lo = mid + 1; else hi = mid;
      }
      return lo;
    };
    // The indices in `blocks` of the blocks with these keys: a binary search each, or one scan
    // when there are many of them (a mark over the whole document dirties every block).
    const indicesOf = (blocks: readonly AssembledBlock[], keys: ReadonlySet<string>): Set<number> => {
      const out = new Set<number>();
      if (keys.size * 16 > blocks.length) {
        blocks.forEach((b, i) => { if (keys.has(blockKey(b.id))) out.add(i); });
      } else {
        for (const key of keys) {
          const id = blockCache.get(key)!.id;
          let i = lowerBound(blocks, offsetOfBlock(id));
          while (i < blocks.length && blockKey(blocks[i]!.id) !== key) i++;
          out.add(i);
        }
      }
      if (out.size !== keys.size || out.has(blocks.length)) throw new Error("projector: a block is missing from last pass's sequence");
      return out;
    };

    // Pass 3 when a block boundary may have moved (a marker came or went, a leaf split, a chunk
    // id retired, or a cold start, where every chunk is dirty): re-walk only the changed REGION
    // and splice its blocks into last pass's sequence.
    //
    // The region. `replaced` is the old blocks fed by a dirty or retired chunk, plus, for each
    // dirty chunk that now opens with continuing text, the block open at its start (`blockAt`).
    // The region's segments are the dirty chunks' new segments plus every clean-chunk segment in
    // a replaced block's provenance, walked in document order (chunk `lo`, then segment index).
    //
    // The invariant: every block NOT replaced is fed only by clean segments outside the region,
    // and keeps its key, its AssembledBlock (by reference) and its order. A clean chunk's cached
    // segments are identical, and positions never reorder: a split or repack changes only which
    // chunk holds them, and every chunk it touches is dirty. The region is closed in one step: a
    // leading segment in it belongs, old and new, to a block whose piece is also in it, because a
    // clean piece between the two would have owned that segment. So each contiguous run of
    // region segments (a group) opens with a piece (or at the document start), and its old blocks
    // are consecutive in last pass's sequence; the group's new blocks go where they stood.
    const runRegion = (): AssembledBlock[] => {
      const gone = new Set(goneChunks);
      const replaced = new Set<string>();
      for (const id of dirty) for (const k of blocksOfChunk.get(id) ?? []) replaced.add(k);
      for (const id of gone) for (const k of blocksOfChunk.get(id) ?? []) replaced.add(k);
      for (const c of dirtyChunks) {
        if (cache.get(c.id)!.segments.leading.length === 0) continue;
        const k = blockKey(doc.store.blockAt(c.lo) ?? IMPLICIT);
        if (blockCache.has(k)) replaced.add(k);
      }
      // The empty document's synthetic block is fed by no chunk, so nothing above names it.
      const only = assembledCache.length === 1 ? blockKey(assembledCache[0]!.id) : undefined;
      if (only !== undefined && provenanceOfBlock.get(only)?.length === 0) replaced.add(only);

      type Seg = { readonly chunkId: ChunkId; readonly lo: number; readonly hi: number; readonly idx: number; readonly first: number; readonly last: number };
      const segOf = (chunkId: ChunkId, lo: number, hi: number, idx: number): Seg => {
        const s = cache.get(chunkId)!.segments;
        return { chunkId, lo, hi, idx, first: s.leading.length > 0 ? -1 : 0, last: s.pieces.length - 1 };
      };
      const segs: Seg[] = [];
      for (const c of dirtyChunks) {
        const s = cache.get(c.id)!.segments;
        if (s.leading.length > 0) segs.push(segOf(c.id, c.lo, c.hi, -1));
        for (let i = 0; i < s.pieces.length; i++) segs.push(segOf(c.id, c.lo, c.hi, i));
      }
      const placed = new Map<ChunkId, { lo: number; hi: number }>();
      for (const k of replaced) {
        for (const p of provenanceOfBlock.get(k) ?? []) {
          if (dirty.has(p.chunkId) || gone.has(p.chunkId)) continue;
          let at = placed.get(p.chunkId);
          if (at === undefined) {
            const chunk = doc.store.chunk(p.chunkId);
            const first = chunk?.runs[0];
            const lo = first && doc.store.offsetOf(first.kind === "text" ? first.startId : first.id);
            if (!chunk || lo === undefined || lo === null) throw new Error(`projector: chunk ${p.chunkId} has no position in the store`);
            at = { lo, hi: lo + chunk.liveLength };
            placed.set(p.chunkId, at);
          }
          segs.push(segOf(p.chunkId, at.lo, at.hi, p.pieceIdx));
        }
      }
      segs.sort((a, b) => a.lo - b.lo || a.idx - b.idx);

      // The walk, exactly as a whole-document walk would make these blocks. `groups` holds the
      // index in `walked` where each contiguous group starts.
      const walked: BlockAgg[] = [];
      const groups: number[] = [];
      let current: BlockAgg | null = null;
      let prev: Seg | undefined;
      for (const s of segs) {
        const contiguous = prev !== undefined && (prev.chunkId === s.chunkId
          ? s.idx === prev.idx + 1
          : prev.idx === prev.last && s.idx === s.first && s.lo === prev.hi);
        if (!contiguous) { current = null; groups.push(walked.length); }
        const entry = cache.get(s.chunkId)!;
        const chunkDirty = dirty.has(s.chunkId);
        if (s.idx === -1) {
          if (current === null) {
            if (s.lo !== 0) throw new Error(`projector: the changed region opens inside a block (chunk ${s.chunkId})`);
            current = { key: blockKey(IMPLICIT), block: { id: IMPLICIT, blockType: schema.textBlock, parent: undefined }, parts: [], prov: [], dirty: false };
            walked.push(current);
          }
          current.parts.push(entry.segments.leading);
          current.prov.push({ chunkId: s.chunkId, kind: "leading", pieceIdx: -1 });
          if (chunkDirty) current.dirty = true;
        } else {
          const piece = entry.segments.pieces[s.idx]!;
          current = { key: blockKey(piece.block.id), block: piece.block, parts: [piece.inline], prov: [{ chunkId: s.chunkId, kind: "piece", pieceIdx: s.idx }], dirty: chunkDirty };
          walked.push(current);
        }
        prev = s;
      }
      if (walked.length === 0 && replaced.size === assembledCache.length) {
        // The document is now empty: the same empty IMPLICIT paragraph `assembleForest` makes.
        groups.push(0);
        walked.push({ key: blockKey(IMPLICIT), block: { id: IMPLICIT, blockType: schema.textBlock, parent: undefined }, parts: [], prov: [], dirty: true });
      }

      // A walked block reuses last pass's AssembledBlock when no part came from a dirty chunk and
      // its parts are the same ones as before.
      const sameProv = (a: readonly Provenance[] | undefined, b: readonly Provenance[]): boolean =>
        a !== undefined && a.length === b.length && a.every((p, i) => p.chunkId === b[i]!.chunkId && p.kind === b[i]!.kind && p.pieceIdx === b[i]!.pieceIdx);
      let blockRecomputeCount = 0;
      const made = walked.map((agg) => {
        const cached = blockCache.get(agg.key);
        if (cached === undefined) addedKeys.add(agg.key);
        else if (!agg.dirty && sameProv(provenanceOfBlock.get(agg.key), agg.prov)) return cached;
        blockRecomputeCount++;
        dirtyBlockKeys.add(agg.key);
        const flat: InlineNode[] = ([] as InlineNode[]).concat(...agg.parts);
        return Object.freeze({
          id: agg.block.id,
          blockType: agg.block.blockType,
          parent: agg.block.parent,
          ...(agg.block.attrs === undefined ? {} : { attrs: agg.block.attrs }),
          inline: mergeInline(flat),
        }) as AssembledBlock;
      });
      const walkedKeys = new Set(walked.map((agg) => agg.key));
      for (const k of replaced) if (!walkedKeys.has(k)) removedKeys.add(k);

      // Splice: drop the replaced blocks and put each group where its first block belongs.
      const old = assembledCache;
      const drop = indicesOf(old, replaced);
      const at = groups.map((g) => (old.length === 0 ? 0 : lowerBound(old, offsetOfBlock(walked[g]!.block.id))));
      const assembled: AssembledBlock[] = [];
      let g = 0;
      for (let i = 0; i <= old.length; i++) {
        for (; g < groups.length && at[g] === i; g++) {
          const end = g + 1 < groups.length ? groups[g + 1]! : walked.length;
          for (let j = groups[g]!; j < end; j++) assembled.push(made[j]!);
        }
        if (i < old.length && !drop.has(i)) assembled.push(old[i]!);
      }

      // The caches, patched in place. A dirty chunk's block list is re-derived from the walk; a
      // clean chunk in the region keeps its pieces' blocks, and only its leading segment's owner
      // (always the first entry) can change.
      for (const k of removedKeys) { blockCache.delete(k); provenanceOfBlock.delete(k); }
      for (const id of gone) blocksOfChunk.delete(id);
      for (const c of dirtyChunks) blocksOfChunk.set(c.id, []);
      walked.forEach((agg, i) => {
        blockCache.set(agg.key, made[i]!);
        provenanceOfBlock.set(agg.key, agg.prov);
        for (const p of agg.prov) {
          const list = blocksOfChunk.get(p.chunkId)!;
          if (dirty.has(p.chunkId)) list.push(agg.key);
          else if (p.kind === "leading") list[0] = agg.key;
        }
      });
      assembledCache = assembled; lastBlockRecomputes = blockRecomputeCount;
      return assembled;
    };

    // Fast path (no boundary moved) — O(dirty blocks). The sequence + all three maps
    // are still valid: copy last pass's assembled array by reference (the sole
    // O(blocks) residual — a raw pointer copy) and rebuild ONLY the blocks fed by a
    // dirty chunk, from CURRENT chunk data, in place.
    const runFastPath = (): AssembledBlock[] => {
      const assembled = assembledCache.slice(); // one O(blocks) ref-copy — the sole non-sublinear residual
      dirtyBlockKeys = new Set<string>(); // hoisted — pass 4 reads this for the route-B skip
      // Iterate the dirty SET (O(dirty)), not all chunks — this is the O(dirty blocks) path.
      for (const id of dirty) for (const k of (blocksOfChunk.get(id) ?? [])) dirtyBlockKeys.add(k);
      let blockRecomputeCount = 0;
      for (const key of dirtyBlockKeys) {
        const prov = provenanceOfBlock.get(key)!;
        const flat: InlineNode[] = [];
        for (const p of prov) {
          const seg = cache.get(p.chunkId)!.segments;
          const part = p.kind === "leading" ? seg.leading : seg.pieces[p.pieceIdx]!.inline;
          for (const n of part) flat.push(n);
        }
        // READ THE CURRENT RawBlock (the turnInto trap): the block's own piece
        // marker, freshly rebuilt this pass — NEVER copy blockType/parent from the
        // stale cached AssembledBlock. `turnInto` (paragraph→heading) changes a
        // marker's attrs but not its id, so the shape is unchanged and it takes THIS
        // fast path; reading the cached block would render the OLD type.
        const start = prov.find((p) => p.kind === "piece");
        const rb: RawBlock = start
          ? cache.get(start.chunkId)!.segments.pieces[start.pieceIdx]!.block
          : { id: IMPLICIT, blockType: schema.textBlock, parent: undefined }; // leading-only IMPLICIT block
        const ab = Object.freeze({
          id: rb.id,
          blockType: rb.blockType,
          parent: rb.parent,
          ...(rb.attrs === undefined ? {} : { attrs: rb.attrs }),
          inline: mergeInline(flat),
        }) as AssembledBlock;
        blockCache.set(key, ab);
        blockRecomputeCount++;
      }
      for (const i of indicesOf(assembled, dirtyBlockKeys)) assembled[i] = blockCache.get(blockKey(assembled[i]!.id))!;
      assembledCache = assembled; lastBlockRecomputes = blockRecomputeCount;
      return assembled;
    };

    // One report, carrying the tag its assignment site attached — never a reason re-derived here
    // from state the causes already knew (see `structureDirtyReason`'s declaration). A cold pass
    // is the region walk over every chunk, against empty caches.
    const structureDirty = structureDirtyReason !== null;
    if (structureDirtyReason !== null) fallbackSink({ layer: "projector", reason: structureDirtyReason });
    const assembled = structureDirty || shapeMoved ? runRegion() : runFastPath();
    lastStructureDirty = structureDirty;
    _acc("pass3_blocks", t0Pass3);

    // Pass 4 (incremental forest assembly): `buildForest` recomputes
    // `resolveParent` for EVERY block and rebuilds the whole tree every call — the
    // remaining O(blocks) cost Mechanism 3 (Pass 3, above) didn't address, since a
    // block's INLINE going dirty says nothing about whether its CORRECTED PARENT
    // needs re-deriving. Cache blockId -> {raw, correctedParent} across calls (the
    // closure vars above) and skip the recompute whenever nothing that could move a
    // corrected parent happened.
    const t0Pass4 = _t();
    // Only the blocks pass 3 rebuilt (`dirtyBlockKeys`, new ones included) can have a new raw type
    // or parent (see below), and only `removedKeys` left, so last pass's map is patched in place
    // for them alone.
    const rawOf = (b: AssembledBlock): RawBlock => ({ id: b.id, blockType: b.blockType, parent: b.parent });
    const rawChanges = new Map<string, RawBlock>();
    for (const k of dirtyBlockKeys) rawChanges.set(k, rawOf(blockCache.get(k)!));
    const byId = blockRawCache;

    // A block's raw (uncorrected) {blockType, parent} can only differ from last pass
    // if ITS OWN chunk was rebuilt this call with a different value than cached
    // (clean chunks reuse byte-identical cached SegItems, so their blocks' raw info
    // is provably unchanged) — a brand-new block (no prior cache entry) counts too.
    // `removed` catches the dual case: a marker present last pass but tombstoned
    // this call, which can ORPHAN whatever referenced it as parent even
    // though no indent/turnInto op was involved at all — bounding exactly which
    // survivors that touches needs a reverse raw-parent index this cache doesn't
    // keep, so it's routed straight to the full recompute below rather than guessed.
    // `anyParentChanged`: true iff an EXISTING block's raw `parent` field itself
    // differs from last pass (as opposed to only its `blockType`, or a brand-new
    // block with no prior cache entry to compare against). This is the specific
    // signal the cycle-break valve (below) keys on — a parent pointer moving is
    // the only kind of change that can open (or close) a cycle; a blockType-only
    // change can reparent local children via invalid-nesting but can never alter
    // any ancestor chain.
    const changedOrNewRoots = new Set<string>();
    let anyParentChanged = false;
    for (const [k, now] of rawChanges) {
      const prev = blockRawCache.get(k);
      if (!prev || prev.blockType !== now.blockType || !parentIdEquals(prev.parent, now.parent)) changedOrNewRoots.add(k);
      if (prev && !parentIdEquals(prev.parent, now.parent)) anyParentChanged = true;
    }
    for (const [k, now] of rawChanges) blockRawCache.set(k, now);
    for (const k of removedKeys) blockRawCache.delete(k);
    const removed = removedKeys.size > 0;

    let tree: ProjTree;
    let forestRecomputeCount: number;

    if (changedOrNewRoots.size === 0 && !removed) {
      // Fast path: nothing that could move a corrected parent happened (plain
      // text/mark edits never touch a block's blockType/parent) — reuse the cached
      // corrected-parent map verbatim. NO resolveParent call this pass.
      //
      // This is the ONLY branch where the corrected-parent structure is
      // provably unchanged, so `parentStructureChanged = false`. Route-B's skip-clean
      // traversal runs iff pass 3 was ALSO non-structural
      // (`structureChanged = structureDirty || false`); if pass 3 rebuilt the block
      // sequence (`structureDirty`), the full structural path runs — conservative.
      const structureChanged = structureDirty; // parentStructureChanged = false here
      tree = buildForestIncremental(assembled, correctedParentCache, structureChanged, dirtyBlockKeys);
      forestRecomputeCount = 0;
    } else if (removed) {
      fallbackSink({ layer: "projector", reason: "block-removed" });
      const full = fullRecompute(assembled, byId, schema);
      // parentStructureChanged = true (a block was removed / parents moved) ⇒
      // structureChanged is necessarily true ⇒ the full route-A structural path runs.
      tree = buildForestIncremental(assembled, full.correctedParent, true, dirtyBlockKeys);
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
        const { parent, reason } = resolveParentDetailed(raw, byId, schema);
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
        // `cycleDetected` is the flag the loop above SET while resolving; reading it here is
        // reading the gate's own disjunct, not re-deriving a discarded fact — the two arms of
        // the `||` are exactly the two clients, so they get exactly two reasons.
        fallbackSink({ layer: "projector", reason: cycleDetected ? "cycle-formed" : "cycle-broken" });
        // A cycle's root-promotion (or its
        // reversal) ripples to EVERY block whose ancestor chain passes through the
        // cyclic pair, however far from the predicted set that block sits (walking
        // up from it re-enters the same cycle and re-triggers the "revisit" check)
        // — not provably bounded, so verify by falling back to a full rebuild
        // rather than trust the local patch. Correctness first.
        const full = fullRecompute(assembled, byId, schema);
        // parentStructureChanged = true (a cycle formed/broke) ⇒ structureChanged
        // true ⇒ full route-A structural path (the skip is disabled, W not stranded).
        tree = buildForestIncremental(assembled, full.correctedParent, true, dirtyBlockKeys);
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
        // Route-C: did any recomputed corrected-parent ACTUALLY differ from the cache? Domain = the full
        // `predicted` set (the branch has already proven nothing outside it can move). `.has(k)` is
        // load-bearing — Map.get aliases absent (a NEW block ⇒ structural) with present-as-undefined (root);
        // parentIdEquals handles PositionId↔undefined (had-a-parent ↔ root) transitions.
        let parentMapChanged = false;
        for (const k of predicted) {
          if (!correctedParentCache.has(k) || !parentIdEquals(correctedParentCache.get(k), patched.get(k))) { parentMapChanged = true; break; }
        }
        if (!parentMapChanged) {
          // INVARIANT: the corrected-parent map is byte-identical to the cache ⇒ no reparent, no orphan flip,
          // and no cycle (a cycle-forming patch is a difference AND is caught by `cycleDetected` above, which
          // routes structural before this code). So route-B's persisted childrenOfKeys/rootKeys/presentKeys are
          // valid and structural-ness is driven only by pass 3. Reuse the cache VERBATIM — no O(blocks) copy
          // (this is a leaf-`turnInto`: blockType changed, no parent moved; the retyped block's new blockType is
          // in `dirtyBlockKeys` from pass 3, so route-B rebuilds its node and reuses its children by reference).
          // A type changed, so the roots are regrouped (shadow enclosure reads types).
          tree = buildForestIncremental(assembled, correctedParentCache, structureDirty, dirtyBlockKeys, true);
          forestRecomputeCount = predicted.size; // resolveParent still ran for `predicted`
          // correctedParentCache unchanged (values identical); hadCycle untouched (as in this branch today).
        } else {
          // A corrected-parent moved (indent, or a containment-flipping turnInto) — patch the map, rebuild
          // structurally (`structureChanged = true`), exactly as before route-C.
          const nextCorrectedParent = new Map(correctedParentCache);
          for (const [k, v] of patched) nextCorrectedParent.set(k, v);
          tree = buildForestIncremental(assembled, nextCorrectedParent, true, dirtyBlockKeys);
          correctedParentCache = nextCorrectedParent;
          forestRecomputeCount = predicted.size;
        }
      }
    }
    blockRawCache = byId;
    lastForestRecomputes = forestRecomputeCount;
    _acc("pass4_forest", t0Pass4);

    return tree;
  };

  // Public entry: run the (untouched) no-deco incremental projection, then — only
  // when decorations are supplied — overlay them in a post-pass. Omitted/empty
  // decorations return the base tree verbatim, so the no-deco path and all its
  // counters (recomputes / blockRecomputes / forestRecomputes / reference-skip) are
  // byte-for-byte unchanged.
  const project = (doc: Doc, decorations?: readonly Decoration[]): ProjTree => {
    lastDecorationInlineVisits = 0;
    const base = projectBase(doc);
    if (decorations === undefined || decorations.length === 0) return base;
    return applyDecorations(base, doc, decorations);
  };

  return Object.freeze({
    project, recomputes: () => lastRecomputes, blockRecomputes: () => lastBlockRecomputes,
    forestRecomputes: () => lastForestRecomputes,
    lastStructureDirty: () => lastStructureDirty, assembledBlocks: () => assembledCache.slice(), // slice: hand out a fresh container so a caster can't mutate the live cache (element identities preserved — that's what the ref-stability test checks)
    forestNodeAllocs: () => lastForestNodeAllocs, forestVisits: () => lastForestVisits,
    decorationInlineVisits: () => lastDecorationInlineVisits,
  });
};

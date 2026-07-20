# Pass-3 Block-Assembly Incrementalization Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development. Steps use
> checkbox (`- [ ]`) syntax.

**Goal:** Make pass 3 (block-assembly) O(dirty blocks) on text keystrokes via a block-sequence valve,
cutting the ~38–43% project-phase cost, and producing reference-stable `AssembledBlock` identities for
pass 4.

**Architecture:** A fast path (block sequence unchanged) that reuses cached `AssembledBlock`s by
reference and rebuilds only dirty blocks' `AssembledBlock` from current chunk data; a structural fallback
(the current O(chunks) walk, extended to build the caches) taken on any block-boundary shape change or
chunk-id-set change. Realizes [the pass-3 design spec](../specs/2026-07-20-pass3-block-assembly-incremental-design.md)
/ [ADR 011](../../decisions/011-project-phase-sublinearization.md) §2.

**Tech Stack:** TS strict (noUncheckedIndexedAccess, verbatimModuleSyntax), ESM, vitest + fast-check.

## Global Constraints

- No classes; no dependencies. Intra-package imports `.js`; `@zettel/*` no extension.
- **`buildChunkItems`, `segmentChunkItems`, `mergeInline`, `buildForestFromCorrectedParents`, pass 4,
  the mark index, the store — UNCHANGED this task.** Only `projector.ts`'s pass 2 (shape capture) + pass
  3 (the valve) change.
- **Chunk-locality:** a cached `AssembledBlock` carries only data from its own provenance chunks — id,
  blockType, **raw** `parent`, inline. NEVER a corrected parent (correction is pass 4).
- **Fallback is the sound oracle:** any unproven fast-path precondition ⇒ fallback. Correctness first.
- The `assembled` array handed to pass 4 must be **byte-identical** to today's every keystroke
  (differential harness gate). Public `Projector` interface unchanged (`blockRecomputes()` still valid).
- TS strict green + full suite green after the task.

---

## Task 4: Pass-3 block-sequence valve

**Files:**
- Modify: `packages/projection/src/projector.ts`
- Test: `packages/projection/src/projection-incremental.test.ts` (new, or add to an existing projection
  test file) + the differential lives in `packages/fuzz/src/projection-differential.test.ts`.

**Interfaces:**
- Consumes: `cache` (chunk `CacheEntry` with `segments`), `dirty` set, `blockCache`, `IMPLICIT`,
  `blockKey`, `mergeInline`, `AssembledBlock`, `RawBlock`, `InlineNode`, `ChunkId`.
- Produces: unchanged `assembled: AssembledBlock[]` for pass 4; `blockRecomputes()` counts only blocks
  whose `AssembledBlock` was rebuilt (≤ dirty on the fast path).

- [ ] **Step 1: Shape signature, derived from `segmentChunkItems`.** Co-locate with `segmentChunkItems`:

```ts
// The block-sequence boundary signature of one chunk. DERIVED from segmentChunkItems, which splits the
// sequence on EXACTLY `item.kind === "marker"` (islands/inline-objects are kind:"inline" — inline
// content, never boundaries). If a future SegItem kind ever produces a sequence entry, its identity MUST
// be added here, or inserting one mid-block would keep the shape identical, take the fast path, and
// produce a wrong sequence.
interface ChunkShape { readonly leadingEmpty: boolean; readonly pieceKeys: readonly string[] }
const chunkShape = (s: ChunkSegments): ChunkShape =>
  ({ leadingEmpty: s.leading.length === 0, pieceKeys: s.pieces.map((p) => blockKey(p.block.id)) });
const shapeEqual = (a: ChunkShape, b: ChunkShape): boolean =>
  a.leadingEmpty === b.leadingEmpty && a.pieceKeys.length === b.pieceKeys.length &&
  a.pieceKeys.every((k, i) => k === b.pieceKeys[i]);
```
Add `readonly shape: ChunkShape` to `CacheEntry`; set it wherever a `CacheEntry` is built (dirty chunks
in pass 2 — `segmentChunkItems(items)` is already computed there, so `shape: chunkShape(segments)`).

- [ ] **Step 2: Closure state + `blockCache` type change.** In `projector()`:

```ts
let assembledCache: AssembledBlock[] = [];
let blockIndexByKey = new Map<string, number>();
let blocksOfChunk = new Map<ChunkId, string[]>();
interface Provenance { readonly chunkId: ChunkId; readonly kind: "leading" | "piece"; readonly pieceIdx: number }
let provenanceOfBlock = new Map<string, Provenance[]>();
let prevChunkIds = new Set<ChunkId>();
```
Change `blockCache` from `Map<string, BlockCacheEntry>` to `Map<string, AssembledBlock>` (store the whole
block, not just inline). Remove `BlockCacheEntry` if now unused.

- [ ] **Step 3: `structureDirty` detection in pass 2.** In the pass-2 loop, for a dirty chunk compare its
  new shape to the OLD cached entry's shape (read `cache.get(c.id)` BEFORE `cache = nextCache`):

```ts
let structureDirty = false;
// inside the dirty branch, after building `segments`:
const oldShape = cache.get(c.id)?.shape;
if (!oldShape || !shapeEqual(oldShape, chunkShape(segments))) structureDirty = true;
```
After pass 2, detect removed chunk ids (leaf split/merge — O(chunks) set-diff, flagged for Piece D):

```ts
const currentChunkIds = new Set(chunks.map((c) => c.id));
if (!structureDirty) for (const id of prevChunkIds) if (!currentChunkIds.has(id)) { structureDirty = true; break; }
prevChunkIds = currentChunkIds;
if (blockIndexByKey.size === 0) structureDirty = true; // cold start: no caches yet ⇒ fallback builds them
```

- [ ] **Step 4: Refactor pass 3 into a fallback that ALSO builds the caches** (behavior unchanged yet —
  always take fallback). Extend the existing walk so each `BlockAgg` records provenance, then after the
  walk populate `assembledCache`/`blockIndexByKey`/`provenanceOfBlock`/`blocksOfChunk`. Give `BlockAgg` a
  `prov: Provenance[]`. In the walk: when a chunk's `leading` continues the open block, push
  `{chunkId: c.id, kind:"leading", pieceIdx:-1}` to that agg's `prov`; when a piece starts a block, its
  agg's `prov` begins with `{chunkId: c.id, kind:"piece", pieceIdx: pi}`. Then:

```ts
const runFallback = (): AssembledBlock[] => {
  // ... existing blocksOrder walk, now recording agg.prov ...
  const nextBlockCache = new Map<string, AssembledBlock>();
  const nextProvenance = new Map<string, Provenance[]>();
  const nextBlocksOfChunk = new Map<ChunkId, string[]>();
  const nextIndex = new Map<string, number>();
  let blockRecomputeCount = 0;
  const assembled = blocksOrder.map((agg, i) => {
    nextIndex.set(agg.key, i);
    nextProvenance.set(agg.key, agg.prov);
    for (const p of agg.prov) { const arr = nextBlocksOfChunk.get(p.chunkId) ?? []; arr.push(agg.key); nextBlocksOfChunk.set(p.chunkId, arr); }
    if (!agg.dirty) { const cached = blockCache.get(agg.key); if (cached) { nextBlockCache.set(agg.key, cached); return cached; } }
    blockRecomputeCount++;
    const flat: InlineNode[] = ([] as InlineNode[]).concat(...agg.parts);
    const ab = Object.freeze({ id: agg.block.id, blockType: agg.block.blockType, parent: agg.block.parent, inline: mergeInline(flat) }) as AssembledBlock;
    nextBlockCache.set(agg.key, ab);
    return ab;
  });
  blockCache = nextBlockCache; provenanceOfBlock = nextProvenance; blocksOfChunk = nextBlocksOfChunk;
  blockIndexByKey = nextIndex; assembledCache = assembled; lastBlockRecomputes = blockRecomputeCount;
  return assembled;
};
```
Keep the existing empty-`blocksOrder` forced-IMPLICIT path inside the fallback. Wire `const assembled =
runFallback();` for now (fast path added next). Run the differential + full suite → GREEN (pure refactor;
`assembled` byte-identical; `Object.freeze` is new but nothing mutates these).

- [ ] **Step 5: Add the fast path** behind `!structureDirty`:

```ts
const runFastPath = (): AssembledBlock[] => {
  const assembled = assembledCache.slice(); // one O(blocks) ref-copy — the sole non-sublinear residual
  const dirtyBlockKeys = new Set<string>();
  for (const c of chunks) if (dirty.has(c.id)) for (const k of (blocksOfChunk.get(c.id) ?? [])) dirtyBlockKeys.add(k);
  let blockRecomputeCount = 0;
  for (const key of dirtyBlockKeys) {
    const prov = provenanceOfBlock.get(key)!;
    const flat: InlineNode[] = [];
    for (const p of prov) {
      const seg = cache.get(p.chunkId)!.segments;
      const part = p.kind === "leading" ? seg.leading : seg.pieces[p.pieceIdx]!.inline;
      for (const n of part) flat.push(n);
    }
    // READ CURRENT RawBlock (turnInto trap): the block's own piece marker, freshly rebuilt this pass —
    // never copy blockType/parent from the stale cached block.
    const start = prov.find((p) => p.kind === "piece");
    const rb: RawBlock = start
      ? cache.get(start.chunkId)!.segments.pieces[start.pieceIdx]!.block
      : { id: IMPLICIT, blockType: "paragraph", parent: undefined }; // leading-only IMPLICIT block
    const ab = Object.freeze({ id: rb.id, blockType: rb.blockType, parent: rb.parent, inline: mergeInline(flat) }) as AssembledBlock;
    assembled[blockIndexByKey.get(key)!] = ab;
    blockCache.set(key, ab);
    blockRecomputeCount++;
  }
  assembledCache = assembled; lastBlockRecomputes = blockRecomputeCount;
  return assembled;
};
const assembled = structureDirty ? runFallback() : runFastPath();
```
Run the differential + full suite → GREEN. `blockRecomputes()` must now be ≤ dirty on text keystrokes.

- [ ] **Step 6: Targeted regressions (RED-first where they can fail a WIP fast path).** Add to a
  projection test file, each asserting incremental `projector().project(doc)` deep-equals pure
  `project(doc)` after the op, PLUS the specific structural assertion:
  - **Multi-chunk-block text edit:** a block spanning ≥2 chunks; edit a non-starting chunk; assert the
    block's inline re-merges across the seam correctly (the fast path pulls ALL provenance parts).
  - **`turnInto` (fast-path marker case):** paragraph→heading on a marker; assert (a) it took the fast
    path — expose a test-only `lastStructureDirty()` or assert via `blockRecomputes() === 1` with the
    sequence unchanged — AND (b) the projected block's `blockType === "heading"` (current, not stale).
    This is the regression that fails if the rebuild copies type from the cached block.
  - **Marker insert mid-block** (split), **marker delete** (merge), **leading emptiness flip** — each
    asserts fallback correctness (deep-equal to pure).
  - **Leaf-split chunk-id change:** drive enough inserts to split a leaf (chunk-id set changes); assert
    deep-equal to pure (fallback rebuilds maps).
  - **Doc→empty** and **single IMPLICIT block:** deep-equal to pure.
  - **Clean-block reference stability:** two consecutive text edits in ONE block; assert an untouched
    block's `AssembledBlock` is `===` across the second keystroke (reuse fired) — reach it via the
    projected tree's block node identity or a test-only accessor.

- [ ] **Step 7: Non-vacuity proof (throwaway diagnostic).** Temporarily force `structureDirty = false` on
  a structural edit (e.g. hardcode the fast path for a marker-insert case) and confirm the differential
  goes RED (the stale sequence diverges from pure `project`). Restore. Record the RED output in the
  report — this proves the gate reads through the cache. Do NOT commit the forced version.

- [ ] **Step 8: Re-profile.** Run `pnpm bench:attrib` (100k + 200k). Record pass3 before (540.6/1523.0
  µs) vs after; confirm the drop and that `blockRecomputes` on text keystrokes is ≤ dirty. Note pass4 is
  now the top cost (next task).

- [ ] **Step 9: Verify + commit.** `pnpm -s typecheck && pnpm -s test` green.
```bash
git add packages/projection/src/projector.ts packages/projection/src/projection-incremental.test.ts
git commit -m "feat(projection): pass-3 block-sequence valve — O(dirty blocks) on text keystrokes"
```

## Self-Review notes
- **Spec coverage:** shape derived from segmentChunkItems (Step 1); structureDirty incl. chunk-set diff
  (Step 3); fallback builds caches + freezes (Step 4); fast path reads current RawBlock (Step 5);
  turnInto + multi-chunk + leaf-split + ref-stability regressions (Step 6); non-vacuity proof (Step 7);
  re-profile (Step 8). All present.
- **Type consistency:** `blockCache: Map<string, AssembledBlock>`; `Provenance.pieceIdx` is `-1` for
  leading; `CacheEntry.shape`; `chunkShape`/`shapeEqual` co-located with `segmentChunkItems`.
- **The one O(blocks) residual** (`assembledCache.slice()`) is disclosed, not hidden.

# Zettel — Pass-3 Block-Assembly Incrementalization — Design Spec

*Date: 2026-07-20. Realizes [ADR 011](../../decisions/011-project-phase-sublinearization.md) §2 (the
pre-committed O(blocks) cascade step), pass 3 first. Follows the overlap fix (Task 1–2), whose re-profile
left pass 3 (block-assembly, 38–43%) + pass 4 (forest, 23–27%) as the new dominant floor. This spec is
pass 3; pass 4 is the next sequenced task, and reuses pass 3's reference-stable `AssembledBlock`
identities.*

## The measured target (post-overlap re-profile)

| sub-phase | @100k µs/ks | share | @200k µs/ks | share |
|---|---|---|---|---|
| **pass3_blocks** | **540.6** | **38.0%** | **1523.0** | **43.0%** |
| pass4_forest | 379.4 | 26.7% | 813.0 | 22.9% |
| pass1_chunklist | 190.0 | 13.4% | 560.0 | 15.8% |
| pass2_total (overlap fixed) | 240.1 | 16.9% | 477.6 | 13.5% |

Pass 3 is O(blocks) **allocation** every keystroke: the walk allocates a `BlockAgg` + `parts` array per
block, then `assembled.map` allocates an `AssembledBlock` per block (even clean ones), then pass 4's
`byId` allocates a Map entry per block. ~65% of the project phase is re-allocating wrappers for blocks
that did not change. A cheaper *walk* won't help — the fix must **not touch clean blocks at all**.

**Exit bar (this task):** `pass3_blocks` drops from O(blocks) to O(dirty blocks) on a text keystroke
(the common case), measured by re-running `bench:attrib`; `attrsAt`/`project` correctness unchanged
(differential harness bit-identical + the targeted regressions); the honest math continues (pass 4 next).

## The design — a block-sequence valve (fast path O(dirty), structural fallback O(chunks))

The block **sequence** (which blocks, in what order, fed by which chunks) changes *only* when a dirty
chunk changes its **block-boundary structure** — a marker added/removed/moved, `leading` flipping
empty/non-empty — or when the chunk-id set changes (a store leaf split/merge). For a plain text
keystroke, the sequence is byte-identical to last time and exactly one block's inline changed.

### Caches (projector closure state, rebuilt on the structural fallback)

- `assembledCache: AssembledBlock[]` — last pass's ordered output.
- `blockIndexByKey: Map<string, number>` — block key → its index in `assembledCache`.
- `blocksOfChunk: Map<ChunkId, string[]>` — chunk id → the block keys it feeds (a chunk feeds the block
  its `leading` continues, plus one per `piece` marker it starts). Its **inverse** is captured as:
- `provenanceOfBlock: Map<string, { chunkId: ChunkId; kind: "leading" | "piece"; pieceIdx?: number }[]>`
  — per block key, the ordered list of parts feeding its inline, so a dirty block's inline can be rebuilt
  by re-fetching those parts from the current chunk cache and `mergeInline`-ing, **without the walk**.
- (existing) `blockCache: Map<string, {inline}>` → **changed to store the whole `AssembledBlock`** so a
  clean block is returned **by reference** (the identity pass 4 keys on).

### Structural-change detection (in pass 2, where dirty chunks are already rebuilt)

**The shape signature is DERIVED from `segmentChunkItems`, not paralleled.** `segmentChunkItems` splits
the block sequence on **exactly one thing** — `item.kind === "marker"` (islands and inline-objects are
emitted as `kind:"inline"`, i.e. inline *content*, never boundaries). So define, co-located with
`segmentChunkItems`, a pure function of ITS output:

```ts
const chunkShape = (s: ChunkSegments): ChunkShape =>
  ({ leadingEmpty: s.leading.length === 0, pieceKeys: s.pieces.map((p) => blockKey(p.block.id)) });
```

with a pinned comment: *this must enumerate every determinant of the block-sequence boundaries that
`segmentChunkItems` produces — today that is exactly the piece markers (`kind:"marker"`) plus leading
emptiness; if a future `SegItem` kind ever creates a sequence entry, its identity MUST be added here or
inserting one mid-block would keep the shape identical, take the fast path, and produce a wrong
sequence.* Store `chunkShape(segments)` on each `CacheEntry`. In pass 2, when a chunk is dirty, compare
its new shape to the **old** cached entry's shape (captured before overwrite). Set `structureDirty` if
any dirty chunk's shape changed, OR the chunk-id set changed vs last pass (leaf split/merge — see below).
Text edits (and `turnInto`, which changes a marker's attrs but not its id — see the regression) never
change the shape → `structureDirty` stays false.

**Chunk-id-set change detection is an O(chunks) set-diff against last pass's `cache` keys** — NOT a store
delta today. A leaf split/merge changes chunk ids while leaving the block sequence identical, so a dirty
chunk with a brand-new id (or a vanished old id) would leave `blocksOfChunk`/`provenanceOfBlock`
referencing stale chunk ids on the fast path; the set-diff routes those to the fallback, which rebuilds
the maps. This O(chunks) check is acceptable for now (pass 1 is already O(chunks)); **flagged to be
replaced by the store's `changedSince`/Piece D in the pass-1 cascade step**, not fossilized here.

### Fast path (`!structureDirty`) — O(dirty blocks)

The sequence + all four maps are still valid.
1. `dirtyBlockKeys` = union over dirty chunk ids of `blocksOfChunk.get(id)` — O(dirty chunks).
2. `assembled = assembledCache.slice()` — one O(blocks) **reference-array copy** (raw pointer copy, the
   single non-sublinear residual; ~µs even at 1M, and truly-incremental persistent-vector patching isn't
   worth its complexity — noted honestly, not hidden).
3. For each dirty block key: rebuild the **whole `AssembledBlock` from current chunk data** —
   `{ id, blockType, parent }` re-read from the block's starting **piece's current `RawBlock`** (in the
   freshly-rebuilt segments of its starting chunk), and `inline` from `provenanceOfBlock` (re-fetch each
   part from the current `cache`, concat, `mergeInline`). **Never copy `blockType`/`parent`/attrs from
   the stale cached `AssembledBlock`** — `turnInto` (paragraph→heading) is an in-place attr change that
   leaves `pieceKeys`/`leadingEmpty` unchanged, so it correctly takes the fast path; if the rebuild
   copied type/attrs from the cached block it would render the OLD type and only the differential would
   catch it (see the regression). Write the new block at `blockIndexByKey[key]` in `assembled`; update
   `blockCache`. O(dirty blocks × their chunk-span).
4. Clean blocks are the **same `AssembledBlock` objects** as last pass (reference-identical) — the
   invariant pass 4 will exploit.

### Structural fallback (`structureDirty`) — O(chunks), rare

The current walk, extended to also (re)build `assembledCache`, `blockIndexByKey`, `blocksOfChunk`,
`provenanceOfBlock`. Byte-identical output to today. Triggered only by marker ops / leaf splits.

### First call

Caches empty ⇒ treat as `structureDirty` ⇒ fallback builds everything. (Same as today's cold start.)

## Correctness invariants (pin in comments)

- **Chunk-locality of `AssembledBlock`.** An `AssembledBlock` may contain ONLY data derivable from its
  own provenance chunks — id, blockType, and the **raw `parent` ref** (as read from its marker's
  segments), plus inline. It must NEVER carry a corrected/cross-chunk-derived datum; **parent CORRECTION
  stays entirely in pass 4**. This is what makes "all provenance chunks clean ⇒ block clean ⇒ reuse by
  reference" sound; if any cross-chunk-derived value leaked into the cached block, reference stability
  would be silently wrong (a sibling's change could invalidate this block without dirtying its chunks).
- **A clean block's `AssembledBlock` is reference-stable across a fast-path keystroke.** Its
  `provenance` chunks were all clean (else it'd be in `dirtyBlockKeys`), so — given chunk-locality —
  every field is unchanged.
- **`assembled` is byte-identical to the current full-walk output** every keystroke — the differential
  harness proves this (it compares incremental `projector()` to pure `project()`).
- **The fallback is the sound oracle**: whenever the fast path's preconditions can't be proven
  (structure changed, chunk set changed, cold start), fall back — correctness first, exactly the forest
  valve's discipline.
- **Cached `AssembledBlock`s are `Object.freeze`d** (see gates) so pass 4's imminent reference-sharing
  can never silently mutate a shared block.

## Files
- **Modify** `packages/projection/src/projector.ts`: pass-2 shape-signature capture + `structureDirty`;
  pass-3 valve (the four caches, fast path, fallback). `buildChunkItems`, `segmentChunkItems`,
  `mergeInline`, pass 4, the mark index — unchanged this task.
- **Add** `packages/projection/src/projector.test.ts` (or the existing projection test file): the
  targeted regressions below.

## Gates (RED-first where they can fail against a WIP fast path)
1. **Projection differential** (`projection-differential.test.ts`) — incremental `projector()` ==
   pure `project()`, bit-identical, over its fuzz corpus. The primary gate; must stay green.
2. **Targeted regressions (the M2 lesson — the corpus missed the cycle-break; name the hard cases):**
   - **Text edit inside a block that spans multiple chunks** — fast path must rebuild inline from ALL
     the block's provenance chunks (not just the dirty one), via `mergeInline` across the chunk seam.
   - **`turnInto` on a marker (attr change in place — paragraph→heading) — the FAST-PATH marker case.**
     `pieceKeys`/`leadingEmpty` are unchanged, so assert `structureDirty === false` (fast path taken)
     AND the rebuilt block's `blockType`/attrs/parent are **current** (heading), not the stale cached
     type — proving the rebuild reads current chunk data, not the cached block. (Every OTHER marker case
     below hits the fallback; this is the one that stays on the fast path and would silently render stale
     without step-3's "read current `RawBlock`".)
   - **Marker inserted mid-block** — shape changes ⇒ structural fallback ⇒ the block splits in two.
   - **Marker deleted** — the two blocks merge; fallback.
   - **`leading` flips empty↔non-empty** (edit at a chunk's very start around a marker) — shape change ⇒
     fallback; the currently-open block's dirtiness handled as today.
   - **Store leaf split** (a chunk id changes / one chunk becomes two with identical markers) — chunk-set
     change ⇒ fallback rebuilds the maps; block sequence unchanged.
   - **Doc becomes empty / single IMPLICIT block** — the empty-projection path still forced-dirty.
   - **Clean-block reference stability** — assert a clean block's `AssembledBlock` is `===` across a
     fast-path keystroke, proving reuse actually happens (`blockRecomputes()` ≤ dirty count, not
     O(blocks)).
3. **Non-vacuity proof for the valve (the forest-valve discipline / the broken-HAMT lesson):** a
   throwaway diagnostic that temporarily FORCES the fast path on a structural edit (bypasses
   `structureDirty`) MUST make the differential go RED — proving the gate reads through the cache it
   guards, not around it. Restore after. Every gate must read through the structure it claims to check.
4. **`Object.freeze` the cached `AssembledBlock`s** (at least under dev/test) so a later mutation of a
   shared block throws at the mutation site, not as a distant differential divergence.
5. Full suite + typecheck green.

## Sequence
1. Pass-2 shape signature + `structureDirty` detection (no behavior change yet; fallback always taken).
2. Pass-3 fallback path rebuilding the four caches (still O(chunks) every call — a refactor, differential
   stays green).
3. Add the fast path behind `!structureDirty`. The targeted regressions + differential prove it.
4. Re-run `bench:attrib` → record pass3 before/after. Confirm `blockRecomputes` ≤ dirty on text edits.
5. Commit. Then pass 4 (next task) keys on the reference-stable `AssembledBlock`s.

## Non-goals (this task)
- Pass 4 forest structural sharing (next sequenced task).
- Pass 1 O(chunks) chunk-list via Piece D `changedSince` (final cascade step, only if 1M still misses).
- Removing the single O(blocks) `assembledCache.slice()` ref-copy (persistent-vector — not worth it).
- Per-cell island incremental projection; undo/redo; M3.

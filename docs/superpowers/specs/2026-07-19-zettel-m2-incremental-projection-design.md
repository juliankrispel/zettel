# Zettel M2 — Incremental Projection — Design Spec

*Date: 2026-07-19. Builds on merged M0 + Slices 2–5 + M1 (sum-tree store). Realizes HANDOVER §3.9
("projection is incremental; re-projecting a keystroke touches O(changed) not O(document)") and
consumes M1's chunk/version identity (built for exactly this — see ADR 007, m1-store-verdict.md).*

## Why this is the milestone that matters

Render locality is the **one structural tax** the sequence-first model pays that tree editors get
for free: a tree editor re-renders the changed node; Zettel projects a flat sequence and must *earn*
locality with memoization. **If per-keystroke re-projection cannot be made O(changed chunks) at real
document sizes, the architecture is disproven for large documents.** M2 is therefore treated like M0:
the last architecture kill-risk, exited by a **falsifiable keystroke benchmark**, not a "faster now"
ratio. We want to know the answer before spending M3's device-matrix budget.

M1's `blockAt` "strictly-preceding semantics unverified vs a consumer" note (M1 ledger) **resolves
here** — M2 is the consumer.

## The two cost centers (confirmed in code)

`packages/projection/src/project.ts` walks every live run; for every text position and every marker
it calls `attributesAt(doc, offset)`. `packages/model/src/marks.ts::attributesAt` loops **all**
`doc.markOps` and resolves **two** anchors per op (`resolveAnchor` → `offsetOf`) at every offset. So:

```
cost(project) = O( positions × markOps × cost(resolveAnchor) )   // the mark tax
              + O( positions )                                    // the block/text walk
```

- **Block/text walk** — memoizable per chunk-version (M1 already emits `chunks(): {id, version}`).
- **Mark resolution** — the dominant cost on mark-heavy docs, and **chunk memoization alone does not
  touch it**. If the "incremental" projector ships with an O(marks) mark pass, the benchmark lies.
  Incremental mark resolution is therefore IN scope (rider, non-negotiable).

## Decisions (green-lit 2026-07-19)

### D1. A stateful `projector()` alongside the pure `project(doc)`

`project(doc)` stays — the pure, cache-free oracle (a fresh projection). It is what the differential
harness compares against and what one-shot callers use. **`projector()` returns
`{ project(doc): ProjTree }`** holding a memo cache across successive calls. Per-keystroke consumers
(M3) hold a projector; nothing else changes. The projector is store-agnostic (rider 3 from M1): it
consumes `doc.store.chunks()` and `doc.markOps`, never a concrete backend.

### D2. Per-chunk memoization keyed on `(chunkId, chunkVersion, markFingerprint)`

The projector caches each chunk's **projected segment** — an **ordered item list**
`(BlockMarker | InlineRun)[]` produced from that chunk's runs, NOT two parallel `{inline, markers}`
arrays. Parallel arrays lose interleaving order: a mid-chunk marker splits that chunk's inline
between two blocks, and assembly must know which inline pieces precede the marker and which follow.
The cache entry preserves document order so assembly can reconstruct block boundaries. On each
`project(doc)`:

1. Build the new `chunkId → version` map; **diff against the previously-projected map** → the
   **dirty set** = chunks that are new or whose version bumped, PLUS chunks whose `markFingerprint`
   changed (D3). No caller need pass the edit; the version diff *is* the change detector.
2. Unchanged chunks (same version AND same fingerprint) **reuse their cached segment verbatim** —
   this is the `0 chunks changed ⇒ 0 recompute` identity guarantee, structural not statistical.
3. Re-project only dirty chunks (re-resolve marks within them, re-segment their runs into ordered
   items).
4. Assemble the block forest (parent correction + tree build) over the ordered items — O(blocks +
   chunks), already cheap — splicing memoized segments into untouched blocks. **Seam-merge pass
   (required, not optional):** a fresh `project()` coalesces adjacent same-attrs text into a single
   `TextNode`, but per-chunk segments are built in isolation, so a text run split across a
   `LEAF_TARGET` boundary — or two same-attrs runs in adjacent chunks within one block — yields two
   adjacent `TextNode`s where the oracle yields one. At every chunk boundary *within a block*,
   coalesce adjacent `TextNode`s when `attrsEqual` (CONTENT equality — reference-equality drift was
   flagged once before). Without this, D4 bit-identity fails on day one. O(seams), cheap.
5. **Evict** cache entries whose `chunkId` is absent from the current chunk map (chunk ids vanish
   under leaf rebalancing/merging). One pass; prevents a long-session memory leak. Belongs here, not
   "discovered" in M3 profiling.

**Correctness invariant that makes this sound:** a chunk's projected content depends only on
(a) its own runs (captured by `chunkVersion`) and (b) the mark ops whose resolved interval overlaps
the chunk, expressed relative to the chunk's ids (captured by `markFingerprint`). **Both are stable
under edits to *other* chunks** — inserting text in chunk C does not change which ids live in chunk D
nor their relative order, so D's memoized segment stays valid. This invariant is the thing the
differential harness exists to falsify (D4).

**Why per-chunk fingerprints cannot be skipped — the mark-op-doesn't-bump-version case.** A mark
add/remove only appends to `doc.markOps`; `applyOp` never touches `doc.store` for a mark op, so it
changes the resolved attributes over every chunk its interval overlaps **without bumping any chunk's
version**. The design handles this **because `markFingerprint` is recomputed for EVERY chunk each
pass** (step 1), catching the change on a version-unchanged chunk. Skipping the fingerprint on such a
chunk would be a correctness bug masquerading as an optimization. The fingerprint code carries a
comment saying so, and two named regressions (see Exit criteria) pin it — a mark added across
tombstoned/unedited chunks, and a mark whose biased anchor lands a neighbor across a shifted seam.

*Refinement (verified in Task 7, independently confirmed in review):* the **inverse** hazard — a
delete moving an *existing* mark's effective boundary (tombstone collapse-point) into an earlier,
unedited chunk — is **provably unreachable** in this SumTree. A resolved anchor offset is a monotone
prefix-sum of live positions bounded below by every earlier chunk's live size, and a pure delete can
flip a live position's mark coverage only for a *deleted* anchor/position itself; an all-live unedited
chunk therefore never changes its rendering because of a delete elsewhere. The invariant is thus
*stronger* than first feared — but the fingerprint-every-chunk rule stands, for the mark-add/remove
reason above.

### D3. Mark index + per-chunk fingerprint (the chosen mark mechanism)

Reject whole-doc attribute-run recompute (any mark change recomputes the whole doc; doesn't compose
with per-chunk memo) and reject a bare per-offset interval tree (still re-walks every position per
keystroke). **Adopt the synthesis:**

- The projector maintains an **interval index over `markOps`**, each op resolved to its
  `[startId, endId)` **id-interval** and mapped to the **chunk span** it overlaps.
- **Query:** "which mark ops overlap chunk C" — used to resolve attributes within C when
  (re-)projecting it. Within a chunk the resolution is the same LWW fold as `attributesAt`, but over
  only the overlapping ops, not the whole log.
- **Dirtying:** on a mark add/remove/change, resolve its interval → overlapped chunk span → **dirty
  exactly those chunks**. A bold toggle on chunk 3 dirties chunk 3, never chunk 900.
- **`markFingerprint(C)`** = the ordered list of `(markOpId, chunk-relative startOffset,
  chunk-relative endOffset, action, valueKey)` for ops overlapping C. Two projector states with the
  same fingerprint for C project C identically. Stable under edits elsewhere (see D2 invariant).

`attributesAt` is **retained** as the O(marks) reference oracle — never deleted, mirroring how
`arrayStore` is the store oracle. The fresh `project(doc)` uses it; the differential harness compares
the incremental projector against that fresh projection.

### D4. The differential harness grows one check (the memoization oracle)

Extend the existing fuzz corpus (`@zettel/fuzz`): after each generated op, assert the **incremental
projector's tree is bit-identical (stableStringify) to a fresh `project(doc)`** on the same doc.
Because a fresh projection is cache-free, any memoization bug (stale segment, missed dirty, wrong
fingerprint) diverges and throws. This is nearly free and is the correctness gate for D2/D3.

**Non-vacuity self-check (house pattern, mirrors M1 Task 3).** The harness must prove it can *fail*:
a deliberately broken projector — dirtying disabled, or a stale-fingerprint injector that reuses a
segment whose fingerprint changed — MUST fail the differential check. Without this, a wiring bug that
compares fresh-vs-fresh (or projector-vs-itself) passes forever and asserts nothing. Ship the broken
projector as a test fixture, exactly as M1 shipped `brokenOffsetStore`/`brokenMaterializeStore`.

**Store-leg honesty.** It runs against BOTH backends, but they are NOT equal oracles. `arrayStore`
exposes the whole doc as ONE chunk (`{id:"root", …}`), so its projector leg is **near-vacuous** —
every edit dirties the only chunk, incremental ≡ fresh trivially, and neither seam-merge, cross-chunk
mark boundaries, nor the dirty-set≤k criterion get exercised. **`sumTree` is the real multi-chunk
oracle** — all of M2's multi-chunk correctness (seams, boundary-hop, bounded dirty set) has teeth
only there. The spec states this so the arrayStore leg is understood as a sanity pass, not coverage.
(If the sumTree leg ever needs a second independent multi-chunk view, giving `arrayStore` a
test-only chunked mode is the escape — out of scope unless D4 proves too thin.)

## Pre-tasks (land FIRST — before incremental projection trusts these paths)

These are folded into M2 because M2's memoization is exactly what breaks if they are wrong.

- **P1 — shared block-segmentation pass (DRY).** `project.ts`, `repairs.ts::corrections`, and
  `corrections.ts` each re-walk runs to rebuild `RawBlock`s (marker id, effective blockType,
  effective parent). Unify into ONE exported segmentation pass consumed by all three. Do this before
  memoization consumes `corrections()` output, so there is a single place the block model is derived.
- **P2 — `corrections()` recurses into island slot docs.** Today corrections operate on the top-level
  sequence only; island slot docs are not corrected. Fix as part of P1's shared pass (each slot doc
  is itself projectable/correctable).
- **P3 — island-rebuild version continuity.** `ops.ts` island/path rebuild currently resets the
  outer store's `arrayStore` version to 0 (M1 ledger minor). M2 keys memo on version; a reset to 0
  can collide with a prior real version and serve a **stale cached segment**. Fix: version must be
  monotonic across island/path rebuilds (thread the prior version, bump it).
- **P4 — verify `blockAt` "strictly-preceding" semantics** against its M2 consumer; adjust `blockAt`
  or the consumer so they agree. Add a direct test.

## Exit criteria (falsifiable — the milestone is not done until all pass)

1. **Keystroke benchmark.** `packages/fuzz/src/bench/projection-bench.ts`: a synthetic typing loop
   (insert / delete / mark-toggle / **`turnInto`**, mixed) at **100k and 1M** positions with
   **realistic mark density** (target: a mark boundary roughly every ~20 characters, i.e. ~5% of
   positions are mark boundaries, with overlapping mark types — bold/italic/link co-occurring — so
   the fingerprint and interval index carry real load). `turnInto` is included because it is a marker
   edit with block-forest consequences and exercises the O(blocks) assembly path under P1's shared
   segmentation. Run at least **one benchmark doc containing islands** — slots re-project wholesale in
   M2, so that cost must show up in **p99 now**, not surprise M4. Dirty-region re-projection per
   keystroke via a held `projector()`.
2. **Stated latency budget, recorded.** Primary bar: **p95 edit→projection < 2 ms at 100k**; **< 8 ms
   at 1M** (both single-digit-ms). The actual **p50/p95/p99** numbers are recorded in
   `docs/m2-projection-verdict.md` regardless of pass/fail — a miss is a real architectural finding,
   not a number to bury.
3. **Bounded dirty set (verifies the M1↔M2 contract structurally).** A **single splice ⇒ dirty set ≤
   k chunks** (k small, ~3), asserted via the recompute counter. This is the load-bearing assumption
   from ADR 007 made explicit: `applySplice` is rebuild-first (re-flattens through `spliceRuns`), so
   if rechunking reassigns ids/boundaries for *untouched* spans, the dirty set balloons and
   memoization degrades toward fresh-projection cost — silently, and the 1M latency bar would expose
   it only late and indirectly. This assertion pins chunk-id stability directly. Record the
   **recompute-count distribution** in the verdict doc alongside latency. (Meaningful only on
   `sumTree`; `arrayStore`'s single chunk always dirties fully — see D4 store-leg honesty.)
4. **Identity test.** 0 chunks changed AND 0 mark changes ⇒ 0 chunk recompute (asserted directly by
   the projector's recompute counter, not inferred from timing).
5. **Named regressions committed now** (don't wait for fuzz to stumble on them): (a) **boundary-hop
   via tombstone collapse** — delete a marked span whose end anchor is in chunk D so the collapse
   point resolves into an unedited chunk B; B's version never bumps yet its rendered attrs change;
   incremental must still match fresh. (b) **bias-neighbor hop** — delete a boundary-adjacent position
   so a mark boundary's biased anchor lands in a different chunk. Both are the D2-invariant's sharpest
   attackers and the exact cases a future "skip fingerprints for unedited chunks" optimization would
   break.
6. **Non-vacuity self-check** (D4): a broken projector (dirtying disabled / stale-fingerprint
   injector) fails the differential check.
7. **Incremental == fresh, bit-identical**, across the fuzz corpus, both store backends — with
   `sumTree` understood as the real multi-chunk oracle (D4).
8. **Full 100k fuzz suite green with incrementality ON.**

## Interfaces (sketch — refined in the plan)

```ts
// @zettel/projection
export interface Projector { project(doc: Doc): ProjTree }
export const projector: () => Projector;            // stateful, holds the memo cache
export const project: (doc: Doc) => ProjTree;        // unchanged pure oracle

// internal
type SegItem = { kind: "marker"; block: RawBlock } | { kind: "inline"; node: InlineNode };
type ChunkSegment = readonly SegItem[];   // ORDERED — preserves marker/inline interleaving (see D2)
// cache: Map<ChunkId, { version: number; fingerprint: string; segment: ChunkSegment }>
//   - evicted each pass for chunkIds absent from the current chunk map (D2 step 5)
// markIndex: resolves markOps → id-intervals → overlapping ChunkIds; answers overlap(C) + dirtyBy(markOp)
//   - fingerprint(C) MUST be recomputed for every chunk each pass — never skipped (D2 correctness note)
```

## Non-goals for M2

- Undo/redo (the next slice — folds in the `invert`/`sliceOnePosition` tombstone-awareness debt).
- M3 UI, DOM projection, selection/caret mapping, EditContext.
- Structural sharing in the store (M1-deferred rider 2 — independent of projection incrementality).
- Cross-document/island incremental projection beyond P2's correctness fix (island slot docs
  re-project wholesale in M2; per-slot memoization is a later optimization if benchmarks demand it).

## Open questions (first cuts decided; revisit only if benchmarks force it)

- **Fingerprint representation — DECIDED: compact string.** Cheap to compute per chunk per keystroke
  (computed for every chunk to detect mark-only dirties). The string **incorporates the clipped
  chunk-relative interval** of each overlapping mark op (already specified in D3). Revisit only if it
  dominates the profile.
- **Interval index structure — DECIDED: sorted resolved-boundary array + binary search**, rebuilt
  when `markOps` changes (mark changes are rare relative to typing, so a full O(markOps log markOps)
  rebuild on mark change is cheap; it does NOT recompute chunk segments — only targeted chunks dirty).
  An interval tree is the escape if this becomes the bottleneck; log an ADR then.
- **Dirty-detection cost — reframed, not open.** The per-keystroke chunk `id→version` diff (plus the
  per-chunk fingerprint recompute) is O(chunks) ≈ O(positions/64). Per the D2 correctness note, the
  **fingerprint recompute is irreducible — it is correctness, not optimization** (boundary-hop via
  tombstone collapse dirties a chunk whose version never moved). So if O(chunks) itself dominates at
  1M, the **only legal escape is a store-side changed-chunk signal** (the store already knows which
  leaves its rebuild touched) — a candidate ADR, and another reason M1's chunk identity exists. We do
  NOT get to skip the fingerprint pass to save time.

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

The projector caches each chunk's **projected inline segment** — the styled `InlineNode[]` produced
from that chunk's runs. On each `project(doc)`:

1. Build the new `chunkId → version` map; **diff against the previously-projected map** → the
   **dirty set** = chunks that are new or whose version bumped, PLUS chunks whose `markFingerprint`
   changed (D3). No caller need pass the edit; the version diff *is* the change detector.
2. Unchanged chunks (same version AND same fingerprint) **reuse their cached segment verbatim** —
   this is the `0 chunks changed ⇒ 0 recompute` identity guarantee, structural not statistical.
3. Re-project only dirty chunks (re-resolve marks within them, re-segment their runs).
4. Assemble the block forest (parent correction + tree build) over **block markers only** — O(blocks),
   already cheap — splicing memoized inline into untouched blocks.

**Correctness invariant that makes this sound:** a chunk's projected inline content depends only on
(a) its own runs (captured by `chunkVersion`) and (b) the mark ops whose resolved interval overlaps
the chunk, expressed relative to the chunk's ids (captured by `markFingerprint`). **Both are stable
under edits to *other* chunks** — inserting text in chunk C does not change which ids live in chunk D
nor their relative order, so D's memoized segment stays valid. This invariant is the thing the
differential harness exists to falsify (D4).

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
fingerprint) diverges and throws. This is nearly free and is the correctness gate for D2/D3. It runs
against BOTH store backends (arrayStore + sumTree) so chunk-shape differences are covered.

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
   (insert / delete / mark-toggle, mixed) at **100k and 1M** positions with **realistic mark density**
   (target: a mark boundary roughly every ~20 characters, i.e. ~5% of positions are mark boundaries,
   with overlapping mark types — bold/italic/link co-occurring — so the fingerprint and interval
   index carry real load). Dirty-region re-projection per keystroke via a held `projector()`.
2. **Stated latency budget, recorded.** Primary bar: **p95 edit→projection < 2 ms at 100k**; **< 8 ms
   at 1M** (both single-digit-ms). The actual p50/p95/p99 numbers are recorded in
   `docs/m2-projection-verdict.md` regardless of pass/fail — a miss is a real architectural finding,
   not a number to bury.
3. **Identity test.** 0 chunks changed AND 0 mark changes ⇒ 0 chunk recompute (asserted directly by
   instrumenting the projector's recompute counter, not inferred from timing).
4. **Incremental == fresh, bit-identical**, across the fuzz corpus, both store backends (D4).
5. **Full 100k fuzz suite green with incrementality ON.**

## Interfaces (sketch — refined in the plan)

```ts
// @zettel/projection
export interface Projector { project(doc: Doc): ProjTree }
export const projector: () => Projector;            // stateful, holds the memo cache
export const project: (doc: Doc) => ProjTree;        // unchanged pure oracle

// internal
type ChunkSegment = { readonly inline: InlineNode[]; readonly markers: RawBlock[] };
// cache: Map<ChunkId, { version: number; fingerprint: string; segment: ChunkSegment }>
// markIndex: resolves markOps → id-intervals → overlapping ChunkIds; answers overlap(C) + dirtyBy(markOp)
```

## Non-goals for M2

- Undo/redo (the next slice — folds in the `invert`/`sliceOnePosition` tombstone-awareness debt).
- M3 UI, DOM projection, selection/caret mapping, EditContext.
- Structural sharing in the store (M1-deferred rider 2 — independent of projection incrementality).
- Cross-document/island incremental projection beyond P2's correctness fix (island slot docs
  re-project wholesale in M2; per-slot memoization is a later optimization if benchmarks demand it).

## Open questions (resolve in the plan / ADR)

- **Fingerprint representation** — string hash vs structural tuple; must be cheap to compute per
  chunk per keystroke (it is computed for every chunk to detect mark-only dirties). Start with a
  compact string, revisit if it dominates.
- **Interval index structure** — sorted boundary array + binary search vs an interval tree. Start
  simple (sorted resolved boundaries, rebuilt when markOps changes; markOps changes are rarer than
  text edits); log an ADR if it becomes the bottleneck.
- **Dirty detection cost** — the per-keystroke chunk `id→version` diff is O(chunks) ≈ O(positions/64).
  Confirm this is negligible vs the recompute it saves; if O(chunks) itself dominates at 1M, the store
  must expose a cheaper changed-chunk signal (a candidate ADR, and a reason M1's chunk identity exists).

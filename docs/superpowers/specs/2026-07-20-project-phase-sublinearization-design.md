# Zettel — Project-Phase Sublinearization — Design Spec

*Date: 2026-07-20. Realizes [ADR 011](../../decisions/011-project-phase-sublinearization.md). Profile-first:
the cause is measured (attribution below) before any fix. This spec designs **task one — the `overlap()`
interval-stab fix**; the O(blocks) and O(chunks) steps are pre-committed follow-ups (ADR 011), designed
when their re-profile earns them, and are out of scope for this spec's implementation.*

## The measured target

Sub-phase attribution of `project()` @1M (300 keystrokes, same fixture/op-stream as `projection-bench`;
99.99% of the project mean accounted):

| sub-phase | µs/keystroke | share |
|---|---|---|
| **`overlap()`** | **39,452** | **60.2%** |
| block-assembly (pass 3) | 10,730 | 16.4% |
| forest-build (pass 4) | 7,305 | 11.1% |
| chunk-list (pass 1) | 4,359 | 6.6% |
| splice-dirty | 1,212 | 1.8% |
| per-char fold | 22 | 0.0% |

`overlap()` grew **14.9×** for a 10× scale increase (super-linear: O(marks × `offsetOf`)). The per-char
fold is 0.0% — the `offsetOf` cost is concentrated entirely in `overlap()`'s candidate walk, not the fold.

**Exit bar (this task):** `overlap()`'s mean µs/keystroke drops from ~O(marks) to O(log marks + k),
measured by re-running the attribution; `attrsAt == attributesAt` and the projection differential stay
green; the end-to-end p95 improves toward (not necessarily to) the bar. The **honest math is written
down**: overlap alone will not reach 8 ms @1M — the O(blocks)/O(chunks) steps (ADR 011) are the
automatic, re-profile-gated remainder.

## The design — a splice-stable, rank-keyed augmented interval tree

### The enabling property (why no per-splice update)

Document order among **existing** anchors is stable under splice — an insert only adds ids, never
reorders two that already exist (ADR 006/007). The current two-sorted-arrays index relies on exactly
this. So an interval index **keyed by document-order position** needs **no update on a splice** and is
rebuilt **only when marks are added** (`doc.markOps` is append-only). The tree inherits this for free.

### Structure

Keep the existing `byStart` / `byEnd` sorted `MarkEntry[]` (maintained incrementally by `insertSorted` —
unchanged; cheap O(log marks) `offsetOf` per mark-add). Add, rebuilt lazily on mark-add:

- **`endRankOf`** — each mark's **end-rank** = its index in `byEnd` (an integer; `byEnd` is sorted by
  end document-position). A splice-stable integer: document order is stable, so `byEnd` order — hence
  every rank — is stable until a mark is added. Recomputed O(marks) on rebuild by walking `byEnd`.
- **`maxEndRank`** — a **flat, heap-indexed segment tree** (`Int32Array`) over `byStart` order. Leaf `i`
  = end-rank of `byStart[i]`; internal node = max of its children. Built O(marks), no per-node object
  allocation, no `offsetOf`. Rebuilt on mark-add (via a `dirty` flag `addOps` sets), reused verbatim on
  splice keystrokes (document order stable → tree still valid).

### Query — `overlap(lo, hi)` → the marks whose resolved `[s,e)` intersects `[lo,hi)`

Window `[lo,hi)` is in **live-offset space**. The query resolves **only two boundaries**:

1. **`hiRank`** — first index in `byStart` whose start resolves `>= hi` (a binary search, O(log marks)
   `resolveAnchor`/`offsetOf` comparisons). Prefix `[0, hiRank)` = marks whose start could be `< hi`.
   **Round toward inclusion** (see Space discipline): never exclude a start that truly resolves `< hi`.
2. **`loEndRank`** — first index in `byEnd` whose end resolves `>= lo` (binary search, O(log marks)).
   The integer threshold below which an end is definitely `<= lo` (cannot satisfy `e > lo`). Marks with
   end-rank `>= loEndRank` are the ones whose end **could** exceed `lo`. **Round toward inclusion.**

3. **Segment-tree descent** over `maxEndRank` on the range `[0, hiRank)`, reporting every leaf whose
   value (end-rank) `>= loEndRank` — **pure integer comparison, zero resolves**, pruning any subtree
   whose `maxEndRank < loEndRank`. O(log marks + k') where k' = reported count.
4. For each of the (small) reported marks, resolve its exact `[s,e)` via `resolveAnchor` (O(k')
   resolves) and return `{op, s, e}` **sorted by `seq`** (doc.markOps order — `foldAttrsAt`'s LWW
   tie-break contract, exactly as today). `foldAttrsAt` then discards any that don't cover a given
   offset — so a boundary superset is harmless.

**Total resolves per query: O(log marks + k)** — the two boundary searches + the k results. Zero
per-candidate, zero per-node. The 39 ms candidate-walk resolves are gone.

### Space discipline (the correctness spine — pin verbatim in code comments)

- **Ranks compare full-space.** End-ranks are a strict total order in document space (`byEnd` index).
  The segment tree is an integer world; its comparisons never touch live offsets.
- **Boundaries resolve live-space.** `hi`, `lo`, and the k results resolve via `resolveAnchor` to live
  offsets — the only place resolution happens.
- **Ties resolve toward INCLUSION.** Distinct **tombstoned** end-anchors collapse to one live offset
  (ADR 006: a dead id resolves to its collapse point — the live count before its dead run), so several
  distinct ranks can share a boundary's live offset (**rank order ≠ resolved order at ties**). Both
  boundary searches must round so no truly-overlapping mark is excluded: `hiRank` includes any start
  that could resolve `< hi`; `loEndRank` includes any end that could resolve `> lo`. A **superset** is
  safe — `foldAttrsAt` re-tests `offset < s || offset >= e` exactly and drops non-overlaps. An
  **omission** is the bug. When in doubt, widen.

### Cost per keystroke class (no regression anywhere)

- **Splice keystroke (the 60%, most keystrokes):** tree reused as-is; `overlap` = O(log marks + k)
  resolves. **The win.**
- **Mark-add keystroke (`toggleMark`/`turnInto`):** O(marks) `offsetOf`-free rebuild + `insertSorted`
  (already O(marks) today) + O(log marks + k) query. Today these already pay O(marks) `offsetOf` in
  `overlap` — so **no regression**, and often a net win.
- **Allocation/GC (M2 lesson — report next to latency):** the rebuild allocates one `Int32Array` +
  the `endRankOf` array per mark-add. Measured in the re-attribution. Route-B escalation
  (incrementally-maintained balanced BST, O(log) insert) is built **only if** this GC misses.

## Files

- **Modify** `packages/projection/src/mark-index.ts`: add the rank/segment-tree fields to
  `createPositionIndexedMarkIndex`'s closure; rebuild them in `addOps` (set `dirty`, rebuild lazily on
  the next `overlap`); replace `overlap`'s candidate walk with the boundary-resolve + segment-tree
  descent. `insertSorted`, `orderKey`, `foldAttrsAt`, `attrsAt`, the `MarkEntry`/`ResolvedMark` shapes,
  and the public interface are **unchanged**. `buildMarkIndex` (the non-incremental oracle) is untouched.
- **Add** `packages/projection/src/mark-index.test.ts`: the RED-first tombstone-collapse-at-boundary
  regression (below). The existing `runPositionIndexedSequence` property suites (arrayStore + sumTree,
  300 runs each, already drive tombstone sequences through `overlap` via `attrsAt`) gate the rest for
  free — they must stay green.
- **Modify** `packages/fuzz/src/bench/projection-bench.ts` (or a small diagnostic bench): re-run the
  sub-phase attribution to produce the after-number for the verdict. The instrumentation itself is
  diagnostic-only and not committed (as in the profile pass).

## Gates (RED-first)

1. **Tombstone-collapse-at-boundary regression (NEW, RED-first).** A hand-built deterministic doc where
   two or more **distinct tombstoned end-anchors collapse to the same live offset exactly at a query
   window boundary**. Assert `overlap(lo,hi)` returns the full superset of truly-overlapping marks (none
   omitted) and `attrsAt(o) == attributesAt(d,o)` across the window. Written to FAIL until the
   inclusion-rounding is correct (a naive strict-rank boundary omits one of the tied marks).
2. **`attrsAt == attributesAt` property suites** (`runPositionIndexedSequence`, arrayStore + sumTree) —
   unchanged, must stay green. These already interleave splices that tombstone mark endpoints.
3. **Duplicate-id LWW fold-order property** — unchanged, must stay green (the `seq`-sorted return
   preserves it).
4. **Projection differential harness** (`projection-differential.test.ts`) — incremental `projector()`
   stays bit-identical to the pure `project()` oracle. Green throughout.
5. **Full suite + typecheck** green.

## Sequence

1. Add `endRankOf` + `maxEndRank` segment tree; rebuild in `addOps` behind `dirty`.
2. Rewrite `overlap` to boundary-resolve + segment-tree descent, **with strict (non-rounded)
   boundaries first** — the intermediate, deliberately-incomplete increment.
3. Write the tombstone-collapse-at-boundary regression. It goes **RED against that strict increment**
   (the tied dead-end mark is omitted), which is the honest RED-first: the real WIP code fails it, not a
   throwaway stub. The property suites may also flag it.
4. Add inclusion-rounding to both boundary searches → the regression and the property suites go green.
5. Re-run the sub-phase attribution → record the after-number.
6. **Decision gate (no new design):** if the re-profile still misses the bar (expected at 1M), the
   O(blocks) step (ADR 011 §2) is the automatic next task, same milestone.

## Non-goals (this task)

- The O(blocks) passes 3+4 and the O(chunks) passes 1+splice (ADR 011 follow-ups — designed when their
  re-profile earns them; step 3 reuses Piece D, not a fresh design).
- Balanced-BST insert (route-B escalation — only if rebuild GC misses).
- Undo/redo; M3 UI; per-cell island incremental projection; tombstone GC.

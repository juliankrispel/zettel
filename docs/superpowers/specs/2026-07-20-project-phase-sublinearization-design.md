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
   resolves), **apply the exact overlap filter `s < hi && e > lo`** (the resolves are already in hand),
   and return the survivors as `{op, s, e}` **sorted by `seq`** (doc.markOps order — `foldAttrsAt`'s LWW
   tie-break contract, exactly as today). **`overlap()`'s public contract stays EXACT** — it returns
   precisely the truly-overlapping marks, never a superset. Rounding (step 1–2) prevents an omission from
   entering step 4; this filter prevents a false positive from leaving it. Keeping the contract exact
   means no audit obligation lands on any current or future consumer.

**Total resolves per query: O(log marks + k)** — the two boundary searches + the k candidates (of which
the filter keeps only the true overlaps). Zero per-candidate, zero per-node. The 39 ms candidate-walk
resolves are gone.

### Space discipline (the correctness spine — pin verbatim in code comments)

- **Ranks compare full-space.** End-ranks are a strict total order in document space (`byEnd` index).
  The segment tree is an integer world; its comparisons never touch live offsets.
- **Boundaries resolve live-space.** `hi`, `lo`, and the k results resolve via `resolveAnchor` to live
  offsets — the only place resolution happens.
- **Ties resolve toward INCLUSION.** Distinct **tombstoned** end-anchors collapse to one live offset
  (ADR 006: a dead id resolves to its collapse point — the live count before its dead run), so several
  distinct ranks can share a boundary's live offset (**rank order ≠ resolved order at ties**). Both
  boundary searches must round so no truly-overlapping mark is excluded: `hiRank` includes any start
  that could resolve `< hi`; `loEndRank` includes any end that could resolve `> lo`. An **omission** is
  the bug; the step-4 exact filter removes any false positive the rounding admits. When in doubt, widen.
- **Within a resolved-tie group, `byStart`/`byEnd` internal order is ARBITRARY.** `insertSorted`
  resolves via `orderKey` at *insert time*, so two marks that resolve to the same offset sit in
  whatever relative order insertion history produced — not a document-structural order. Correctness
  **never depends on it**: rounding spans the *entire* tie group (all ranks sharing the boundary offset
  are on the inclusive side), so which member the binary search happens to land on is immaterial. The
  RED regression must construct a tie group **inserted in reverse document order** to prove exactly this.

### Cost per keystroke class (no regression anywhere)

- **Splice keystroke (the 60%, most keystrokes):** tree reused as-is; `overlap` = O(log marks + k)
  resolves. **The win.**
- **Mark-add keystroke (`toggleMark`/`turnInto`):** O(marks) `offsetOf`-free rebuild + `insertSorted`
  (already O(marks) today) + O(log marks + k) query. Today these already pay O(marks) `offsetOf` in
  `overlap` — so **no regression**, and often a net win.
- **Allocation/GC (M2 lesson — report next to latency):** the rebuild allocates one `Int32Array` +
  the `endRankOf` array per mark-add. Measured in the re-attribution. Route-B escalation
  (incrementally-maintained balanced BST, O(log) insert) is built **only if** this GC misses.

### Projector-local, mutable, NOT retained per version (documented-vacuous rider)

*This paragraph is to be reproduced verbatim as a header comment on the mark-index structure — a
vacuous rider documented on purpose is how the next person avoids un-vacuating it silently.*

> The mark index (`byStart`/`byEnd`, `endRankOf`, the `maxEndRank` segment tree) is **projector closure
> state**: mutable, rebuilt via `addOps`, and **never part of a retained `Doc` version**. The
> immutability property's id-space reads therefore do **not** — and need not — read through it: no
> retained old version shares any of this structure, so nothing here can corrupt an old version's
> `attrsAt`/`overlap`. That rider is **vacuously satisfied, and stated as vacuous on purpose**. The
> trap: whoever later makes this structure persistent/shared across `Doc` versions (e.g. to make history
> carry its own resolved mark index) **re-activates the rider** and MUST extend the immutability gate to
> read `attrsAt`/`overlap` through the retained structure — exactly as ADR 010's id-space extension did
> for the store's HAMT.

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
- **Add — permanent sub-phase attribution, committed, behind an env flag.** Three milestones now have
  hand-instrumented `project()`, measured, and reverted (M2, secondary-index, this one). A measurement
  needed three times is infrastructure, not scratch. So this milestone **commits** the sub-phase timers:
  - `packages/projection/src/projector.ts`: the per-pass timers (pass 1 / splice-dirty / mark-dirty /
    addOps / pass 2 split into `overlap` vs fold / pass 3 / pass 4) guarded by a single module-level flag
    read once from `process.env` (e.g. `ZETTEL_PROJ_PHASES`). **Zero-cost when off** — a boolean check
    per pass, no `performance.now()` calls unless enabled; must not perturb the normal-path numbers (a
    quick before/after project-mean check confirms it). An exported accessor returns the accumulator.
  - `packages/fuzz/src/bench/project-phase-attribution.ts`: the committed attribution bench (replays the
    `projection-bench` fixture/op-stream with the flag on, prints the per-phase µs/keystroke + shares).
    Added as a root `bench:attrib` script. This is what produces the milestone's before/after numbers.
  The zero-cost-when-off requirement is itself a gate (below).

## Gates (RED-first)

1. **Tombstone-collapse-at-boundary regression (NEW, RED-first).** A hand-built deterministic doc where
   two or more **distinct tombstoned end-anchors collapse to the same live offset exactly at a query
   window boundary**, with the tie group **inserted in reverse document order** (proving the arbitrary
   internal `byStart`/`byEnd` order within a tie group is immaterial — rounding spans the whole group).
   Assert `overlap(lo,hi)` returns **exactly** the truly-overlapping marks (none omitted — the rounding;
   none spurious — the step-4 filter) and `attrsAt(o) == attributesAt(d,o)` across the window. Written to
   FAIL against the strict-boundary increment (a naive strict-rank boundary omits one of the tied marks).
2. **`attrsAt == attributesAt` property suites** (`runPositionIndexedSequence`, arrayStore + sumTree) —
   unchanged, must stay green. These already interleave splices that tombstone mark endpoints.
3. **Duplicate-id LWW fold-order property** — unchanged, must stay green (the `seq`-sorted return
   preserves it).
4. **Projection differential harness** (`projection-differential.test.ts`) — incremental `projector()`
   stays bit-identical to the pure `project()` oracle. Green throughout.
5. **Attribution instrumentation is zero-cost when off.** With `ZETTEL_PROJ_PHASES` unset, the project
   mean must match the pre-instrumentation baseline within noise (a before/after `projection-bench`
   project-mean check) — the committed timers must not perturb the normal path.
6. **Full suite + typecheck** green.

## Sequence

0. Commit the permanent env-flagged sub-phase instrumentation + the `bench:attrib` bench, and capture
   the **before** attribution number (reproducing the 60.2% overlap share). This lands first so the same
   committed tool measures before and after.
1. Add `endRankOf` + `maxEndRank` segment tree; rebuild in `addOps` behind `dirty`.
2. Rewrite `overlap` to boundary-resolve + segment-tree descent, **with strict (non-rounded)
   boundaries first** — the intermediate, deliberately-incomplete increment. Apply the step-4 exact
   filter (`s < hi && e > lo`) from the start so the contract stays exact.
3. Write the tombstone-collapse-at-boundary regression (reverse-order tie group). It goes **RED against
   that strict increment** (the tied dead-end mark is omitted), which is the honest RED-first: the real
   WIP code fails it, not a throwaway stub. The property suites may also flag it.
4. Add inclusion-rounding to both boundary searches → the regression and the property suites go green.
5. Re-run the sub-phase attribution → record the after-number.
6. **Decision gate (no new design):** if the re-profile still misses the bar (expected at 1M), the
   O(blocks) step (ADR 011 §2) is the automatic next task, same milestone.

## Non-goals (this task)

- The O(blocks) passes 3+4 and the O(chunks) passes 1+splice (ADR 011 follow-ups — designed when their
  re-profile earns them; step 3 reuses Piece D, not a fresh design).
- Balanced-BST insert (route-B escalation — only if rebuild GC misses).
- Undo/redo; M3 UI; per-cell island incremental projection; tombstone GC.

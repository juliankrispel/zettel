# 011 — Project-phase sublinearization (the interval-stab query, then the O(n) tail)

- **Status:** Proposed — the scoped next milestone. Profile-first: the cause is measured and named
  before any fix. Overlap fix is task one; the O(blocks) and O(chunks) passes are pre-committed as
  automatically-sequenced follow-ups, each re-profile-gated.
- **Date:** 2026-07-20
- **Relates to:** [ADR 010](010-secondary-index-incrementalization.md) (Piece C profile-before-build;
  Piece D `changedSince` — reused by cascade step 3); the
  [secondary-index verdict](../secondary-index-verdict.md) that named the project phase as the next
  work; the mark index's own header ([mark-index.ts](../../packages/projection/src/mark-index.ts)),
  which flagged the augmented-interval-tree it now earns.

## Context — the profile (measured, not assumed)

The secondary-index milestone fixed the store (`idIndex` → persistent HAMT) and left the **project
phase** as the dominant latency miss (57 ms p50 @1M; bar < 8 ms). Its verdict guessed the cause was
"the `offsetOf` regression amplified by the mark index's heavy `offsetOf` use." A sub-phase
attribution — instrumenting the real `project()` and replaying the same fixture + op stream — refined
that guess into a precise, near-total account (summed sub-phases = 65,583 µs vs measured project mean
65,590 µs @1M — 99.99% attributed):

| sub-phase @1M | µs/keystroke | share | cost class |
|---|---|---|---|
| **`overlap()` interval-stab** | **39,452** | **60.2%** | **O(marks) × `offsetOf` O(log n)** |
| block-assembly (pass 3) | 10,730 | 16.4% | O(blocks) |
| forest-build (pass 4) | 7,305 | 11.1% | O(blocks) |
| chunk-list materialize (pass 1) | 4,359 | 6.6% | O(chunks) |
| splice-dirty diff | 1,212 | 1.8% | O(chunks) |
| per-char fold (`foldAttrsAt`) | 22 | **0.0%** | O(dirty chars) |

Two facts overturn the earlier guess:

1. **The per-character fold is 0.0%.** The `offsetOf` cost is *not* spread across mark resolution. It
   is concentrated entirely in `overlap()`'s **candidate walk** — for a mid-document dirty chunk, the
   two document-order binary bounds still leave ~half of *all* marks as candidates, each resolved via
   `offsetOf` to exact-check the other end, even though only a handful truly overlap the ~64-wide
   window. This is O(marks), not O(overlap) — exactly the "NOT a balanced augmented interval tree"
   tradeoff the mark-index header explicitly left on the table.
2. **It is super-linear.** `overlap()` grew 2,652 µs → 39,452 µs (**14.9×**) for a 10× scale increase
   (marks × `offsetOf`-per-call, both scaling with N).

## Decision (proposed)

**Make `project()` fully sublinear per keystroke, in three re-profile-gated steps.** The bar is not
reachable at 1M by fixing any one pass — even a perfect `overlap` + O(blocks) fix leaves pass 1
(re-walking all 20k chunks/keystroke) at ~4.4 ms and growing. So the milestone is the cascade, with
`overlap` as the biggest first bite:

1. **Overlap → a splice-stable augmented interval tree (this task).** Keyed in id-space
   (document-order anchors), stabbed in full-space; the query resolves **only the two window
   boundaries** (O(log marks) `offsetOf`), then walks a flat max-end-**rank** segment tree in pure
   integer comparisons — **zero per-candidate, zero per-node resolves**. Document order among existing
   anchors is stable under splice (ADR 006/007), so the tree survives splices untouched and is rebuilt
   only on mark-add (O(marks), `offsetOf`-free). Query O(log marks + k).
2. **O(blocks) passes 3+4 (pre-committed; automatic if the post-overlap re-profile misses).** No new
   decision point — if overlap alone doesn't clear the bar (it won't at 1M), incrementalize
   block-assembly + forest-build next, same milestone.
3. **O(chunks) passes 1 + splice-dirty (pre-committed; reuses Piece D).** The store already knows which
   leaves a path-copy edit touched — expose it as `changedSince` (ADR 010 Piece D) and patch the chunk
   list instead of re-materializing all bounds. Not a fresh design; the design is Piece D.

**Sequenced, not skipped:** each step ships only if the prior step's re-profile still misses the bar,
and the profile — not a guess — picks whether to continue.

### Why the static rank-keyed segment tree (not a balanced BST)

The naive fix (an incrementally-maintained augmented balanced BST, O(log) insert *and* query) is more
code and a classic rotation/augmentation bug source under a red gate. It is unnecessary: mark-add
keystrokes already pay O(marks) today (the `insertSorted` array splice *and* the O(marks) `overlap`
query), so a full O(marks) **static rebuild on mark-add** is no regression on that keystroke class —
while the frequent splice keystrokes (the 60%) drop to O(log + k). The flat `Int32Array` segment tree
is the simplest gateable form and is expected to moot the balanced-BST escalation entirely. That
escalation is kept as a named route-B: build only if the rebuild's measured allocation/GC on mark-add
keystrokes (the M2 lesson — report GC next to latency) misses.

## Consequences

- **Correctness spine — space discipline (pinned in the spec):** ranks compare **full-space**
  (document order, strict), boundaries resolve **live-space** (the query window), and boundary ties
  **resolve toward inclusion** — a superset is safe because `foldAttrsAt` re-tests `[s,e)` exactly and
  discards non-overlaps; an omission is the bug. The named RED-first regression is distinct tombstoned
  end-anchors collapsing to one live offset at a query boundary (rank order ≠ resolved order at ties).
- **Gate:** `attrsAt == attributesAt` over the existing fuzz corpus (the position-indexed property
  suites already drive tombstone sequences through `overlap`), plus the tombstone-collapse regression,
  plus the projection differential harness. RED-first.
- **Projector-local, mutable, NOT retained per version.** The mark index (and its interval tree) is
  projector closure state, rebuilt via `addOps`, never part of a retained `Doc` version. So the
  immutability property's id-space reads do not (and need not) read through it — that rider is
  **vacuous here, and documented as vacuous on purpose**: whoever later makes this structure persistent
  across versions re-activates the rider and must extend the immutability gate to read through it.
- **Non-goals:** per-cell island incremental projection; undo/redo; the O(blocks)/O(chunks) steps are
  in-milestone follow-ups, not this task's code.

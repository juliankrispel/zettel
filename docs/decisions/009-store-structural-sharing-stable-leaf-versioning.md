# 009 — Store structural sharing + stable (content/id-anchored) leaf versioning

- **Status:** Shipped (end-to-end keystroke locality milestone, Tasks 2-4) — see ADR 007's restatement
  for the implemented mechanism (path-copy `applySplice`, balanced split/no-merge id policy,
  bounded-dirty PROPERTY). This ADR is kept as the original proposal/rationale; ADR 007 is now the
  source of truth for the shipped design.
- **Original status (superseded):** Proposed — the scoped follow-up milestone for the `RunStore` edit
  path. Surfaced by M2's keystroke profile; deferred out of M2 (whose charter was projection
  incrementality, which is met).
- **Date:** 2026-07-19
- **Relates to:** ADR 007 (SumTree fanout + chunk ids); [docs/m1-store-verdict.md](../m1-store-verdict.md)
  (rider 2 — "immutability as contract, structural sharing" — shipped as immutability-only, sharing
  deferred); [docs/m2-projection-verdict.md](../m2-projection-verdict.md) (the profile that quantified
  the cost); M1 rider 2.

## Context

M1 shipped `sumTree` **rebuild-first**: `applySplice` flattens the whole run list, re-splices, and
rebuilds the tree — O(n) per edit, no structural sharing between versions (disclosed in the M1
verdict; rider 2's "cheap history / structural sharing" was explicitly deferred). M2 made *projection*
incremental (delta-driven dirtying + incremental mark index + block-incremental assembly; p50
projection 32.5 ms → 2.47 ms at 100k, proven bit-identical). That work exposed two O(n)-per-keystroke
costs that M2 cannot remove because they live in the store, not the projector:

1. **`applySplice` is O(n).** The edit itself costs ~26 ms at 100k (M1 verdict) regardless of how
   little changed — it dominates end-to-end keystroke latency even with perfect incremental
   projection.
2. **A leaf split/merge bumps every *downstream* chunk's version.** `buildTree` matches leaves to the
   previous version **positionally** (`prevLeaves[i]` vs new leaf `i`). Most edits keep the leaf count
   fixed → only the edited leaf's index changes content → 1–3 dirty chunks (measured: 94% of random
   keystrokes at 100k). But when an edit pushes a leaf past `LEAF_TARGET` (**split**) or below the
   merge threshold (**merge**), every *downstream* leaf's index shifts by one, so
   `runsEqual(prevLeaves[i], newLeaf[i])` is false for all of them → every downstream leaf gets a new
   version, and M2's delta-dirtying (correctly) rebuilds them all. Confirmed by direct probe: 27
   single-char inserts at a fixed offset each dirty 1 chunk, then the 28th triggers a split and dirties
   14. **Front-of-doc edits are the worst case** (all downstream = every chunk: insert@0 dirties
   2000/2000 at 100k). Net effect at 100k: p50 = 2.8 ms (the split-free majority), but p95 = 34 ms and
   p99 = 851 ms (the ~6% of keystrokes that split/merge, plus front edits).

Both are the same root cause: the store re-derives the whole tree per edit and identifies leaves by
**position**, not by content/identity — so any structural change (split/merge, or a front shift)
invalidates the identity of leaves whose *content* did not change.

## Decision (proposed)

Make the `RunStore` edit path incremental, in two related pieces:

1. **Path-copy `applySplice` (structural sharing).** An edit touches only the O(log n) nodes on the
   path from root to the affected leaf/leaves; unchanged subtrees are shared by reference with the
   previous version. This is rider 2's original intent: O(log n) edits + cheap history (retaining N
   versions costs O(N · log n), not O(N · n)). The M1 differential harness (`arrayStore` oracle) gates
   it bit-for-bit — this is exactly the "every future backend runs against the differential harness"
   contract.

2. **Content/identity-anchored leaf versioning.** A leaf's `ChunkId` and `version` must be stable
   under edits that don't change *its* content — match leaves by the position ids they contain (e.g.
   first `PositionId`, or a content signature), NOT by tree position. Then a front-insert bumps only
   the leaf that actually gained the character; downstream leaves keep their id and version, and M2's
   delta-dirtying stays O(change) for edits anywhere in the document. Path-copy sharing makes this
   natural: shared (untouched) subtrees keep their nodes, hence their identity, by construction.

## Consequences if adopted

- End-to-end keystroke latency becomes O(log n + change) everywhere, not just for middle/end edits —
  completing the render-locality story M2 began.
- Cheap history / snapshots (the rider-2 benchmark that M1 reported as *not* sub-linear becomes
  sub-linear) — unlocks undo/redo and time-travel at scale.
- M2's projector needs **no change** — it already consumes `chunks()`/`version`/`markOps` through the
  interface; it will simply see a bounded dirty set for front edits once the store stops over-reporting.
- The `bounded dirty set` M2 test (single splice ⇒ ≤3 chunks) should be extended to assert the bound
  holds for **front** edits too, once this lands — that assertion is the acceptance test for piece 2.

## Why not in M2

M2's charter was projection incrementality ("re-projecting a keystroke touches O(changed)"), which is
met and proven. This is the store's edit path — a distinct, already-deferred concern (M1 rider 2).
Folding it into M2 would conflate two milestones and expand scope unboundedly. It is the natural next
store milestone, with M2's profile as its motivating evidence and its acceptance criteria (front-edit
bounded dirty set; sub-linear snapshot retention; O(log n) applySplice from the M1 bench).

## Open questions

- Leaf identity key: first-`PositionId` vs content hash vs a monotonic id assigned at split — pick for
  stability across splits/merges (must not collide after a leaf splits). Specify with the impl.
- Interaction with lazy leaf hydration (ADR 007, stubbed) — a hydrated-lazy leaf must carry a stable
  id without materializing.
- Whether `arrayStore` remains single-chunk (it is the O(n) oracle; sharing is a `sumTree`-only
  concern) — yes; the differential harness compares observable behavior, not sharing.

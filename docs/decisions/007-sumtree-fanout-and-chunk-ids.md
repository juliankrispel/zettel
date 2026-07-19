# ADR 007 — SumTree fanout, leaf size, ChunkId stability, ID index

*Status: accepted (M1 Task 4). Builds on the M1 sum-tree design spec and ADR 006 (live/full space).*

## Context

`sumTree(runs): RunStore` (`packages/model/src/sumtree.ts`) is the real store backend:
a persistent (immutable, frozen-node) B+tree of run chunks with a `Summary` fold on
internal nodes and a secondary ID index. It must pass the conformance suite AND be
**bit-identical to the `arrayStore` oracle in the differential harness**. This ADR
records the tuning constants and the identity/index decisions the spec left open.

## Decisions

### Fanout = 32 (internal), leaf target = 64 full positions

- **`FANOUT = 32`** — internal-node child count. Bottom-up build packs leaves into
  groups of ≤32, then groups of groups, until a single root. Depth ≈ ⌈log₃₂(#leaves)⌉,
  so a 1M-position sequence is ~4 levels. Chosen as a middle-of-the-road B+tree fanout;
  Task 5's benchmark can retune from measured splice/read cost.
- **`LEAF_TARGET = 64` full positions** (tombstones included, since they are physical).
  A leaf holds a contiguous slice of the run array whose summed `runLength` is ≤ 64.
  Text runs longer than the target are split at position boundaries when chunking
  (observably transparent — see below); atoms are length 1. Small enough that an
  in-leaf linear scan is cheap, large enough that internal fanout dominates depth.

### Leaf boundaries are unobservable — split freely

Run boundaries inside a leaf are **not** part of the observable contract. The
differential harness compares `materialize`, `positionCount`/`liveLength`, `offsetOf`
(per id, a number), and the projected tree — all boundary-independent. `project`
re-merges adjacent same-attrs text; `offsetOf`/`positionIdAt` work per position id.
So chunking may split a long text run into pieces (same `attrs` reference, carried
`deleted` flag, contiguous counters) with no observable effect. Crucially,
`applySplice` re-flattens the tree and runs it back through `spliceRuns`, whose
`recompress` step re-merges the pieces into the *same canonical run array* the
`arrayStore` oracle produces — so the two backends stay in lockstep every step.

### ChunkId stability + version (rebuild-first policy)

- **`ChunkId`** = `c${n}` from a per-lineage counter carried on the store.
- `applySplice` is **rebuild-first** (see below). When rebuilding, leaves are matched
  to the previous tree's leaves **positionally** (leaf *i* inherits previous leaf *i*'s
  `ChunkId`); its `version` is **kept** if the leaf's runs are content-equal to before,
  and **bumped** if they changed. Leaves beyond the previous count get a fresh id at
  `version 0`.
- This gives *enough* stability for M2's per-chunk-version memoization on edits that
  don't change leaf count/order, at the cost of churn when an early insert shifts all
  leaves. The spec's split-time rule ("left keeps id, right fresh") is the target for a
  future genuinely-incremental `applySplice`; positional reuse is its rebuild-first
  approximation. Noted as a follow-up.

### ID index = per-id map `${agent}:${counter}` → leaf

- `idIndex: Map<string, Leaf>` maps **every** position id (text expanded to one id per
  char, incl. tombstoned ids) to its containing leaf. `leafStart: Map<ChunkId, number>`
  holds the live-offset of each leaf's start (DFS prefix sum). Together: `offsetOf` is
  O(1) map lookup + O(leaf) in-leaf scan for the collapse-point; `isDeleted` likewise.
- Memory is O(full length) per version — the spec's open question flagged this; kept
  simple here (correctness-first) since the rebuild-first `applySplice` is already O(n)
  per edit. Revisit with a per-run/per-agent range index if it dominates memory
  (Task 5 measures).

### Lazy leaf hydration — stubbed

Leaves are plain frozen objects reached *through* accessor helpers (`leafRuns(leaf)`),
so a leaf could later become a lazy handle without touching callers. Not implemented in
M1 (spec non-goal).

## `applySplice`: rebuild-first (not yet incremental)

Per the task's sanctioned pragmatic path, `applySplice` is **rebuild-first**:
`spliceRuns(flatten(tree), …)` → chunk → rebuild tree (+ index). This is **provably
bit-identical** to `arrayStore` (both call the same `spliceRuns`) and made the
differential harness green in one pass. It is **O(n)** per edit.

The **reads are genuinely O(log n)** — that is the M1 headline and where the win lives:
`liveLength`/`fullLength` are O(1) (root summary); `positionIdAt` and `blockAt` are
summary-guided descent (O(log n)); `offsetOf`/`isDeleted` are O(1)+O(leaf) via the ID
index. A genuinely-incremental path-copy `applySplice` (rebuild only the O(log n) nodes
on the path, share sibling subtrees by reference) is the noted follow-up; the store is
immutable so old snapshots already stay valid — only the *cheap-sharing* half of rider 2
is deferred.

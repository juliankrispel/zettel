# 007 — SumTree fanout, leaf size, ChunkId stability, ID index

*Status: accepted (M1 Task 4). Restated (end-to-end keystroke locality, Tasks 2-4):
`applySplice` is now PATH-COPY for both the single-leaf and multi-leaf-range-delete
cases; the "leaf boundaries are unobservable" argument is restated below in terms of
the actual mechanism (local seam re-canonicalization, not a rebuild's global
recompress). Builds on the M1 sum-tree design spec, ADR 006 (live/full space,
tombstones), and ADR 009 (which proposed this milestone; superseded by this
restatement now that it has shipped).*

## Context

`sumTree(runs): RunStore` (`packages/model/src/sumtree.ts`) is the real store backend:
a persistent (immutable, frozen-node) B+tree of run chunks with a `Summary` fold on
internal nodes and a secondary ID index. It must pass the conformance suite AND be
**bit-identical to the `arrayStore` oracle in the differential harness**. This ADR
records the tuning constants, the identity/index decisions, and — as of this
restatement — the path-copy edit mechanism itself.

## Decisions

### Fanout = 32 (internal), leaf target = 64 full positions

- **`FANOUT = 32`** — internal-node child count. Bottom-up build packs leaves into
  groups of ≤32, then groups of groups, until a single root. Depth ≈ ⌈log₃₂(#leaves)⌉,
  so a 1M-position sequence is ~4 levels.
- **`LEAF_TARGET = 64` full positions** (tombstones included, since they are physical
  and `chunkRuns` packs by full length — see "Delete = tombstone-in-place" below for
  why that specific choice matters for path-copy). A leaf holds a contiguous slice of
  the run array whose summed `runLength` is ≤ 64. Text runs longer than the target are
  split at position boundaries when chunking (observably transparent — see the
  invariant below); atoms are length 1.

### The invariant: the canonical run sequence is atom-level observable, not run-grouping

The differential harness compares `materialize`, `positionCount`/`liveLength`,
`offsetOf`/`positionIdAt`/`blockAt` (all per position id or count), and the projected
tree — every one of these is defined over the **ordered sequence of atoms** (one
per character, marker, island, or inline object) and their `deleted`/`attrs`/`id`
values, never over how those atoms happen to be grouped into `Run` objects or which
leaf a `Run` object lives in. `project` itself re-merges adjacent same-attrs text
when rendering, so even a `Run` boundary that splits what was logically one span of
text has no observable effect once rendered. This is the **whole reason path-copy is
sound at all**: a mechanism that touches only some leaves and leaves others exactly
as they were is only safe because leaf-local run grouping was never part of the
contract to begin with.

#### Amendment 2026-08-04 — `runsFrom` is the first read that exposes `Run` boundaries

`RunStore.runsFrom(id)` (Reading API v1, Task 1) yields `Run` objects starting at the run
holding `id`, so for the first time in this repo a caller can observe **how atoms are
grouped**, not merely which atoms exist in which order. Two consequences, both binding:

1. **It is `RunStore`-internal.** Run grouping remains unobservable on `Reading`:
   `BlockSpan` returns *text*, so no run boundary reaches a Reading consumer, and it must
   stay that way. **Any future proposal to put `runsFrom` on a public surface meets this
   note first** — the containment is what keeps the invariant above true, and that
   containment is a fact about today's call sites, not a property of the method.
2. **A cross-backend gate compares atoms, never `Run` objects.** A literal `Run`-object
   differential between `sumTree` and `arrayStore` fails on a *correct* implementation,
   because the two may group identical atom sequences differently and this invariant says
   they may. The reference form is the one Task 1's conformance check uses: flatten both
   sides to atoms, trim at `id`, compare. Atoms are the observable truth; `Run` objects are
   packaging.

### The mechanism: local seam re-canonicalization, not global recompress

Two edits change a leaf's *content* (not just its tombstone flags) in a way that can
interact with an atom that used to be adjacent to, or newly becomes adjacent to,
content in a NEIGHBORING leaf: an **insert** landing at or near a leaf boundary, and
(narrowly, see below) a **delete/insert combination** whose insertion point is a
genuinely different leaf than the one being tombstoned. For these, `tryFastSplice`
(single-leaf) builds a small **window** — `[prev leaf's last run, target leaf's own
runs, next leaf's first run]` — and runs it through the SAME `spliceRuns`/`recompress`
that `arrayStore`'s single flat run list uses, then splits the window's output back
into ≤3 leaves by **atom count** (prev/next leaves' atom counts are unchanged by the
edit — deletes tombstone, they never remove an atom — so cutting the window's output
at those unchanged counts always lands on a valid atom boundary). This is **local**:
O(1) extra runs pulled in from each neighbor, not the whole neighbor leaf, and never
the rest of the tree.

A pure **delete**, in contrast, needs no window at all: tombstoning doesn't change any
atom's id or attrs, so whatever was or wasn't mergeable across a leaf boundary before
the edit is unchanged by it, and per the invariant above, run-grouping across a leaf
boundary was never observable regardless. `tryFastRangeDelete` (the multi-leaf case,
below) exploits this directly — each affected leaf is re-tombstoned using only its
OWN runs, with no neighbor window, except for the one leaf that also receives
inserted content (which gets the same local-window treatment `tryFastSplice` uses,
scoped to whichever of its neighbors is genuinely outside the edit).

### Split id policy: balanced split, left keeps id / right fresh, ids never reissued

When an edit pushes a leaf's full length past `LEAF_TARGET`, `splitBalanced` divides
its (possibly re-canonicalized) runs into `ceil(total / LEAF_TARGET)` BALANCED pieces
— never lopsided ("target keeps everything, overflow spills into one new leaf"). The
first (left/lower) piece **keeps the original leaf's `ChunkId`**, with `version + 1`;
every subsequent piece gets a **fresh** `ChunkId` from the store's monotonic counter.
Ids are **never reissued or reused** — the counter only advances. Parent-overflow
propagation (`rebuildAndSplit`, when a leaf split pushes an internal node past
`FANOUT` children) uses the same balanced-packing policy one level up: pack into
`ceil(len / FANOUT)` groups (not a fixed 2-way cut — a single huge paste's split
fan-out can add far more than one extra child at once, and a fixed 2-way cut can
leave both halves still over `FANOUT`), recursing structurally with no
special-casing up to however many ancestor levels actually overflow, and the root
splitting is handled by the caller wrapping the result in a fresh root.

### Delete = tombstone-in-place, no merge, no rebalance

A delete never removes an atom — `spliceRuns` only flips `deleted: true` on matching
atoms (ADR 006) — so **a leaf's full length is monotonically non-decreasing over the
document's lifetime**, and a delete alone never shrinks it. Combined with
`chunkRuns` packing leaves BY FULL LENGTH (not live length), this means a delete can
never cause a leaf to fall below any size threshold that would call for a merge, and
a balanced split (above) never produces an undersized leaf either. **There is no
merge/rebalance code, anywhere, and none is needed**: a multi-leaf range delete
(`tryFastRangeDelete`) independently re-tombstones every leaf its delete ids touch —
same id, `version + 1`, no split, no merge — and shares every leaf outside that span
by reference, untouched (same id AND version). The one thing that can still grow a
leaf past `LEAF_TARGET` is the SINGLE leaf that also receives inserted content (if
any), which splits exactly like the single-leaf case, reusing `splitBalanced`.

A narrow, explicitly documented gap: if inserted content's ids happen to be
ID-CONTIGUOUS with an adjacent, differently-processed leaf's boundary atom (e.g.
same-agent content literally continuing a prior run right at a leaf seam),
`tryFastRangeDelete`'s content-receiving leaf does not pull that neighbor into a
window the way `tryFastSplice` does — so a merge a global recompress would perform
is skipped (grouping only, per the invariant above — never an observable defect). No
op generator in this repo can trigger it (inserted content always carries a
brand-new agent/counter sequence), so it does not show up in the differential/fuzz
gates. A real multi-agent-continuation editor wanting that merge would need to
extend the content leaf's window the same way the single-leaf path does.

### Why identity is structural: shared node ⇒ shared id + version

`applySplice`'s path-copy machinery (`rebuildAndSplit`) rebuilds only the nodes on
the root→leaf path(s) that actually changed, and returns the **original node
reference** for every subtree it didn't touch. Because a leaf's `ChunkId`/`version`
live ON the leaf object itself (not derived from its position in an array), a
leaf that is shared by reference is, by construction, unchanged in id AND version —
there is no separate "did this leaf change" comparison to get wrong, the way
rebuild-first's positional `prevLeaves[i]` matching required. This is what makes the
dirty set genuinely bounded: an edit's dirty chunk count is proportional to how many
leaves it actually rewrites (the edited leaf(s), any split pieces, and O(1)
directly-adjacent leaves it re-canonicalizes with) plus the O(log n) ancestors on
those paths — never the rest of the document, regardless of where in the document
the edit lands or how many chunks precede it. See
`packages/fuzz/src/projection-differential.test.ts`'s bounded-dirty PROPERTY (Task 4)
for the measured bound and its derivation.

### ID index = per-id map `${agent}:${counter}` → leaf

- `idIndex: Map<string, Leaf>` maps **every** position id (text expanded to one id per
  char, incl. tombstoned ids) to its containing leaf. `leafStart`/`leafFullStart:
  Map<ChunkId, number>` hold each leaf's live/full-space start offset (DFS prefix
  sum), and `leafIndex: Map<ChunkId, number>` its position in left-to-right leaf
  order. Together: `offsetOf` is O(1) map lookup + O(leaf) in-leaf scan for the
  collapse-point; `isDeleted` likewise; and the path-copy fast paths use
  `leafIndex`/`leafFullStart` to locate a leaf's neighbors and bound
  `rebuildAndSplit`'s descent without an O(leaves) walk.
- These indexes are rebuilt from scratch over the NEW leaf set after every edit
  (`indexLeaves`, O(leaves)) — only the tree NODES themselves are genuinely
  path-copied (O(log n) + O(edit size)). Acceptable per the original task brief;
  revisit with a persistent/incremental index if it dominates cost at scale (Task 5's
  benchmark measures).

### Lazy leaf hydration — stubbed

Leaves are plain frozen objects reached *through* accessor helpers (`leafRuns(leaf)`),
so a leaf could later become a lazy handle without touching callers. Not implemented
(non-goal of this milestone too).

## `applySplice`: path-copy is now the hot path; rebuild-first is a narrow fallback

`applySplice` tries, in order:

1. **`tryFastSplice`** (single-leaf edits, incl. overflow → balanced split) — Tasks
   2-3.
2. **`tryFastRangeDelete`** (multi-leaf range deletes, incl. the N=1 case where a
   single-leaf delete's inserted content lands in a genuinely different, adjacent
   leaf) — Task 4.
3. **Rebuild-first** (`spliceRuns(flatten(tree), …)` → chunk → rebuild) — retired as
   the hot path. It remains as the fallback for the narrow shapes neither fast path
   can yet attribute cleanly (each function's own doc comment in `sumtree.ts` names
   its exact decline conditions: unknown ids, a degenerate empty leaf in the
   affected span, or an `insert.after` this pass can't attribute to a prev/range/next
   leaf — none of which any op generator in this repo's fuzz/conformance corpus
   produces). All three paths are provably bit-identical to `arrayStore` (all three
   ultimately call the same `spliceRuns`), so correctness never depends on which one
   ran — only bounded-dirty-set locality does.

The **reads remain genuinely O(log n)**: `liveLength`/`fullLength` are O(1) (root
summary); `positionIdAt` and `blockAt` are summary-guided descent (O(log n));
`offsetOf`/`isDeleted` are O(1) + O(leaf) via the ID index. The store is immutable, so
old snapshots stay valid regardless of which path served an edit — path-copy's
sharing is what makes retaining many old snapshots cheap (O(edit size) per version,
not O(n)), completing rider 2's original "cheap history / structural sharing" intent
(ADR 009).

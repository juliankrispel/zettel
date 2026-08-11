# Reading islands — the first whole-record ratchet turn

**Status:** implemented, verified, and independently approved **READY TO MERGE**, 2026-08-11.
Re-review found zero Critical, Important, or Minor findings. Branch `codex/reading-islands`.
**Milestone:** Reading API — safe reads by construction.
**Predecessor:** the whole-record door and grandfather ratchet.

## Question

Can `enumerateHostBindings` find every live top-level island without walking every run in the
record on every commit?

Today it cannot. `refreshCellLayer -> ensureCells -> enumerateHostBindings` calls
`loop.getDoc().store.runs()` once per commit. On an island-free record that visits 16, 128 and
1,024 runs at 8, 64 and 512 blocks respectively. The empty result is cheap to consume but linear
to discover.

## Cut

Add one output-sensitive query to the Reading API:

```ts
interface TopLevelIsland {
  readonly id: PositionId;
  readonly islandType: string;
}

interface IslandReading {
  topLevelIslands(): readonly TopLevelIsland[];
}
```

The returned values are frozen plain data. They expose no `Run`, `Doc`, store, props or slot docs,
so the Reading interface's no-path-back-to-the-record rule remains intact. "Top-level" is in the
name because nested slot islands are deliberately not traversed; mount's existing binding contract
addresses single-step paths and the nested-binding characterization stays unchanged.

The physical primitive belongs on `RunStore` as `liveIslands()`. SumTree implements it by pruning
any subtree whose existing `Summary.islandCount` is zero, then visiting only positive leaves and
yielding live `IslandRun`s in document order. An island-free SumTree therefore checks the root
summary and enters zero leaves. The array-store oracle keeps its documented linear implementation;
production outer documents use SumTree, while array-store backs bounded island slot documents.

## Reading construction

`readingOf` remains eager. Its memo/fallback semantics are load-bearing and are not changed merely
because this new query does not use the marker index.

The query therefore gets the narrower constructor `islandReadingOf(doc): IslandReading`. It does
not consult the marker index at all. Ordinary `Reading` extends this small facet and exposes the
same method for composition, but mount asks only for the facet it needs. This avoids both wrong
alternatives measured during the red/green pass: a fresh unhinted `readingOf(loop.getDoc())` after
every commit can report `foreign-lineage`, while even a hint-aware ordinary Reading makes initial
mount eagerly recompute the marker index merely to learn that the record has no islands.

## Acceptance

- `IslandReading.topLevelIslands()` returns live top-level islands in document order, excludes deleted
  islands, and returns no record-bearing value.
- On an island-free SumTree, the query enters zero leaves at every tested record size.
- With sparse islands, visited leaves are determined by island-bearing branches rather than the
  number of surrounding prose blocks.
- A real mount commit on an island-free record makes zero `store.runs()` calls from
  `enumerateHostBindings`.
- Existing table-cell create, shell-rebuild rebind, removal and nested-island characterization
  gates remain green.
- The whole-record allowlist row for `packages/view-dom/src/mount.ts :: store.runs()` shrinks from
  10 to 9. No other allowance changes.

## Out

- The other nine `mount.ts` whole-record reads.
- Recursive/nested island binding.
- Projector `chunks()` work.
- Reading-index laziness or its O(markers) fold debt.
- New island or table behaviour.
- Optimising the array-store oracle.

## Finding carried forward

The successor-wrapping mount gate exposed a second `store.runs()` call on every local commit:
`txn-loop.commit -> repairBlockless -> hasNoBlocks`. It scans for one live marker even though
SumTree already carries `markerCount`. `packages/editor-core/src` is outside the whole-record
fence's current directory set, so this call is neither counted by its allowlist nor caught by its
injection gate. It is pre-existing and not absorbed here. The follow-up is two-part: give the store
an O(1) live-marker predicate and decide whether editor-core joins the fence rather than leaving a
keypress-reachable directory outside the ratchet. This is the reserved next ratchet turn, to be
claimed after the current review closes; its expected allowance movement is **9 → 8**.

This is one ratchet turn: one bounded query, one consumer, one counted allowance removed.

## Ratchet history

The allowance moving **10 → 9** is the whole-record ratchet's first real turn. Before this commit,
the fence was infrastructure: it could stop a new unbounded read, but its number had never recorded
paid debt. From this commit onward the allowance is also a progress counter.

This turn establishes the form every later migration inherits: replace the unbounded read with a
summary-guided query, decrement the allowance in the same commit, and add differential coverage
showing that the bounded walk agrees with the unbounded implementation it replaces. The old
`runs()`-and-filter read remains the explicit oracle for both backends at every differential step;
it keeps that role until its last consumer dies.

The first dispatch made the history sharper. The differential file was 22/22 green, but only one
test contained an island and that fixture stayed in one leaf. The idiom was right; its reach was
not. Review therefore returned NOT READY with one Important proof gap. The closure made the old
unbounded read explicit in `conformance.ts` and added three adversarial differential gates: a live
island inside the shadow container created by a tombstoned parent; a 512-block aged tree whose
island insertion splits a full leaf and then passes sole-island delete → zero leaf entries → revive
→ serialize/reload; and marker → island → marker `replaceRun` across aged ancestors. The expanded
differential file is 25/25. That review correction is part of the pattern future turns inherit:
output parity alone cannot catch a stale-positive summary, so the last-island delete also pins cost.

## Verification

- Red first: all three model contract/cost gates failed on the missing API; the mount gate measured
  two whole-record calls, one through the old `enumerateHostBindings` loop.
- Mutation 1: removing both `islandCount` prune checks changed island-free leaf entries from
  0 / 0 / 0 to 8 / 64 / 512 and sparse-island entries from 1 / 1 / 1 to 9 / 65 / 513; the cost
  gates failed.
- Mutation 2: restoring `loop.getDoc().store.runs()` in `enumerateHostBindings` failed the
  successor-wrapping gate at that exact stack frame.
- Focused Reading, island lifecycle and fence verification: 48/48.
- ArrayStore/SumTree differential, including the adversarial review closure above: 25/25.
- Repository suite: 271 files passed, 1 skipped; 2,047 tests passed, 6 skipped.
- `tsc -b` and `git diff --check`: clean.

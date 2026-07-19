# 008 — Nearest-valid-ancestor as the invalid-nesting correction target

- **Status:** Proposed — candidate for the UI era (M3+). NOT for M2. The current "collapse to root" correction is signed off and stays until a visual consumer proves it wrong.
- **Date:** 2026-07-19
- **Relates to:** ADR 005 (correction order); `packages/projection/src/corrections.ts` (`resolveParent`, `CONTAINMENT`); `packages/projection/src/repairs.ts` (`corrections()`); design doctrine "validity is interpretation" (projection-time corrections, never mutation of the sequence).

## Context

Projection corrects structurally-invalid parent references at read time. Today `resolveParent`
returns one of two outcomes for a block whose `parent` is unusable:

- **usable parent** → keep it;
- **unusable** (orphaned id / cycle / `!canContain(parentType, childType)`) → `undefined`, which
  `corrections()` turns into a repair transaction that re-parents the block to **`root`**.

"Collapse to root" is correct, total, and convergent — every backend agrees, and the fuzz corpus
proves it. It is the right call for M0–M2, where projection correctness (not visual fidelity) is
what we are defending, and where a flatter-but-consistent tree is strictly better than a guess.

But "root" is the *maximally* destructive valid answer. Consider a `heading` mistakenly parented
under a `list-item` (which per `CONTAINMENT` may contain only `paragraph`/`list`), where that
`list-item` sits inside a `list` inside a `blockquote` under root. Collapsing the heading to root
discards three levels of authored nesting the user almost certainly wanted. A tree editor would
never surface this because it cannot represent the invalid state in the first place; Zettel can,
so it owns the choice of *how much* structure to preserve when it repairs.

## Decision (proposed, deferred)

When (and only when) a UI consumer exists that makes lost nesting visible and costly, change the
invalid-nesting branch of `resolveParent` from "return root" to **"return the nearest ancestor on
the block's own parent chain that `canContain` this block's type; root if none qualifies."**

- Orphaned-parent and cycle keep collapsing to root — there is no ancestor chain to climb (the
  chain is broken or self-referential), so nearest-valid-ancestor has nothing to offer there. This
  ADR narrows to the **invalid-nesting** case specifically.
- The walk is the same chain `resolveParent` already traverses for cycle detection — climb `parent`
  links, return the first whose `blockType` can contain the child; the existing cycle guard bounds
  it. Cheap; no new index.

## Why not now

1. **No consumer can tell the difference yet.** M0–M2 assert projected-tree equality and
   convergence; both correction strategies are convergent, so the benchmark and the differential
   harness would be indifferent. Changing it now buys nothing and adds a branch to defend.
2. **It weakens the current invariant's simplicity.** "Invalid nesting always flattens to root" is
   a one-line mental model and a one-line test. Nearest-valid-ancestor is history-shaped (depends on
   the ancestor chain that happens to exist), so it needs its own fuzz property: the result must
   still be a valid containment AND still converge across rebase orders (two authors correcting the
   same invalid block concurrently must not disagree on the chosen ancestor).
3. **It interacts with relocation (ADR 003).** If move/relocation lands first, the ancestor chain a
   block climbs may itself be mid-relocation; the convergence argument has to account for that.
   Sequencing this after ADR 003 is decided avoids re-deriving it twice.

## Consequences if adopted

- Correction repairs preserve more authored structure; fewer "my heading jumped to the top" surprises
  once nesting is visible.
- `corrections()`' `reason: "invalid-nesting"` stays; only the *target* changes. Repair-count and
  repair-reason tests that assert "→ root" must be updated to assert "→ nearest valid ancestor".
- New obligation: a convergence fuzz property for the ancestor choice (see reason 2). Until that
  property is green, this stays Proposed.

## Open questions

- Tie-break when two distinct ancestors are equidistant-valid (can only happen if the chain forks,
  which the single-`parent` model forbids today — revisit only if multi-parent ever appears).
- Should the child's *own* subtree validity be re-checked after re-parenting (a corrected block may
  now legally contain children it couldn't under root)? Likely yes; specify with the impl.

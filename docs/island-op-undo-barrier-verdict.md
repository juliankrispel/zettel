# Island-op undo-barrier verdict — tables converge on the atoms' own precedent

- **Status:** Written for human sign-off (Julian) — the exit deliverable for the island-op undo-barrier
  lift. Branch `island-op-undo-barrier` (worktree off `main`).
- **Date:** 2026-07-24.
- **Scope:** `@zettel/island-table` (axis/merge LWW liveness registers), `@zettel/model`
  (`IslandModelFacet.invertChange` + barrier lift in `transaction.ts`), `@zettel/island-comment` (the
  register's second consumer), `@zettel/test-islands` (comment-thread registration for cross-type gates),
  `@zettel/fuzz` (convergence + group-undo gates). Measured: **352 unit/property tests passed (6 skipped)**
  across model + island-table + island-comment + fuzz; full workspace green; `tsc -b` clean. New:
  [ADR 016](decisions/016-island-liveness-registers.md).
- **Basis:** [ADR 012](decisions/012-undo-barriers-and-delivery-order.md) (higher-op-id-wins LWW, now
  extended to axes — one pointer line added); the atom `livenessId` revive slice (the precedent this
  recapitulates); the [island freeze/extract verdict](island-freeze-extract-verdict.md).

## What shipped

Island structural ops — add/remove row & column, merge/unmerge, and comment resolve — are now
**undoable**: the `island`-op undo barrier is lifted. The barrier existed because a *remove* appended to a
**monotonic tombstone list** that can't be un-appended convergently. The fix is the model converging on its
**own precedent**: runs were once delete-only, then gained per-atom LWW `livenessId` registers because undo
demanded symmetry; the table axes and merges arrived at the same fork for the same reason and take the same
answer — **one liveness story for atoms, axes, and merges alike.**

## The register refactor (zero core)

`deletedRows`/`deletedCols`/`deletedMerges` (monotonic `addDead` lists) became **per-id LWW liveness
registers** (`{ deleted, livenessId }`, resolved by `pidCompare`, ADR 012). `rowIds`/`colIds`/`merges` stay
grow-only ordered sets. **`livenessId` is required on remove construction** (the run slice's option (a));
**legacy `deletedRows: [...]` arrays read as dead-at-−∞** through a single `isDead` seam every reader routes
through — so an old-format doc loads, projects identically, and round-trips. **The convergence-semantics
change is entirely in `@zettel/island-table`** — core only gained the additive `invertChange` facet field
and the barrier-lift generalization. This is the freeze/extract architecture's **largest check to date**:
a table convergence-semantics refactor that touches no core code.

## The general invert facet

`IslandModelFacet.invertChange(island, change, alloc)` returns the base-diff inverse (restore *before*'s
value with a fresh dominating id), or `null` (graceful barrier). `invert` dispatches through **one path** —
`getIslandModel(type).invertChange` — with **no per-island-type branch in core** (grep-gated; the final
review confirmed zero `table`/`comment`/`figure` literal in `transaction.ts`). Two independent island types
prove it general: `@zettel/island-table` (axes/merges) and `@zettel/island-comment` (`resolved`), inverting
through the identical dispatch.

## Proven

- **Killer regression (ADR 016 core):** `removeRow → undo → removeRow` converges on every replica —
  exhaustively across all 6 delivery-order permutations of the real engine-produced txs, widened by 300
  property runs. LWW + the dominating-fresh-id inverse guarantee it.
- **Composite group-undo (the sentence this earns):** ONE transaction with a table `removeRow` AND a
  comment `setResolved` inverts to a single inverse tx restoring **both**; via `History`, undo reverts both
  in one walk step and redo reapplies both — the two register families through one engine. A base-diff (not
  naive-flip) variant restores each half to its own non-default prior.
- **Interleaved group-undo:** an undo-walk mixing text splice + mark + table remove + comment resolve
  across five units, exact at every step.
- **Legacy compatibility, end-to-end:** a doc carrying BOTH a legacy `deletedRows` array AND a `rowLiveness`
  register entry (different rows) reads both correctly and byte-round-trips through ADR-015 serialization.
- **Spans resolver unchanged (pin 4):** the spans convergence differential + tiling invariant are
  **byte-unchanged and green** (readers consult the register; resolution is identical).
- **Rebase / delivery-order** for register writes converges under both orders.

## Findings named

Per-task reviews (opus on the register refactor and the barrier lift; direct on the comment facet and the
gates) passed clean. Task 2's two flipped barrier-assertion tests were confirmed **correct and
strengthened** (a *registered* table is genuinely invertible; the *nonexistent*-island barriers correctly
remain). Folded before merge: the perf regression (invert's `states[]` walk is now lazy — pure splice/mark
undo allocates nothing), a path-scoped nested-island invert test, the spans-demo `livenessId` fix (no demo
landmine), and the end-to-end legacy+register coexistence round-trip. The **final whole-branch review
(opus)** returned **READY TO MERGE**. Residuals:
- **[Flag — lockfile]** `main`'s `pnpm-lock.yaml` was already stale (a `collab-proto`-merge artifact); this
  slice hand-patched it (test-islands → island-comment `link:`) because the private registry is unauthorized
  in this environment. Shape-correct and validated by the full local suite, but **not** validated by a real
  `pnpm install --frozen-lockfile`. A real install (with registry auth) should regenerate the lockfile
  before any push/CI. Local merge is unaffected.
- **[Latent, pre-existing]** the alloc-less `fallbackAlloc` 2M seed would under-dominate on an agent past 2M
  counters; real undo/redo thread a properly-seeded session allocator, so unreachable in practice. Noted
  because the register now rides the same dominance assumption.

## Deferrals

- **The mount transaction seam** (`MountHandle.dispatch` + a transaction observer + external-transaction
  integration) — the view-layer command surface, deferred deliberately so it is designed **once** with all
  three consumers (the collab prototype's `client-core` is the reference consumer). Cost: one more slice of
  the spans demo's remount hack (demo polish only).
- The **prop taxonomy rule** (ADR 016 — ordered→sequence, grow-only→set, mutable→register) is now the
  documented contract for userland island authors, with table axes and comment `resolved` as worked
  examples.

## Bottom line

Island structural ops are undoable: the barrier is lifted, and every island change inverts through one
general facet proven by two island types with no per-type core branch. Table axes/merges converge on the
atom model's LWW liveness register (the killer `remove→undo→remove` regression holds every order), legacy
tombstone-list docs still load and round-trip, the spans resolver is byte-unchanged, and a table remove +
a comment resolve undo together in one walk. **Zero core convergence-semantics change** — the freeze/extract
architecture's largest check yet — recorded in ADR 016 with the prop taxonomy rule for the authors who come
after. The view-layer command seam is deferred, by design, to be built once with collaboration's consumers.

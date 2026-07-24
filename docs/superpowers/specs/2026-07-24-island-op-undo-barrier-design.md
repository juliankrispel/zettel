# Island-op undo-barrier lift — axis/merge liveness registers + a general invert facet

- **Status:** Approved for planning (Julian), 2026-07-24. Branch `island-op-undo-barrier` (worktree off
  `main`). Model-layer slice; the view-layer command surface is deferred (see Deferrals).
- **Relates to:** ADR 012 (higher-op-id-wins LWW — the tie-break this extends to axes); the **new
  [ADR 016](../../decisions/016-island-liveness-registers.md)** (the register model + prop taxonomy rule);
  `packages/model/src/transaction.ts` (`opInvertible`/`invert` — the barrier), `island-registry.ts`
  (`IslandModelFacet`); `packages/island-table/src/index.ts` (axes/merges); `packages/island-comment/src/index.ts`
  (`resolved`/`resolvedBy` — already register-shaped, the general-facet second consumer). The atom
  `livenessId` revive slice is the precedent this recapitulates.

## Purpose

Make island structural ops **undoable** by lifting the `island`-op undo barrier. The barrier exists
because the ops are non-invertible today, and they're non-invertible because a *remove* is an append to a
**monotonic tombstone list** (`deletedRows`/`deletedCols`/`deletedMerges`) that can't be un-appended
convergently. The fix is the model converging on its **own precedent**: runs were once delete-only, then
gained per-atom LWW `livenessId` registers precisely because undo demanded symmetry; the table axes and
merges have arrived at the same fork for the same reason, and take the same answer — **one liveness story
for atoms, axes, and merges alike**.

## Scope

**In:**
- **`@zettel/island-table` (zero core):** `deletedRows`/`deletedCols`/`deletedMerges` become **per-id LWW
  liveness registers** (`{ deleted, livenessId }` per id, resolved by `pidCompare(livenessId)`), mirroring
  the atom model. `rowIds`/`colIds`/`merges` stay grow-only ordered sets. `removeRow`/`removeColumn`/
  `unmergeCells` carry a `livenessId`; revive is the opposite register write.
- **`@zettel/model` contract:** `IslandModelFacet` gains `invertChange(island, change, alloc) → change |
  null` — the inverse structural change (fresh ids), or `null` if genuinely non-invertible. `opInvertible`/
  `invert` stop treating `island` as an unconditional barrier: an island op is invertible iff its facet
  returns non-null (unregistered / non-invertible types still barrier — graceful, unchanged).
- **`@zettel/island-table` + `@zettel/island-comment`:** both implement `invertChange`. Table:
  `addRow ↔ removeRow`, `addColumn ↔ removeColumn`, `mergeCells ↔ unmergeCells`, remove↔revive (register
  writes). Comment: `setResolved(v) → setResolved(priorValue)` (restore the prior LWW value with a fresh
  dominating id). Both route through the **same** `invert` dispatch — no per-type special case in core.
- **ADR 016** (new) + a one-line forward pointer in ADR 012.

**Out (deferred, with cause):**
- **The view-layer structural-commands surface** — `MountHandle.dispatch` is one-third of the *mount
  transaction seam* (commands-in / transactions-out / external-in) the collab prototype's rung-2 finding
  requires. Designing it as a tail-task here would force it to be redesigned when the collab consumers
  arrive. It ships as its own slice, designed once with all three consumers (the prototype's `client-core`
  as the reference consumer, swapping onto the real seam as the acceptance test). Cost: one more slice of
  the spans demo's remount hack — demo polish only.
- **Any core (`model`/`projection`/`view-dom`) behavior change** beyond the `invert`/`opInvertible`
  generalization and the `IslandModelFacet` contract addition. The refactor is **zero-core** for the
  convergence semantics (all in `@zettel/island-table`).

## Architecture

### A. Axis/merge liveness registers (`@zettel/island-table`)
Each row/col/merge id maps to a winning `{ deleted: boolean; livenessId: PositionId }`. `applyChange` for
a remove/revive keeps the entry whose `livenessId` wins `pidCompare` (LWW, ADR 012) — convergent under any
delivery order. **`livenessId` required on remove construction** (pin 1) — `removeRow`/`removeColumn`/
`unmergeCells` take a `livenessId` arg, like the run slice's option (a); an id-less remove is a
construction error. **Default (id present, no register entry) = alive.** **Legacy `deletedRows: [...]`
arrays read as dead-at-−∞** (pin 2): a sentinel min livenessId so any real revive out-ranks them; an
old-shape serialized doc loads, projects identically, and round-trips. `liveRowIds`/`liveColIds`/live-merge
readers now consult the register instead of the dead-list; **the spans resolver's logic and notes are
unchanged by design** (pin 4).

### B. The general invert facet (`@zettel/model` + both island packages)
`IslandModelFacet.invertChange(island, change, alloc)` returns the inverse change. `invert` (transaction.ts),
for an island op, resolves the target island run (via `islandId`/`path`), fetches its type's facet, calls
`invertChange` against the **pre-op** island state, and wraps the result as an inverse island op carrying
the same `islandId`/`path`. **One dispatch path, no per-type branch in core** (pin 7 — grep-gated). Table
and comment both implement it; the comment's `setResolved` inverting through the identical path is the
proof the facet is **general, not table-shaped**.

### C. Barrier lift (`transaction.ts`)
`opInvertible(op)` returns true for an island op whose facet can invert it; `invert` no longer short-
circuits to `{ barrier: true }` on the presence of an island op. A transaction mixing splice/mark/island
ops inverts each through its path (splice→revive, mark→base-diff, island→facet-inverse), composing as one
inverse tx — so **group undo interleaving island ops with text/marks** works (pin 9). Unregistered or
genuinely-non-invertible island ops still barrier (unchanged graceful fallback).

## Gates
- **Axis killer regression (pin 1):** `removeRow → undo → removeRow` converges on every replica, both
  delivery orders — the atom-liveness counterexample ported to the axis level.
- **Legacy round-trip (pin 2):** an old-format `deletedRows: [...]` fixture loads, projects identically,
  and round-trips through `serialize`/`deserialize` (ADR 015) — kept **permanently** as the compatibility
  characterization (the collab md-import golden corpus has real ones).
- **General-facet gate (pin 7):** `island-comment`'s `setResolved` inverts through the same `invertChange`
  dispatch as table's ops; a grep-gate asserts **no per-island-type special case** in `transaction.ts`.
- **Composite group-undo (pin 8):** one transaction batch containing a table structural **remove** AND a
  comment **setResolved**, inverted correctly in one undo walk — the two register families through one
  engine (the sentence the verdict earns).
- **Interleaved group-undo (pin 9):** an undo-walk with island ops interleaved with text/mark ops.
- **Rebase / delivery-order for register writes (pin 10):** the reconcile-over-live rules exercised at
  axis level — concurrent remove/revive/add across agents converge in both orders.
- **Spans resolver unchanged (pin 4):** re-run the spans convergence fuzz + the tiling invariant — green,
  **no assertion changes** (readers now read registers; resolution is identical).
- **ADR 012 axis semantics (pin 3):** documented in ADR 016; a same-agent-undo-dominates and a
  cross-agent-tie-by-agent-precedence characterization test at axis level.
- **Full `model` + `island-table` + `island-comment` + `fuzz` suites + `tsc -b` green.**

## Success criteria / verdict
Island structural ops (add/remove row-col, merge/unmerge, comment resolve) are **undoable**: the barrier is
lifted, and every island change inverts through **one general facet** proven by two independent island
types (table + comment) with **no per-type core branch**. Table axes/merges converge under the LWW
liveness register (same-agent undo dominates; the killer `remove→undo→remove` regression holds both
orders), legacy tombstone-list docs still load and round-trip, and the spans resolver is **byte-unchanged**
(fuzz + tiling green, no assertion edits). **Zero core convergence-semantics change — all in
`@zettel/island-table`** (pin 5 — the freeze/extract architecture's largest check yet). ADR 016 records the
register model, the legacy rule, the ADR-012 axis semantics, and the **prop taxonomy rule** (ordered →
sequence; grow-only → set; mutable → LWW register) with table axes and comment `resolved` as its worked
examples. Deferred: the mount transaction seam (dispatch + collab I/O), designed once with all consumers.

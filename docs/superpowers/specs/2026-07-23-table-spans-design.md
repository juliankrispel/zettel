# Table spans / merged cells — the first island capability shipped entirely in userland

- **Status:** Approved for planning (Julian), 2026-07-23. Island-type capability slice. New branch
  `table-spans` off `main`.
- **Relates to:** [ADR 004](../../decisions/004-island-op-registry.md) (the merged-cells paper design —
  `merges` in props, `mergeCells`/`unmergeCells`, id-filtering, LWW overlap, projection-time
  corrections); the [island-freeze-extract verdict](../../island-freeze-extract-verdict.md) (`table` is
  now the standalone `@zettel/island-table` package — this slice proves you extend an island type
  ENTIRELY in its userland package); ADR 012 (mark-LWW = higher-op-id-wins, the codebase's single LWW
  story); ADR 006 (ordered id-lists + tombstones — the convergence discipline this reuses).

## Purpose

Add colspan/rowspan (merged cells) to tables. The doctrinally-important part: degenerate merge
configurations (a merge whose anchor's row/col was removed; two overlapping merges from concurrent
edits) are resolved **deterministically at READ time** — "validity is interpretation" is a read-time
claim; nothing is pruned or written back (a durable-corrections path would be write-back normalization,
which the model forbids). And the proof point: this ships **entirely in `@zettel/island-table` +
`@zettel/fuzz` + the demo — ZERO core changes** — the first island capability made real entirely in a
userland package, the freeze/extract payoff.

## Grounding (measured, not assumed)

- `@zettel/island-table`'s `TableProps` is `{ rowIds, colIds, deletedRows?, deletedCols? }`; ops are
  append (`insertOrdered`) / tombstone (`addDead`); `projectTable` builds a `liveRows × liveCols`
  grid. Merges reuse these disciplines exactly.
- The `op:"island"` apply in `@zettel/model` dispatches `change` (typed `unknown`) to the registered
  `getIslandModel(type).applyChange` — so a new `TableChange` variant (`mergeCells`/`unmergeCells`) is
  entirely `@zettel/island-table`'s, no core edit.
- `IslandNode.grid` (in `@zettel/projection`) is `ProjTree[][]` — plain trees, NO per-cell span slot.
  Rather than change that core type, the RENDER facet recomputes spans from `props.merges` (which are
  forwarded verbatim on the node), keeping `@zettel/projection` untouched (the zero-core choice).

## Scope

**In (`@zettel/island-table`):**
- **Data model:** `TableProps` gains `merges?: readonly Merge[]` + `deletedMerges?: readonly
  PositionId[]`, where `Merge = { id: PositionId; anchorRow: PositionId; anchorCol: PositionId; rows:
  readonly PositionId[]; cols: readonly PositionId[] }` (the covered region by row/col id).
- **Ops:** `TableChange` gains `{ kind:"mergeCells"; id; anchorRow; anchorCol; rows; cols }` (append to
  `merges`) and `{ kind:"unmergeCells"; id }` (tombstone into `deletedMerges` — never prune, so the
  hidden cells' preserved slot content reappears on unmerge for free). `applyTableChange` handles both.
  NOT undoable this slice (the island-op undo barrier lift stays deferred — same as `addRow`/`removeRow`
  today).
- **The resolver `resolveMerges(props): { merges: EffectiveMerge[]; covered: ReadonlySet<SlotId>; notes:
  readonly ResolveNote[] }`** — a pure, deterministic, convergent function (PUBLIC API — see §B), the
  algorithm-heavy core, resolving every degeneracy at read time.
- **Render + binding:** `renderTable` uses `resolveMerges` to emit anchor `<td colspan rowspan
  data-z-slot>` and OMIT covered cells; `enumerateHosts` binds only rendered (anchor + plain) cells.
- **Public exports:** `resolveMerges`, `mergeCells`/`unmergeCells` op-builders, `Merge`/`EffectiveMerge`/
  `ResolveNote` types.

**In (`@zettel/fuzz`):** a merge-convergence differential + the tiling-invariant postcondition.

**In (demo + e2e):** a table with a merged cell (colspan/rowspan) rendered; merge + unmerge exercised.

**Out (deferred, each with a reason):**
- **Durable corrections / the `repairs.ts` silent-drop fix** — the clean design is READ-normalization
  (degeneracies resolved on read, the merges list never pruned), so the projection `corrections` facet
  stays `[]`; the facet existing does not obligate a type to emit durable repairs. The silent-drop fix
  stays its own forward-note (it only bites a type that returns durable structural repairs — spans
  deliberately doesn't). Observability lives at the resolver (`notes`, §pin 1), so nothing is silently
  dropped anywhere.
- **Undoable structural ops** (mergeCells/unmergeCells undo) → the island-op barrier lift, deferred.
- **Merges spanning nested tables** → out.

## Architecture

### A. Convergent data model (reuse the rows/cols discipline)
`mergeCells` APPENDS a `Merge` to `props.merges` (merges carry no order significance — overlaps are
resolved on READ, not by list order); `unmergeCells` ADDS the merge id to `deletedMerges` (a tombstone,
never pruned). Concurrent merges → both appended → both present → the resolver reconciles on read.
Concurrent unmerge/merge → idempotent tombstone + append → convergent. Row/col removal composes by
id-filtering the merge's `rows`/`cols` (like `deleteIds`). **LWW is higher-op-id-wins** (pin 3 — matches
ADR 012's mark-LWW; the codebase has exactly ONE LWW story).

### B. `resolveMerges(props)` — the read-time resolver (PUBLIC, pin 5)
A pure function of `props` (merges + live/dead row-col sets). Returns `{ merges, covered, notes }`:
- `merges: EffectiveMerge[]` — per surviving merge: `{ anchorRow, anchorCol, rowSpan, colSpan }` (the
  effective anchor + span dims after resolution).
- `covered: Set<SlotId>` — the cell slot ids hidden under a span (rendered by NO `<td>`).
- `notes: ResolveNote[]` — every degeneracy resolution, counted, with the op ids involved (pin 1 —
  read-normalization must be OBSERVABLE; a user whose merge shrank/dissolved gets a record of why; the
  tests pin degeneracies against notes; the fuzz differential asserts notes CONVERGE too).

Resolution rules (deterministic, total):
1. **Filter:** drop merges in `deletedMerges`; filter each merge's `rows`/`cols` by liveness (removing a
   whole row/col keeps the region rectangular). A merge with no live cell is dropped → note
   `{ kind:"dropped-empty", merge }`.
2. **Overlap (pin 2 — dissolve the loser, no clamp/tie):** if two surviving merges share any live cell,
   the LOWER-op-id merge **dissolves entirely** (all its cells become plain cells), the higher-id merge
   stands → note `{ kind:"dissolved-overlap", loser, winner }`. Dissolving-entirely (vs clamping to a
   "largest live rectangle") avoids the tie/nondeterminism a clamp invites, and "my merge came apart" is
   more legible to a user than "my merge mysteriously shrank".
3. **Deleted anchor:** if a surviving merge's `(anchorRow, anchorCol)` is dead, promote the first live
   covered cell in row-major order as the effective anchor → note `{ kind:"anchor-promoted", merge,
   from, to }`. (If no live cell, it was already dropped by rule 1.)

### C. Render + binding (view facet, still in-package)
`renderTable` calls `resolveMerges`; for each grid cell: if it's a covered slot, emit no `<td>`; if it's
an effective anchor, emit `<td colspan={colSpan} rowspan={rowSpan} data-z-slot=…>`; else a plain `<td>`.
`enumerateHosts` binds the rendered (anchor + plain) cells — covered cells have no `<td>`/`data-z-slot`,
so they're not editable, purely as a consequence of not being rendered (their slot content is preserved
and reappears on unmerge). The projected `grid` stays plain `ProjTree[][]` (span-blind); the reading's
span richness lives in `resolveMerges`, which is why it is PUBLIC.

## Gates
- **Resolver units:** each degeneracy pinned against its NOTE — a row/col removed through a merge (still
  rectangular, right span); an overlap (lower-id dissolves, `dissolved-overlap` note, higher stands); a
  deleted anchor (`anchor-promoted` note, first-live-row-major); an all-dead merge (`dropped-empty`
  note). Overlap uses higher-op-id-wins (pin 3, characterization).
- **Merge-convergence differential (`@zettel/fuzz`):** concurrent `mergeCells`/`unmergeCells`/`removeRow`/
  `removeColumn` from ≥2 agents, both rebase orders → `resolveMerges` yields an identical
  `{ merges, covered, notes }` on every replica (the notes converge too — pin 1). Generous `numRuns`.
- **Tiling invariant (`@zettel/fuzz` postcondition, pin 4):** for every resolved layout — every live
  cell appears EXACTLY ONCE (as an effective anchor, a covered cell, or a plain cell); `covered` sets
  are disjoint across merges; NO cell is both covered AND hosted/rendered. (A violation is a DOM
  double-render or a phantom editable cell — the invariant render + enumerateHosts silently rely on.)
- **Render/e2e (real Chromium):** a table with a merge renders one `<td colspan rowspan>` and omits the
  covered cells; a `mergeCells` op merges two cells (they become one spanning `<td>`); `unmergeCells`
  restores the individual cells with their preserved content; a covered cell is not editable;
  `escapes() === 0`.
- **ZERO core changes (grep gate):** the whole diff touches only `packages/island-table`,
  `packages/fuzz`, and the demo — NOTHING in `packages/model|projection|view-dom/src`. `island-gates.sh`
  stays green.

## Success criteria / verdict
Tables support colspan/rowspan; degenerate merges (deleted anchor, concurrent overlap) resolve
deterministically at READ time via a pure, PUBLIC `resolveMerges` whose `notes` make every resolution
observable (nothing silently dropped); concurrent merge/unmerge/row-col edits converge (layout AND
notes), and the resolved layout satisfies the tiling invariant. Shipped ENTIRELY in
`@zettel/island-table` + `@zettel/fuzz` + the demo — **zero core changes**, the first island capability
made real entirely in a userland package (the freeze/extract proof point — a board §11 note and,
eventually, a homepage-grade fact). The verdict confirms read-normalization (not write-back), the
higher-op-id-wins LWW convention, the dissolve-the-loser rule, and names the deferrals (durable
corrections / the silent-drop forward-note; undoable structural ops; nested spans).

## Deferrals
Durable corrections + the `repairs.ts` silent-drop observability fix → own forward-note (spans returns
`[]` from the corrections facet by design). Undoable mergeCells/unmergeCells → the island-op undo-barrier
lift. Nested-table spans → out. No core changes.

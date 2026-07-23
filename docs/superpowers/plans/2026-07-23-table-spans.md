# Table spans / merged cells — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add colspan/rowspan (merged cells) to tables — degeneracies resolved deterministically at READ time via a pure, PUBLIC `resolveMerges` whose `notes` count every resolution — shipped ENTIRELY in `@zettel/island-table` + `@zettel/fuzz` + the demo (zero core changes).

**Architecture:** `merges`/`deletedMerges` join `TableProps` on the same append/tombstone discipline as rows/cols; `mergeCells`/`unmergeCells` are new `TableChange` variants. `resolveMerges(props)` returns `{merges, covered, notes}`, resolving deleted-anchor / concurrent-overlap / insertion-split at read time (higher-op-id-wins LWW; dissolve the loser). `renderTable` recomputes spans from `props` so `@zettel/projection`'s span-blind `IslandNode.grid` is untouched.

**Tech Stack:** TypeScript (ESM, `.js` specifiers), pnpm workspaces, vitest (unit + fast-check fuzz), Playwright, esbuild demo bundles.

## Global Constraints

- **ZERO core changes.** The whole diff touches ONLY `packages/island-table`, `packages/fuzz`, `packages/test-islands` (a re-export line), and the demo (`packages/view-dom/demo/*`, `package.json`/`playwright.config.ts` for the bundle). NOTHING in `packages/model/src`, `packages/projection/src`, `packages/view-dom/src`. A grep gate enforces it; `island-gates.sh` stays green.
- **Read-normalization, never write-back.** Degeneracies resolve in `resolveMerges` (a pure function of `props`); the merges list is never pruned; the projection `corrections` facet stays `[]`. Nothing is silently dropped — every resolution is a `note`.
- **LWW = higher-op-id-wins** (`pidCompare` max), matching ADR 012 — the codebase's single LWW story.
- **Not undoable this slice** (mergeCells/unmergeCells are structural island ops; the island-op undo barrier lift is deferred — same as `addRow`/`removeRow` today).
- **Import specifiers end in `.js`.** Tests: `pnpm -w exec vitest run <path>`; typecheck: `pnpm -w exec tsc -b`; gates: `bash scripts/island-gates.sh`; e2e: `pnpm test:e2e` (kill stale 5599 first).

---

### Task 1: Data model + `mergeCells`/`unmergeCells` ops

**Files:**
- Modify: `packages/island-table/src/index.ts` (`TableProps`, `Merge` type, `TableChange`, `applyTableChange`, op builders, exports)
- Modify: `packages/test-islands/src/index.ts` (re-export `mergeCells`/`unmergeCells` + the new types)
- Test: `packages/island-table/src/spans.test.ts` (create — applyTableChange for merges)

**Interfaces:**
- Produces:
  - `interface Merge { readonly id: PositionId; readonly anchorRow: PositionId; readonly anchorCol: PositionId; readonly rows: readonly PositionId[]; readonly cols: readonly PositionId[] }`
  - `TableProps` gains `readonly merges?: readonly Merge[]; readonly deletedMerges?: readonly PositionId[]`.
  - `TableChange` gains `{ readonly kind:"mergeCells"; readonly id: PositionId; readonly anchorRow: PositionId; readonly anchorCol: PositionId; readonly rows: readonly PositionId[]; readonly cols: readonly PositionId[] }` and `{ readonly kind:"unmergeCells"; readonly id: PositionId }`.
  - `mergeCells(islandId, id, anchorRow, anchorCol, rows, cols, path?): IslandChange` (touches `merges`); `unmergeCells(islandId, id, path?): IslandChange` (touches `deletedMerges`).

- [ ] **Step 1: Failing test** — `spans.test.ts`: `applyTableChange(table, {kind:"mergeCells", …})` appends the merge to `props.merges` (order-agnostic); a second concurrent merge appends both (both present); `applyTableChange(table, {kind:"unmergeCells", id})` adds the id to `props.deletedMerges` (tombstone; the merge stays in `merges`). Run `pnpm -w exec vitest run packages/island-table/src/spans.test.ts` → FAIL.
- [ ] **Step 2:** Add `Merge` + the `TableProps`/`TableChange` fields + the two `applyTableChange` cases (`mergeCells` → `{...p, merges:[...(p.merges??[]), merge]}`; `unmergeCells` → `{...p, deletedMerges: addDead(p.deletedMerges, id)}`, reusing the existing `addDead`) + the two op builders (mirror `addRow`) + exports (`mergeCells`, `unmergeCells`, `type Merge`). Re-export `mergeCells`/`unmergeCells`/`Merge` from `test-islands/src/index.ts`.
- [ ] **Step 3:** Green + `pnpm -w exec tsc -b` + `bash scripts/island-gates.sh` (exit 0). Commit: `feat(island-table): mergeCells/unmergeCells ops + merges/deletedMerges props (append/tombstone, convergent)`.

---

### Task 2: `resolveMerges` — the read-time resolver (PUBLIC, `{merges, covered, notes}`)

**Files:**
- Modify: `packages/island-table/src/index.ts` (add `resolveMerges` + the `EffectiveMerge`/`ResolveNote` types + exports)
- Test: `packages/island-table/src/spans.test.ts` (append resolver units)

**Interfaces:**
- Produces (all PUBLIC):
  - `interface EffectiveMerge { readonly id: PositionId; readonly anchorRow: PositionId; readonly anchorCol: PositionId; readonly rowSpan: number; readonly colSpan: number }`
  - `type ResolveNote = { readonly kind:"dropped-empty"; readonly mergeId: PositionId } | { readonly kind:"dissolved-split"; readonly mergeId: PositionId } | { readonly kind:"dissolved-overlap"; readonly loserId: PositionId; readonly winnerId: PositionId } | { readonly kind:"anchor-promoted"; readonly mergeId: PositionId; readonly fromRow: PositionId; readonly fromCol: PositionId; readonly toRow: PositionId; readonly toCol: PositionId }`
  - `resolveMerges(props: TableProps): { readonly merges: readonly EffectiveMerge[]; readonly covered: ReadonlySet<SlotId>; readonly notes: readonly ResolveNote[] }`

**The algorithm (deterministic, total — implement exactly):**
Let `liveRows = liveIds(rowIds, deletedRows)`, `liveCols = liveIds(colIds, deletedCols)` (ordered), with `rowIndex`/`colIndex` = position in the live list.
1. **Filter + empty:** for each merge NOT in `deletedMerges`: `lr = merge.rows filtered to liveRows (in liveRows order)`, `lc = merge.cols filtered to liveCols`. If `lr` or `lc` empty → drop, `note dropped-empty`.
2. **Contiguity (insertion-split):** a merge's live covered region must be a CONTIGUOUS live rectangle. Compute `rowIdxs = lr.map(rowIndex)`, `colIdxs = lc.map(colIndex)`. If `rowIdxs` is not `[min..max]` contiguous (a live row exists between merge rows but isn't covered — a concurrent insertion split it) OR `colIdxs` not contiguous → dissolve, `note dissolved-split`. (Removal keeps contiguity — the live grid closes up — so only insertion-inside triggers this.)
3. **Overlap (LWW, dissolve loser):** sort the surviving (contiguous) merges by `pidCompare(id)` DESCENDING; greedily ACCEPT a merge iff its live rectangle (`[minRowIdx..maxRowIdx] × [minColIdx..maxColIdx]`) is disjoint from every already-accepted rectangle; else DISSOLVE it, `note dissolved-overlap { loserId, winnerId: <the accepted merge whose rectangle it intersects> }`. (Descending-id greedy = higher-op-id-wins, deterministic, total.)
4. **Anchor:** for each accepted merge, if `(anchorRow, anchorCol)` is dead (not in liveRows/liveCols), promote the first live covered cell in ROW-MAJOR order (`lr[0], lc[0]` … first present) as the effective anchor → `note anchor-promoted { from, to }`.
Emit `EffectiveMerge { id, anchorRow: eff, anchorCol: eff, rowSpan: lr.length, colSpan: lc.length }`; add every covered cell (the rectangle MINUS the anchor) to `covered` (as `cellKey`). Notes in a deterministic order (process merges in a fixed order).

- [ ] **Step 1: Failing resolver units** — one per rule, EACH asserting the note:
  - a clean 2×1 merge → one EffectiveMerge (colSpan 2), covered = the non-anchor cell, notes empty.
  - **row removed through a merge** (3-row merge, middle row removed) → still one merge, rowSpan 2, contiguous (live grid closed up), no dissolve note.
  - **insertion-split** (merge over row0+row2; a live row1 inserted between that ISN'T in the merge) → `dissolved-split` note, merge gone, cells plain.
  - **overlap** (two merges sharing a cell; ids A<B) → B stands, A `dissolved-overlap {loserId:A, winnerId:B}`.
  - **deleted anchor** (merge whose anchor row is removed, other covered cells live) → `anchor-promoted` note, effective anchor = first live covered cell.
  - **all-dead merge** (whole covered region removed) → `dropped-empty` note.
  Run → FAIL.
- [ ] **Step 2:** Implement `resolveMerges` exactly per the algorithm; export it + the types.
- [ ] **Step 3:** Green + tsc + gates. Commit: `feat(island-table): resolveMerges — read-time span resolution (filter/dissolve-split/dissolve-overlap-by-LWW/anchor-promote), all counted in notes; PUBLIC reading API`.

---

### Task 3: Span-aware render + binding

**Files:**
- Modify: `packages/island-table/src/index.ts` (`renderTable` + `enumerateTableHosts`)
- Test: `packages/island-table/src/spans.test.ts` (append render units — jsdom)

**Interfaces:**
- Produces: `renderTable` emits, per grid cell: NO `<td>` if the cell is in `covered`; `<td colspan rowspan data-z-slot>` at an effective anchor; a plain `<td data-z-slot>` otherwise. `enumerateHosts` naturally binds only rendered (anchor + plain) cells.

- [ ] **Step 1: Failing render units** (jsdom): a table with a 1×2 merge renders exactly ONE `<td colspan="2">` in that row (the covered cell omitted); a table with a 2×1 merge renders `<td rowspan="2">` and the covered cell's row lacks that `<td>`; `enumerateHosts` returns a host for the anchor but NONE for a covered cell (the covered slot content is preserved in `slots` but not rendered). Run → FAIL.
- [ ] **Step 2:** In `renderTable`, call `resolveMerges(node.props)`; build an anchor→EffectiveMerge map (by `cellKey`) and the `covered` set. Per row, per col: skip if `covered.has(cellKey)`; if an anchor, set `colspan`/`rowspan` (omit the attribute when span is 1); else plain. `data-z-slot`/`data-z-island` + throwaway OffsetMap unchanged. `enumerateTableHosts` is unchanged if it reads the rendered `[data-z-slot]` elements (covered cells emit none) — confirm it does; if it enumerates from props independently, gate it on `!covered.has(...)`.
- [ ] **Step 3:** Green + full `pnpm -w exec vitest run packages/island-table/src` + `pnpm -w exec vitest run packages/view-dom/src` (the existing non-span table render tests stay green — a table with NO merges resolves to zero effective merges and renders identically) + tsc + gates. Commit: `feat(island-table): span-aware renderTable (colspan/rowspan, covered cells omitted) + binding respects covered cells`.

---

### Task 4: Fuzz — merge convergence differential + the tiling invariant

**Files:**
- Modify: `packages/fuzz/src/arbitraries.ts` (add `mergeCells`/`unmergeCells` to the concurrent table-op arbitraries)
- Create: `packages/fuzz/src/table-spans-differential.test.ts`

**Interfaces:**
- Consumes: `mergeCells`/`unmergeCells`/`addRow`/`removeRow`/…/`resolveMerges`/`tableIsland`/`cellKey` from `@zettel/test-islands`; `apply`/`rebase`/`tx` from `@zettel/model`; the existing base-table arbitrary.

- [ ] **Step 1: Write the differential** (`vi.setConfig({ testTimeout: 30_000 })`):
  - **Convergence:** build a base table (with a couple of seeded merges + a few rows/cols), a concurrent pair of transactions from agents a/b each drawn from `{mergeCells, unmergeCells, addRow, addColumn, removeRow, removeColumn}` (ids spaced per-agent), applied+rebased BOTH orders. Assert `resolveMerges(finalProps)` yields an identical `{merges, covered, notes}` for both orders (serialize `merges` sorted by id, `covered` sorted, `notes` — via a stable stringify). The NOTES converge too (pin 1 — they're part of the deterministic reading).
  - **Tiling invariant (postcondition, pin 4):** for EVERY resolved layout in the corpus — classify each live cell (from `liveRows × liveCols`) as anchor / covered / plain via the resolver output; assert every live cell is classified EXACTLY ONCE (anchor rectangles' covered sets are pairwise disjoint; no cell is both an effective anchor and covered; no covered cell is also rendered as plain). A violation is a DOM double-render / phantom editable cell.
  - Prove non-vacuity: temporarily break rule 3 (accept overlapping merges) and confirm the tiling invariant FAILS; revert. Record it.
- [ ] **Step 2:** Green (generous `numRuns`) + tsc. Commit: `test(fuzz): table-spans merge convergence (layout + notes) + the tiling invariant (every live cell classified once)`.

---

### Task 5: Demo + real-Chromium e2e

**Files:**
- Modify: `packages/view-dom/demo/table.ts` (seed a merge) OR create `packages/view-dom/demo/spans.html`/`.ts` (a separate page if adding a merge perturbs `table.e2e.ts`); `packages/view-dom/e2e/*` (e2e)
- Modify (if a new page): root `package.json` (`demo:build:*`), `playwright.config.ts`

- [ ] **Step 1:** Seed a table with one merged cell (the demo registers `@zettel/island-table` already; add a `mergeCells` to the seed props, or apply a `mergeCells` op). If adding it to `table.html` breaks `table.e2e.ts`'s existing assertions, use a SEPARATE `spans.html` page (the showDeleted/table lesson) + build wiring. Rebuild the bundle.
- [ ] **Step 2: e2e (real Chromium):** the merged cell renders as one `<td colspan|rowspan>` spanning its region (the covered cell absent); a `mergeCells` (via a demo control or `__apply`) merges two adjacent cells into one spanning `<td>`; an `unmergeCells` restores the two cells WITH their preserved content; a covered cell is not editable (no host); `escapes() === 0`.
- [ ] **Step 3:** Full e2e green (`lsof -ti:5599 | xargs kill 2>/dev/null; sleep 1; pnpm test:e2e`). Commit: `feat(demo): merged-cell table demo + real-Chromium e2e (colspan/rowspan render, merge/unmerge, covered not editable)`.

---

### Task 6: Verdict

**Files:** Create: `docs/table-spans-verdict.md`

- [ ] **Step 1:** Real numbers — `pnpm -w exec vitest run && pnpm -w exec tsc -b && bash scripts/island-gates.sh` + the ZERO-core grep (`git diff --stat main..HEAD -- packages/model/src packages/projection/src packages/view-dom/src` shows only the demo dir, nothing in `src`) + `pnpm test:e2e`.
- [ ] **Step 2:** Write `docs/table-spans-verdict.md` (house style, real numbers): colspan/rowspan via `resolveMerges` (read-normalization, not write-back — the doctrinal point); the four resolution rules each observable via `notes`; higher-op-id-wins LWW + dissolve-the-loser; convergence (layout AND notes) + the tiling invariant proven by fuzz; and the headline — **the first island capability shipped ENTIRELY in a userland package (`@zettel/island-table`), zero core changes** (the freeze/extract proof point made real; a §11 board note). `resolveMerges` documented as the type's PUBLIC reading API. Name the deferrals (durable corrections / the `repairs.ts` silent-drop forward-note — spans returns `[]` by design; undoable structural ops; nested spans).
- [ ] **Step 3:** Commit: `docs(table-spans): verdict — colspan/rowspan via read-time resolveMerges; convergent + tiling-invariant; zero core changes (first userland island capability)`.

---

## Self-Review (completed during planning)

**Spec coverage:** data model + ops → Task 1; `resolveMerges` (the 4 rules, all counted in `notes`, PUBLIC) → Task 2; span-aware render + binding respecting `covered` → Task 3; convergence differential (layout + notes) + tiling invariant → Task 4; demo + e2e → Task 5; verdict (zero-core proof point) → Task 6. The five pins: notes (Task 2 + asserted-converging in Task 4); dissolve-the-loser (Task 2 rule 3); higher-op-id LWW (Task 2 rule 3 + constraint); tiling invariant (Task 4); public `resolveMerges` (Task 2 exports). ✓

**Placeholder scan:** the `Merge`/`EffectiveMerge`/`ResolveNote` types, the `resolveMerges` algorithm (4 rules), and each test's load-bearing assertion (incl. the note-kind per degeneracy + the non-vacuity break) are concrete. The render facet change is specified against the real `renderTable`/`enumerateTableHosts` (Task 3 confirms the enumerate reads rendered `[data-z-slot]`).

**Type consistency:** `resolveMerges(props) → {merges, covered, notes}` spelled identically across Tasks 2/3/4; `EffectiveMerge.rowSpan/colSpan`, `covered: ReadonlySet<SlotId>` (via `cellKey`), the four `ResolveNote.kind`s (`dropped-empty`/`dissolved-split`/`dissolved-overlap`/`anchor-promoted`) consistent. `mergeCells`/`unmergeCells` op-builder signatures mirror `addRow`.

**Risk notes:** Task 2 (`resolveMerges`) is the algorithm-heavy crux — the contiguity rule (insertion-split → dissolve; removal stays contiguous) and the descending-id greedy overlap are the subtle parts. Task 4's tiling invariant is the safety net (a resolver bug → a fuzz counterexample). Zero-core is enforced by grep every task; the render change (Task 3) is the only one touching a file also used by non-span tables — gated on those staying green (no merges → zero effective merges → identical render).

# Islands Step 2d (the table is slots) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A table's rows and columns are two slots of block markers, changed by ordinary path splices and read with `ctx.blocks`; the table package has no reducer, no inverse, no liveness registers and no projection code, and registers nothing.

**Architecture:** A table island has `props: {}` and slots `rows`, `columns` (one block marker per row or column, in order) and one slot per written cell keyed `row|column`. Adding a row is a splice that inserts a marker into the `rows` slot after an anchor id; removing one deletes that marker. Core's splice rule orders concurrent inserts, core's liveness register decides remove against revive, and core's splice inverse is undo. The view asks `ctx.blocks("rows")` and `ctx.blocks("columns")` and declares one `ctx.slot` per pair. Paste and "insert table" build the new shape in place. The record format version goes up so older records are refused.

**Tech Stack:** TypeScript monorepo (`packages/*`), vitest, jsdom.

**Spec:** `docs/superpowers/specs/2026-11-28-islands-as-data-design.md` — "Table", "Views", "Step 2 corrected against the code", "Step 2c as built" (the later wins). Inventory, sections 5, 7, 8, 11 (line numbers predate four merged slices; find sites by symbol): `/Users/juliankrispel/projects/zettel/.superpowers/sdd/2026-11-30-islands-step-2a-cleanup-and-merges-out/step2-inventory.md`.

## Global Constraints

- Work on branch `islands-step-2d`. Never commit on `main`. Never push.
- Never run any `pnpm` command.
- Shell: one plain command per call. No `cd` prefix, no `;`, `&&` or pipes, no `node -e`.
- No scripted edits over source (`sed`, `perl`, codemods). Every change is an Edit or Write call. `git rm <path>` may delete a whole tracked file.
- Stage by explicit path. Never `git add -A`, `git add .` or `git add -u`. Check `git diff --cached --stat` before each commit. Leave the untracked `.claude/` directory alone.
- Every commit message ends with the line `Claude-Session: https://claude.ai/code/session_01JSx8iy38p9iJUAGpNdaAzW`.
- Typecheck: `node scripts/typecheck-all.mjs` must print `typecheck-all: clean`. It covers `src` only; demos and e2e are edited by reading and Playwright is never run.
- Suite: `node scripts/with-fresh-tmpdir.mjs npx vitest run` (one file: the same command plus the path). Baseline at `becb4e6`: 255 files, 1980 passed, 6 skipped, 0 failed.
- Each task ends with typecheck clean and 0 failed. The report derives the new totals from the previous ones by naming each added, deleted and rewritten test. A file that reports `(0 test)` is a failure.
- Not in this plan, do not touch: `op: "island"` and `IslandChange` as mechanisms, the two registries as mechanisms, the undo barrier, the file card and the test probe island (both still use `op: "island"`), the `doc` argument of `render`/`renderInert`/`reconcile`, the `registerBuiltinIslands` option, `packages/view-dom/src/mount.ts` except where a line names the table's old shape (list every line changed there), the figure.
- No compatibility with the old table shape anywhere: no reader of `props.rowIds`, no "legacy" branch. A record in the old format is refused by the format version (Task 2).
- What a user sees and can do with a table does not change: typing in a cell never rebuilds the table; the first focus of an unwritten cell seeds it; "insert table" gives a 3 × 3 table with the caret in the first cell in ONE undo unit; paste of an HTML table; undo and redo of a row or column change redraws the table and rebinds its cells; a figure nested in a cell is drawn.
- Delete what the change makes dead in the same task, including tests whose subject is deleted code (the reducer, the inverse, the liveness registers, `propsIds` of table changes). For each deleted test, name the fact it pinned and where that fact is pinned now (a core test by name), or say the fact no longer exists. No "removed" notes in code. Less code is better. Cite tests by name in reports, never by line.
- Every test that shows a rule holds is also shown red once (say how it was broken, restore).

## Interfaces (the whole public surface of `@zettel/island-table` after this plan)

```ts
export const cellKey: (rowId: PositionId, colId: PositionId) => SlotId;          // unchanged: `${peer:counter}|${peer:counter}`
export const tableIsland: (
  id: PositionId, rowIds: readonly PositionId[], colIds: readonly PositionId[],
  cells?: Readonly<Record<SlotId, Doc>>,
) => IslandRun;   // props: {}; slots: { rows: <one "paragraph" marker per row id>, columns: <same>, ...cells }
export const addRow:       (islandId: PositionId, id: PositionId, after: PositionId | "start", path?: Path) => Splice;
export const addColumn:    (islandId: PositionId, id: PositionId, after: PositionId | "start", path?: Path) => Splice;
export const removeRow:    (islandId: PositionId, id: PositionId, livenessId: PositionId, path?: Path) => Splice;
export const removeColumn: (islandId: PositionId, id: PositionId, livenessId: PositionId, path?: Path) => Splice;
export const tableView: IslandView;
```

- `addRow` is `{ op: "splice", deleteIds: [], insert: { after: after === "start" ? "doc-start" : after, content: [marker(id, "paragraph")] }, path: [...(path ?? []), { islandId, slotId: "rows" }] }`; `addColumn` the same into `"columns"`. `removeRow` is `{ op: "splice", deleteIds: [id], livenessId, path: <the same path> }`. They read no document.
- Everything else the package exports today is deleted: `TableProps`, `LivenessEntry`, `TableChange`, `applyTableChange`, `invertTableChange`, `reviveRow`, `reviveColumn`, `pidKey`, `liveRowIds`, `liveColIds`, `isRowDead`, `isColDead`, `cellAt`, `tableCells`, `registerTableIsland`, and the projection facet. A caller that wants the live rows of a table run uses `liveBlockIds(run.slots.rows)` from `@zettel/model`. If a test genuinely needs revive, it builds the splice (`reviveIds`) inline.
- Slot keys `rows` and `columns` cannot collide with a cell key (a cell key contains `|`).
- Row and column markers are type `"paragraph"`, a literal: nothing reads the type, and the slot is never drawn or edited. (Controller's call. The spec says "the schema's text block type"; threading a schema into four doc-free functions costs more than it buys. Under a schema with no `paragraph` block the `rows` slot holds blocks of an unknown type, which the readers keep; Task 1 pins that such a table still draws.)
- `ctx.blocks` answers `[]` for a node with no recorded slot documents (a hand-built node). Both readers record every island node they emit, so a table that draws no rows under a mount means a node was copied on the way to the renderer; Task 1 pins that this does not happen.

## Review Focus

1. Two peers add a row after the same row concurrently, in both delivery orders: both tables show the same row order. One removes a row while the other adds a row after it: the added row is shown and placed deterministically. One removes while the other revives (undo of a remove): both agree.
2. Undo, through the mounted editor, of: add row, add column, remove row, remove column, and "insert table". Each is one undo unit and the DOM matches the document after undo and after redo, with cells still editable.
3. A row is removed: its cells stay stored; nothing draws them; typing in a neighbouring cell works; reviving the row (undo) shows its old cell text again.
4. An `after` anchor that is not in the `rows` slot (a row id from another table, or never seen): the splice is refused as core refuses any splice with an unknown anchor, nothing throws, the table is unchanged. (The old code appended instead; this is a decided change.)
5. Text or a nested block written into the `rows` or `columns` slot by a peer: the table draws the same rows and columns; nothing throws.
6. The last live row (or column) is removed, then a row is added at `"start"`: the table draws zero rows, then one; cells written under the old rows are not shown.
7. A mounted table still draws all its rows with decorations supplied, with the mount's visible-block filter active, and with word alignment on (whichever of these the mount exposes as options: read `mount.ts` for `visibleTree`, `wordAlignedTree`, decorations) — the transforms between the reader and the renderer must hand on the SAME island node object.

---

### Task 1: The table is slots

One change across the repository, because the table's shape is read and built in several packages and the type checker covers them together. Work in this order and run the named package's tests before moving on; the full suite only has to be green at the end.

`tableIsland`, `addRow`, `addColumn`, `removeRow`, `removeColumn` and `cellKey` keep their argument lists, so most files that only build or change a table compile untouched and need attention only where they READ the table (`props.rowIds`, `liveRowIds`, `tableCells`, `cellAt`, `TableChange` literals, `reviveRow`) or register it. The files holding a deleted name today (count of hits): model tests `serialize-gates` 24, `history.island` 17, `island-invert` 12, `islands` 10, `path-invert` 6, `transaction` 6, `island-registry` 3, `ops` 3; table package tests `liveness` 24, `clock` 8, `older-records` 3; fuzz `bench/projection-bench.ts` 11, `allocator-props-ids.test` 9, `table-liveness-convergence.test` 9, `arbitraries.ts` 8, `island-undo-liveness-differential.test` 8, `island-undo-walk.test` 8, `conformance.ts` 3, `properties.ts` 3, and five more with 1 or 2; editor `editor.islands.test` 8, `block-insertion.test` 5; view-dom `mount.paste.test` 8, `reconcile.test` 5, `clipboard-html.ts` 4, `mount.composition.test` 4, `mount.selection-offsets.test` 4, and about ten more with 2 or 3.

Commit as you go: a `WIP:` commit after each numbered step is welcome (same trailer line), so an interrupted run leaves a tree someone can resume. The step-8 commit is the last one; do not squash.

**Files (find the rest by symbol; `git grep -l "@zettel/island-table\|tableIsland\|rowIds\|colIds"` lists about sixty):**
- Rewrite: `packages/island-table/src/index.ts`
- Modify: `packages/view-dom/src/clipboard-html.ts` (`table()`), `packages/editor/src/block-insertion.ts`, `packages/editor/src/editor.ts` (the `registerTableIsland` call), `packages/test-islands/src/index.ts`, `packages/fuzz/src/arbitraries.ts`, `packages/fuzz/src/properties.ts`, `packages/fuzz/src/sample-corrections.ts`, `packages/fuzz/src/bench/projection-bench.ts`, `packages/editor-core/src/txn-loop.ts` (comments naming the table's props; `propsIds` itself stays for the islands that still carry ids in props), `packages/view-dom/demo/table.ts`
- Test: `packages/island-table/src/table.test.ts` (new; replaces `clock.test.ts`, `liveness.test.ts`), and every test that builds or changes a table

- [ ] **Step 1: Write the table package's tests first** (`table.test.ts`; apply ops with the model's `apply`/`applyOp`, read rows with `liveBlockIds(run.slots.rows)`; draw with `render`/`mount` and `tableView` where a DOM is asserted):
  - `tableIsland builds rows and columns as slots and stores nothing in props` (`props` deep-equals `{}`; `liveBlockIds` of each slot equals the ids given; cells present under `cellKey`).
  - `addRow, addColumn, removeRow and removeColumn are path splices that read no document` (each deep-equals the literal in "Interfaces", with and without an outer `path`).
  - Review Focus 1, three tests, each in both delivery orders, each asserting the two documents' live row ids are equal AND what they are.
  - Review Focus 3 at model level: cells of a removed row are still in `slots`; after the inverse of the remove (through `invert`), the row is live again.
  - Review Focus 4: `an unknown anchor refuses the insert` (read how core reports a refused splice — a skip — and assert that and an unchanged row list).
  - Review Focus 5: `text and nested blocks in the rows slot do not change the table`.
  - `the view draws live rows × live columns, one region per pair, in order` (a 2 × 3 table: 2 `tr`, 3 `td` each, `data-z-slot` equal to `<islandZid>|<cellKey>`; after `removeRow` and a reconcile: 1 `tr`).
  - `an unwritten cell is an empty region without a mount and holds one block under a mount`.
  - Review Focus 6: `removing the last row then adding one at start`.
  - Review Focus 7, in `packages/view-dom/src/mount.table.test.ts`: `a mounted table draws its rows with decorations and the mount's tree transforms on`; prove it red by copying the island node in one transform (`{ ...node }`), then restore.
  - `a table under a schema with no paragraph block still draws its rows and columns`.
  - `the table registers nothing`: with no register call made for it, a table is projected (its `rows`, `columns` and cell slots under their keys) and an `addRow` applies.
- [ ] **Step 2: Run; record red.**
- [ ] **Step 3: Rewrite the package** to exactly "Interfaces". The view: `const rows = ctx.blocks("rows"), cols = ctx.blocks("columns")`, one `tr` per row, one `td` per pair with `data-z-table-cell` as today and `ctx.slot(cellKey(row, col), td)`. Target: the file is under 90 lines including comments (it is 303 today); report the count.
- [ ] **Step 4: Update the producers in core.** `clipboard-html.ts` `table()` builds the new shape by hand (it cannot import the table package): `props: {}`, `rows` and `columns` slot documents of `"paragraph"` markers, cells as today. `block-insertion.ts` keeps calling `tableIsland` and seeds the first cell as today. `editor.ts` and `test-islands` drop `registerTableIsland`. Mount tests "dispatch(addColumn(...)) is one undo unit: undo() redraws the table without the column and rebinds its cells" and the paste tests keep their facts.
- [ ] **Step 5: Update fuzz, the benchmark and the demo.** Generators build tables with `tableIsland` and change them with the four functions (a generated "revive" becomes an inline `reviveIds` splice into the slot, or is dropped if the generator only existed to drive the table's own register: say which). `properties.ts` reads live rows through `liveBlockIds`. Delete fuzz tests whose subject is the table's reducer, inverse or registers (candidates: `table-liveness-convergence.test.ts`, `island-undo-liveness-differential.test.ts`, the table rows of `allocator-props-ids.test.ts`, `invert-domain-equivalence.test.ts` cases); for each, the report names the core test that pins the equivalent fact for splices, or adds one to `table.test.ts` if none exists.
- [ ] **Step 6: Update every remaining test** that builds or changes a table (model, projection, view-dom, editor). A model or projection test that used the table only as "an island with a registered facet" switches to the probe island from `@zettel/test-islands` or keeps the table as an unregistered island, whichever keeps its fact; say which per file.
- [ ] **Step 7: Sweep.** `git grep` for `rowIds`, `colIds`, `rowLiveness`, `colLiveness`, `deletedRows`, `deletedCols`, `TableChange`, `applyTableChange`, `invertTableChange`, `registerTableIsland`, `setRowLiveness`, `setColLiveness`, `liveRowIds`, `liveColIds`, `tableCells`, `cellAt` across `packages` and `scripts`: no hit outside this plan's own allowed sites (local variable names in `clipboard-html.ts` and `block-insertion.ts`, `scripts/island-gates.sh`, which the last slice deletes). Comments that describe the table's reducer or registers are corrected or cut, including the long header of the table package and `packages/view-dom/src/index.ts`.
- [ ] **Step 8: Typecheck, full suite, commit.** Report: `wc -l packages/island-table/src/index.ts` before and after; `git diff --numstat` for non-test source; every deleted test with where its fact lives now. Subject: `The table is slots: rows and columns are blocks, changed by splices`

---

### Task 2: Older records are refused; leftovers

**Files:**
- Modify: `packages/model/src/serialize.ts` (`FORMAT_VERSION`), tests and fixtures that hold a serialized record at the old version, `packages/island-table/src/older-records.test.ts` (rewritten or deleted)
- Test: `packages/model/src/serialize.test.ts`

- [ ] **Step 1: Failing test** `a record written at format version 1 is refused` — `deserialize` of a canonical version-1 body throws `unsupported doc format version 1 (expected 2)`; and `a table round-trips at version 2 with its rows, columns and cells`.
- [ ] **Step 2: Run; record red.**
- [ ] **Step 3: `FORMAT_VERSION = 2`.** Every stored fixture, snapshot or literal at version 1 in tests, demos and scripts is updated or regenerated by hand; list each. `older-records.test.ts` pinned "a merge change from an older peer is a no-op": the table has no reducer now, so say what an `op: "island"` addressed to a table does today (skipped as an unregistered type) and pin THAT in `table.test.ts` in one test; delete the old file.
- [ ] **Step 4: A count, not a duration.** In `packages/view-dom/src/mount.table.test.ts`: `typing in a cell reads the rows and columns slots zero times` — a mounted 20 × 5 table whose `rows` and `columns` slot documents are built on a counting store (the pattern is in `ctx-blocks.test.ts`); start counting only AFTER the first draw (the reader walks every slot once); ten text inserts into one cell; expect 0 reads of either. A cell edit keeps the `rows` and `columns` document objects, so the counting stores survive. Prove it red by removing the document-identity skip in `render.ts`. (A splice into `rows` replaces that document and loses the counting store, so there is no "adding a row reads once" count; `table.test.ts` already asserts that adding a row rebuilds the table.)
- [ ] **Step 4b: What still drives `op: "island"`.** With the table and the figure gone from it, list in the report every test and fuzz property that still applies, inverts or generates an `op: "island"` (the probe island, the file card), by name. The last slice deletes the mechanism and needs this list.
- [ ] **Step 5: Typecheck, full suite, commit.** Subject: `Records before the table-as-slots format are refused`

---

After Task 2: whole-branch review, then the branch report and the merge question to Julian. Do not merge or push without his answer.

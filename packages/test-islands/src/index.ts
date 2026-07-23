// Tests-only. Re-exports the table reference module's registration + constructors so
// UPSTREAM core tests (model/projection/fuzz) don't import @zettel/view-dom directly. The
// model→test-islands→view-dom(table)→model cycle is a DEV/TEST-graph cycle only (core prod
// deps stay acyclic; resolution is source-based via main:src) — pnpm + vitest tolerate it.
//
// It imports the DOM-free reference module (islands/table.ts) via a RELATIVE path rather
// than the @zettel/view-dom package ENTRY on purpose: the entry re-exports mount/render
// (DOM-typed source), which — pulled into a DOM-less upstream tsc program (model/projection/
// fuzz) via source resolution — errors on HTMLElement/window. table.ts imports only
// @zettel/model, so pulling just it keeps `tsc -b` green. This is the spec's sanctioned
// "relative cross-package import, tests-only" fallback, confined to this single file.
export {
  registerTableIsland as registerBuiltinIslandsForTest,
  tableIsland, addRow, addColumn, removeRow, removeColumn,
  cellKey, liveRowIds, liveColIds, cellAt, tableCells,
  type TableChange, type TableProps,
} from "../../view-dom/src/islands/table.js";

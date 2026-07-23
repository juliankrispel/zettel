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
import { registerTableIsland } from "../../view-dom/src/islands/table.js";
import { registerFigureIsland } from "../../view-dom/src/islands/figure.js";

// Registers BOTH built-in island types (table + figure) for upstream core tests. Idempotent
// (each defineIsland* is a map set), so a test's setup gets every built-in type in one call.
export const registerBuiltinIslandsForTest = (): void => {
  registerTableIsland();
  registerFigureIsland();
};

export {
  tableIsland, addRow, addColumn, removeRow, removeColumn,
  cellKey, liveRowIds, liveColIds, cellAt, tableCells,
  type TableChange, type TableProps,
} from "../../view-dom/src/islands/table.js";
export { figureIsland } from "../../view-dom/src/islands/figure.js";

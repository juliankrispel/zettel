// Tests-only. Re-exports the built-in island packages' registration + constructors so
// UPSTREAM core tests (model/projection/fuzz) don't import @zettel/view-dom directly. The
// model→test-islands→island-table→view-dom→model chain is a DEV/TEST-graph cycle only (core
// prod deps stay acyclic; resolution is source-based via main:src) — pnpm + vitest tolerate it.
//
// It imports the island packages via their PACKAGE ENTRY (@zettel/island-table /
// @zettel/island-figure), NOT the @zettel/view-dom barrel: the barrel
// re-exports mount/render (DOM-typed source), which — pulled into a DOM-less upstream tsc
// program (model/projection/fuzz) via source resolution — would error on HTMLElement/window.
// Each island package's entry imports only the @zettel/model / @zettel/projection seams + the
// @zettel/view-dom/island-view subpath (which surfaces the view seam WITHOUT mount/render),
// and carries its own `/// <reference lib="dom" />`, so pulling just it keeps `tsc -b` green
// across the DOM-less upstream programs.
import { registerTableIsland, tableView } from "@zettel/island-table";
import { registerFigureIsland, registerFileIsland, figureView, fileView, figureDefinition } from "@zettel/island-figure";
import { createSchema, defaultDefinitions } from "@zettel/model";
import type { IslandViews } from "@zettel/view-dom/island-view";
import { registerProbeIsland } from "./probe-island.js";

// The default vocabulary plus the figure's definition, for tests that read an island's attributes.
export const testSchema = createSchema({ name: "test", version: 1, textBlock: "paragraph", use: [defaultDefinitions, figureDefinition] });

// The three built-in views, keyed by island type, for a test to pass as `views`.
export const builtinViewsForTest: IslandViews = { table: tableView, figure: figureView, file: fileView };

// Registers every built-in island type plus the test probe for upstream core tests.
// Idempotent (each defineIsland* is a map set), so a test's setup gets every type in one call.
export const registerBuiltinIslandsForTest = (): void => {
  registerTableIsland();
  registerFigureIsland();
  registerFileIsland();
  registerProbeIsland();
};

export {
  tableIsland, addRow, addColumn, removeRow, removeColumn, reviveRow, reviveColumn,
  cellKey, liveRowIds, liveColIds, isRowDead, isColDead, pidKey, cellAt, tableCells,
  type TableChange, type TableProps, type LivenessEntry,
} from "@zettel/island-table";
export { figureIsland } from "@zettel/island-figure";
export { PROBE_TYPE, probeIsland, setFlag, registerProbeIsland, type ProbeProps } from "./probe-island.js";

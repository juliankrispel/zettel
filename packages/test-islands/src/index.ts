// Tests-only. Re-exports the built-in island packages' registration + constructors so
// UPSTREAM core tests (model/projection/fuzz) don't import @zettel/view-dom directly. The
// model→test-islands→island-table→view-dom→model chain is a DEV/TEST-graph cycle only (core
// prod deps stay acyclic; resolution is source-based via main:src) — pnpm + vitest tolerate it.
//
// It imports the island packages via their PACKAGE ENTRY (@zettel/island-table /
// @zettel/island-figure / @zettel/island-comment), NOT the @zettel/view-dom barrel: the barrel
// re-exports mount/render (DOM-typed source), which — pulled into a DOM-less upstream tsc
// program (model/projection/fuzz) via source resolution — would error on HTMLElement/window.
// Each island package's entry imports only the @zettel/model / @zettel/projection seams + the
// @zettel/view-dom/island-registry subpath (which surfaces the view seam WITHOUT mount/render),
// and carries its own `/// <reference lib="dom" />`, so pulling just it keeps `tsc -b` green
// across the DOM-less upstream programs. `@zettel/island-comment` joins table/figure here
// (island-op-undo-barrier Task 4) so upstream tests can build a doc mixing a table island AND
// a comment-thread island in one place — the composite group-undo gate's whole point.
import { registerTableIsland } from "@zettel/island-table";
import { registerFigureIsland, registerFileIsland } from "@zettel/island-figure";
import { registerCommentIsland } from "@zettel/island-comment";
import { registerProbeIsland } from "./probe-island.js";

// Registers every built-in island type plus the test probe for upstream core tests.
// Idempotent (each defineIsland* is a map set), so a test's setup gets every type in one call.
export const registerBuiltinIslandsForTest = (): void => {
  registerTableIsland();
  registerFigureIsland();
  registerFileIsland();
  registerCommentIsland();
  registerProbeIsland();
};

export {
  tableIsland, addRow, addColumn, removeRow, removeColumn, reviveRow, reviveColumn,
  mergeCells, unmergeCells, reviveMerge, resolveMerges,
  cellKey, liveRowIds, liveColIds, isRowDead, isColDead, isMergeDead, pidKey, cellAt, tableCells,
  type TableChange, type TableProps, type Merge, type EffectiveMerge, type ResolveNote, type LivenessEntry,
} from "@zettel/island-table";
export { figureIsland } from "@zettel/island-figure";
export { PROBE_TYPE, probeIsland, setFlag, registerProbeIsland, type ProbeProps } from "./probe-island.js";
export { commentThreadIsland, setResolved, registerCommentIsland, type CommentProps, type CommentChange } from "@zettel/island-comment";

// Tests-only. Re-exports the built-in island packages' islands and constructors so
// UPSTREAM core tests (model/projection/fuzz) don't import @zettel/view-dom directly. The
// model→test-islands→island-table→view-dom→model chain is a DEV/TEST-graph cycle only (core
// prod deps stay acyclic; resolution is source-based via main:src) — pnpm + vitest tolerate it.
//
// It imports the island packages via their PACKAGE ENTRY (@zettel/island-table /
// @zettel/island-figure), NOT the @zettel/view-dom barrel: the barrel
// re-exports mount/render (DOM-typed source), which — pulled into a DOM-less upstream tsc
// program (model/projection/fuzz) via source resolution — would error on HTMLElement/window.
// Each island package's entry imports only the @zettel/model seam (the figure also @zettel/projection) + the
// @zettel/view-dom/island-view subpath (which surfaces the view seam WITHOUT mount/render),
// and carries its own `/// <reference lib="dom" />`, so pulling just it keeps `tsc -b` green
// across the DOM-less upstream programs.
import { table } from "@zettel/island-table";
import { figure, file } from "@zettel/island-figure";
import { createSchema, defaultDefinitions } from "@zettel/model";
import type { Island } from "@zettel/view-dom/island-view";
import { probeDefinition } from "./probe-island.js";

// The three built-in islands, for a test to list in `views`; a test that also draws marks or
// mentions lists them after `defaultViews` (view-dom's barrel, which this package must not import).
export const builtinIslandsForTest: readonly Island[] = [table, figure, file];

// The default vocabulary plus the built-in islands' and the probe's definitions: the schema a
// test mounts the built-in islands under. The probe has a definition and no view.
export const testSchema = createSchema({ name: "test", version: 1, textBlock: "paragraph", use: [defaultDefinitions, ...builtinIslandsForTest.map((i) => i.definition), probeDefinition] });

export { tableIsland, addRow, addColumn, removeRow, removeColumn, cellKey, table } from "@zettel/island-table";
export { figureIsland, figure, file } from "@zettel/island-figure";
export { PROBE_TYPE, probeIsland, probeDefinition, setFlag, type ProbeProps } from "./probe-island.js";

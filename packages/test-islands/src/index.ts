// Tests-only. Re-exports the built-in island packages' islands and constructors so
// UPSTREAM core tests (model/projection/fuzz) don't import @zettel/view-dom directly. The
// model→test-islands→island-table→view-dom→model chain is a DEV/TEST-graph cycle only (core
// prod deps stay acyclic; resolution is source-based via main:src) — pnpm + vitest tolerate it.
//
// It imports the island packages via their PACKAGE ENTRY (@zettel/island-table /
// @zettel/island-figure), NOT the @zettel/view-dom barrel. Each island package's entry imports
// only the @zettel/model seam (the figure also @zettel/projection) + the
// @zettel/view-dom/island-view subpath, and carries its own `/// <reference lib="dom" />`.
// The `bound` entry (bound.ts) does import the barrel, for mount, planEdit and toHtml: the
// barrel's own `lib="dom"` references bring the DOM into the upstream programs that import it.
import { table } from "@zettel/island-table";
import { figure, file } from "@zettel/island-figure";
import { createSchema, type Definition } from "@zettel/model";
import { blocks, inlineObjects, marks } from "@zettel/kit";
import type { Island } from "@zettel/view-dom/island-view";
import { probeDefinition } from "./probe-island.js";

// The three built-in islands, for a test to list in `views`; a test that also draws marks or
// mentions lists them after `kit.views`.
export const builtinIslandsForTest: readonly Island[] = [table, figure, file];

// Every definition of the kit's vocabulary, for a test to build a schema on: what `schemaOf(kit)`
// declares, as a list.
export const kitDefinitions: readonly Definition[] = [...Object.values(blocks), ...Object.values(marks), ...Object.values(inlineObjects)];

// The kit's vocabulary plus the built-in islands' and the probe's definitions: the schema a
// test mounts the built-in islands under. The probe has a definition and no view.
export const testSchema = createSchema({ name: "test", version: 1, textBlock: "paragraph", use: [kitDefinitions, ...builtinIslandsForTest.map((i) => i.definition), probeDefinition] });

export { tableIsland, addRow, addColumn, removeRow, removeColumn, cellKey, table } from "@zettel/island-table";
export { figureIsland, figure, file } from "@zettel/island-figure";
export { PROBE_TYPE, probeIsland, probeDefinition, setFlag, type ProbeProps } from "./probe-island.js";

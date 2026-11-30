export { project } from "./project.js";
export type { TextNode, BlockNode, ShadowNode, ChildNode, ProjTree, IslandNode } from "./tree.js";
export { rootBlocks } from "./tree.js";
export { islandSlotDocs } from "./island-slot-docs.js";
export { shadowTypeFor } from "./corrections.js";
export type { Decoration } from "./segment.js";
export { corrections } from "./repairs.js";
export type { Repair } from "./repairs.js";
export { adjacentCompatibleLists, listFamilyOf, mergeListIntoOps } from "./adjacent-lists.js";
export type { AdjacentCompatibleLists, ListFamily } from "./adjacent-lists.js";
export { projector } from "./projector.js";
export type { Projector } from "./projector.js";
export { setProjPhases, resetProjPhases, projPhaseTimings } from "./projector.js";
// Test-only: lets a gate observe every recompute-from-scratch path this
// layer takes. Exported from the package index because the gates live in `@zettel/fuzz`, next to
// the shared op corpus and this layer's other call-count gate (keypress-scaling.test.ts).
export { debugSetFallbackSinkForTest } from "./projector.js";
export type { ProjPhaseTimings } from "./projector.js";
// Stable contract: island packages depend on this shape.
export { defineIslandProjection, getIslandProjection } from "./island-registry.js";
export type { IslandProjectionFacet } from "./island-registry.js";
export { readBlockProjection } from "./block-reading.js";
// A DIFF READING -- what a named set of writes did (docs/superpowers/specs/2026-09-23-diff-reading-design.md).
// Read-only by construction: it backs a `render()`, never a `mount()` (view-dom/src/block-text.ts:98-121).
export { diffReading } from "./diff-reading.js";
export type { ChangeSet, WriteRange } from "./change-set.js";
export { membershipOf, serializeChangeSet } from "./change-set.js";
export { diffPieces } from "./change-regions.js";
export type { DiffPiece, ChangeRegion } from "./change-regions.js";
export { wordAlignedTree } from "./change-regions.js";

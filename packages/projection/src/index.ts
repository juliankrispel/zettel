export { project } from "./project.js";
export type { TextNode, BlockNode, ProjTree, IslandNode } from "./tree.js";
export type { Decoration } from "./segment.js";
export { corrections } from "./repairs.js";
export type { Repair } from "./repairs.js";
export { projector } from "./projector.js";
export type { Projector } from "./projector.js";
export { setProjPhases, resetProjPhases, projPhaseTimings } from "./projector.js";
export type { ProjPhaseTimings } from "./projector.js";
// UNSTABLE — not frozen until the figure slice: the defineIsland* projection seam.
export { defineIslandProjection, getIslandProjection } from "./island-registry.js";
export type { IslandProjectionFacet } from "./island-registry.js";

export { project } from "./project.js";
export type { TextNode, BlockNode, ShadowNode, ChildNode, ProjTree, IslandNode } from "./tree.js";
export { rootBlocks } from "./tree.js";
export { islandSlotDocs } from "./island-slot-docs.js";
export { shadowTypeFor } from "./corrections.js";
export type { Decoration, ProjectOpts } from "./segment.js";
export { attrFits } from "./segment.js";
export { projector } from "./projector.js";
export type { Projector } from "./projector.js";
export { setProjPhases, resetProjPhases, projPhaseTimings } from "./projector.js";
// Test-only: lets a gate observe every recompute-from-scratch path this
// layer takes. Exported from the package index because the gates live in `@zettel/fuzz`, next to
// the shared op corpus and this layer's other call-count gate (keypress-scaling.test.ts).
export { debugSetFallbackSinkForTest } from "./projector.js";
export type { ProjPhaseTimings } from "./projector.js";

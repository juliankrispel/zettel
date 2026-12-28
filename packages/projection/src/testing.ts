// `@zettel/projection/testing`: the projector's fallback sink, phase timers, and stats reader,
// and the internals tests and the fuzz build on (`segment`, `resolveParent`). Not part of the
// package's main index.
export {
  debugSetFallbackSinkForTest, setProjPhases, resetProjPhases, projPhaseTimings, projectorStats,
  type ProjPhaseTimings, type ProjectorStats,
} from "./projector.js";
export { segment } from "./segment.js";
export { resolveParent, type RawBlock } from "./corrections.js";

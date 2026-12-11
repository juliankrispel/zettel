// `@zettel/model/testing`: the counters, sinks and internals tests and benchmarks read to see what
// the model did, not only what it returned. Not part of the package's main index; a host has no
// use for them.
export { fallbackCollector, type FallbackCollector } from "./fallback.js";
export { debugIdMapAllocCount, debugResetIdMapAllocCount, debugRoot, hashKeyForTest, type HamtNode } from "./id-hamt.js";
export { debugLivenessKeyCount, debugResetLivenessKeyCount } from "./ops.js";
export {
  debugIdIndexSetCount, debugResetIdIndexSetCount, debugBuildTreeCount, debugResetBuildTreeCount,
  debugRunsFromLeafVisits, debugResetRunsFromLeafVisits, debugLiveIslandLeafVisits, debugResetLiveIslandLeafVisits,
  debugTreeNodeVisits, debugResetTreeNodeVisits, debugCheckTree,
  debugSetFallbackSinkForTest,
} from "./sumtree.js";
export { debugSetReadingFallbackSinkForTest, debugMemoStateForTest, type ReadingFallbackReason } from "./reading.js";
export { debugFoldEntryVisits, debugResetFoldEntryVisits } from "./reading-index.js";

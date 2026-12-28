import type { Doc, PositionId, Schema } from "@zettel/model";
import type { ProjTree } from "./tree.js";
import type { AssembledBlock, Decoration } from "./segment.js";
import { phaseTickCall } from "./projector-phases.js";
import { createChunkStage } from "./projector-chunks.js";
import { createBlockStage, type BlockAssembly } from "./projector-blocks.js";
import { createForestStage, type Place } from "./projector-forest.js";
import { createDecorationStage } from "./projector-decorations.js";

export type { Place } from "./projector-forest.js";
export {
  debugSetFallbackSinkForTest, setProjPhases, resetProjPhases, projPhaseTimings,
  type ProjPhaseTimings,
} from "./projector-phases.js";

/** Incremental projection bound to one `Schema`: produces a `ProjTree` bit-identical to pure
 *  `project(doc, decorations, { schema })` while reusing unchanged chunks, blocks, and subtrees. */
export interface Projector {
  project(doc: Doc, decorations?: readonly Decoration[]): ProjTree;
}

/** Test/benchmark-only instrumentation for a `Projector` instance (exposed via
 *  `@zettel/projection/testing`, never on the public `Projector` interface). */
export interface ProjectorStats {
  recomputes(): number;
  blockRecomputes(): number;
  forestRecomputes(): number;
  lastStructureDirty(): boolean;
  assembledBlocks(): readonly AssembledBlock[];
  forestNodeAllocs(): number;
  forestVisits(): number;
  decorationInlineVisits(): number;
  decorationNodeVisits(): number;
}

const placesByProjector = new WeakMap<Projector, (tree: ProjTree) => ((id: PositionId) => Place | undefined) | undefined>();
const statsByProjector = new WeakMap<Projector, ProjectorStats>();

/** The places of the blocks drawn in `tree`, when `tree` is the tree `p` returned last; undefined
 *  for any other tree, as the maps it reads have moved on (or never described it). */
export const placesOf = (p: Projector, tree: ProjTree): ((id: PositionId) => Place | undefined) | undefined =>
  placesByProjector.get(p)?.(tree);

/** Test/benchmark-only stats reader for `p` (throws if `p` was not built by `projector()`). */
export const projectorStats = (p: Projector): ProjectorStats => {
  const stats = statsByProjector.get(p);
  if (stats === undefined) throw new Error("projectorStats: unknown Projector instance");
  return stats;
};

/** Stateful, chunk- and forest-incremental wrapper around `project` bound to `schema`.
 *  Coordinates four internal stages: chunk delta/MarkSlice cache, block sequence assembler,
 *  parent-correction valve + incremental forest, and post-pass decoration overlay. */
export const projector = (schema: Schema): Projector => {
  const chunks = createChunkStage(schema);
  const blocks = createBlockStage(schema);
  const forest = createForestStage(schema);
  const decos = createDecorationStage();

  let lastRecomputes = 0;
  let lastBlockRecomputes = 0;
  let lastForestRecomputes = 0;
  let lastStructureDirty = true;
  let lastForestNodeAllocs = 0;
  let lastForestVisits = 0;
  let lastDecorationInlineVisits = 0;
  let lastDecorationNodeVisits = 0;
  let lastTree: ProjTree | undefined;
  let lastAssembly: BlockAssembly | undefined;

  const resetAll = (): void => {
    chunks.reset();
    blocks.reset();
    forest.reset();
    decos.reset();
    lastStructureDirty = true;
  };

  const project = (doc: Doc, decorations?: readonly Decoration[]): ProjTree => {
    phaseTickCall();
    lastDecorationInlineVisits = 0;
    lastDecorationNodeVisits = 0;
    lastTree = undefined;

    const delta = chunks.update(doc, blocks.markerChunkOf, resetAll);
    lastRecomputes = delta.recomputeCount;

    const assembly = blocks.assemble(doc, delta);
    lastAssembly = assembly;
    lastBlockRecomputes = assembly.blockRecomputes;
    lastStructureDirty = assembly.structureDirty;

    const built = forest.build(doc, assembly);
    lastForestRecomputes = built.forestRecomputes;
    lastForestNodeAllocs = built.forestNodeAllocs;
    lastForestVisits = built.forestVisits;

    if (decorations === undefined || decorations.length === 0) {
      lastTree = built.tree;
      return lastTree;
    }

    const overlaid = decos.apply(built.tree, doc, decorations, {
      assembled: assembly.assembled,
      blockCache: assembly.blockCache,
      offsetOfBlock: assembly.offsetOfBlock,
      parentKeyOf: (k) => forest.parentKeyOf(k, assembly.blockCache),
    });
    lastDecorationInlineVisits = overlaid.inlineVisits;
    lastDecorationNodeVisits = overlaid.nodeVisits;
    lastTree = overlaid.tree;
    return lastTree;
  };

  const made: Projector = Object.freeze({ project });

  placesByProjector.set(made, (tree) => (tree !== lastTree ? undefined : (id) => {
    if (tree !== lastTree || lastAssembly === undefined) {
      throw new Error("placesOf: the projector has projected since this tree; its places are gone");
    }
    return forest.placeOf(id, lastAssembly.blockCache);
  }));

  statsByProjector.set(made, Object.freeze({
    recomputes: () => lastRecomputes,
    blockRecomputes: () => lastBlockRecomputes,
    forestRecomputes: () => lastForestRecomputes,
    lastStructureDirty: () => lastStructureDirty,
    assembledBlocks: () => blocks.assembledBlocks(),
    forestNodeAllocs: () => lastForestNodeAllocs,
    forestVisits: () => lastForestVisits,
    decorationInlineVisits: () => lastDecorationInlineVisits,
    decorationNodeVisits: () => lastDecorationNodeVisits,
  }));

  return made;
};

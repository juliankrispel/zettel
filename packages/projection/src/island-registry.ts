import type { Doc, IslandRun } from "@zettel/model";
import type { IslandNode, ProjTree } from "./tree.js";
import type { Repair } from "./repairs.js";

// UNSTABLE: the defineIsland* seam is not frozen until the figure slice — do not consume externally.
//
// The PROJECTION facet of an island type: how a live island run is turned into its
// projected IslandNode (e.g. table's `grid`), which of its slots are LIVE (feed the
// corrections recursion), and which corrections are intrinsic to the type's own
// structure (e.g. merged-cell containment, once spans land). `project` takes a
// `projectSlot` CALLBACK — the layer's own `project`/`projectPure` — rather than
// importing one directly, so the facet never hard-imports a projection internal.
export interface IslandProjectionFacet {
  readonly project: (island: IslandRun, projectSlot: (d: Doc) => ProjTree) => IslandNode;
  readonly liveSlots: (island: IslandRun) => { slotId: string; slotDoc: Doc }[];
  readonly corrections: (island: IslandRun) => Repair[];
}

const projections = new Map<string, IslandProjectionFacet>();
// Registration is an explicit CALL (Pin 2), never an import side effect. Idempotent:
// re-registering a type overwrites the prior facet (a plain map set).
export const defineIslandProjection = (type: string, facet: IslandProjectionFacet): void => { projections.set(type, facet); };
export const getIslandProjection = (type: string): IslandProjectionFacet | undefined => projections.get(type);

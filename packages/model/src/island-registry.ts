import type { IslandRun } from "./runs.js";

// UNSTABLE: the defineIsland* seam is not frozen until the figure slice — do not consume externally.
//
// The MODEL facet of an island type: how an `op:"island"` structural change is
// reduced against the island run (the convergent apply), plus declared field-
// touches (op-kind -> the `props` fields it writes). The field-touch table is
// metadata for LEGIBILITY + fuzz generators — NOT per-type rebase code: island
// ops rebase trivially and convergence lives in `applyChange` itself.
export interface IslandModelFacet {
  readonly applyChange: (island: IslandRun, change: unknown) => IslandRun;
  readonly fieldTouches: Readonly<Record<string, readonly string[]>>; // op-kind -> props fields it writes (legibility + fuzz metadata)
}

const models = new Map<string, IslandModelFacet>();
// Registration is an explicit CALL (Pin 2), never an import side effect. Idempotent:
// re-registering a type overwrites the prior facet (a plain map set).
export const defineIslandModel = (type: string, facet: IslandModelFacet): void => { models.set(type, facet); };
export const getIslandModel = (type: string): IslandModelFacet | undefined => models.get(type);

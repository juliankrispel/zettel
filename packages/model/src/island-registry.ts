import type { Allocator } from "./ids.js";
import type { IslandRun } from "./runs.js";

// Frozen — see ADR 004.
//
// The MODEL facet of an island type: how an `op:"island"` structural change is
// reduced against the island run (the convergent apply), plus declared field-
// touches (op-kind -> the `props` fields it writes). The field-touch table is
// metadata for LEGIBILITY + fuzz generators — NOT per-type rebase code: island
// ops rebase trivially and convergence lives in `applyChange` itself.
export interface IslandModelFacet {
  readonly applyChange: (island: IslandRun, change: unknown) => IslandRun;
  readonly fieldTouches: Readonly<Record<string, readonly string[]>>; // op-kind -> props fields it writes (legibility + fuzz metadata)
  // ADR 016: the general invert facet. Given the PRE-op island state (`island`) and the
  // change that was applied to it, return the inverse change (drawing fresh ids from
  // `alloc` — a same-agent undo must dominate the op it reverses, per ADR 012), or `null`
  // if this change is genuinely non-invertible. `invert` (transaction.ts) is the ONLY
  // caller and dispatches purely through this facet — no per-island-type branch in core.
  // Absent (or returning null) makes island ops in `invert` a graceful barrier, exactly
  // as if the type were unregistered.
  readonly invertChange?: (island: IslandRun, change: unknown, alloc: Allocator) => unknown | null;
}

const models = new Map<string, IslandModelFacet>();
// Registration is an explicit CALL (Pin 2), never an import side effect. Idempotent:
// re-registering a type overwrites the prior facet (a plain map set).
export const defineIslandModel = (type: string, facet: IslandModelFacet): void => { models.set(type, facet); };
export const getIslandModel = (type: string): IslandModelFacet | undefined => models.get(type);

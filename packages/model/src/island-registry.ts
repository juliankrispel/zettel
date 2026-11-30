import type { Allocator } from "./ids.js";
import type { IslandRun } from "./runs.js";

// This shape is amended by the causal clock: `applyChange` now receives the transaction's
// clock, and a last-writer-wins register a facet keeps must be decided by it.
//
// The MODEL facet of an island type: how an `op:"island"` structural change is
// reduced against the island run (the convergent apply), and how it is inverted.
// Convergence lives in `applyChange` itself.
export interface IslandModelFacet {
  // `clock` is the enclosing transaction's Lamport clock (`TxMeta.clock`, already validated: a
  // non-negative safe integer, 0 for a clockless transaction). A register this facet keeps in
  // `props` must STORE its writer as a stamp, `withClock(change's id, clock)` — which REPLACES any
  // clock the id arrived carrying with `clock` (none at 0), so a peer cannot smuggle one in on a
  // change's id — and pick the winner with `stampCompare` (clock first, the writer's name only on a tie) — never with
  // `pidCompare`, which would let a lower-named writer's later write lose. The stored stamp is
  // what `highClock` finds when it scans props, so an engine's next write lands above it.
  //
  // RESERVED SHAPES IN `props`. Core reads props STRUCTURALLY, through plain objects and arrays,
  // without asking this facet (high-clock.ts): any object with a numeric `clock` field is read as
  // a stamp, so never use a field named `clock` for anything else; and any object with a string
  // `peer` and a non-negative integer `counter` is read as a position id (and one with such an
  // `id` and an integer `length` as an id range claiming `id.counter + (length - 1)`), so the id
  // allocators stay above it; a counter or tail at or past the largest safe integer exhausts the
  // allocator of that peer (ids.ts, "THE COUNTER CEILING"). Reading too much is safe; a field that looks like none of these is
  // invisible to both scans.
  readonly applyChange: (island: IslandRun, change: unknown, clock: number) => IslandRun;
  // The general invert facet. Given the PRE-op island state (`island`) and the
  // change that was applied to it, return the inverse change (drawing fresh ids from
  // `alloc` — a same-peer undo must dominate the op it reverses), or `null`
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

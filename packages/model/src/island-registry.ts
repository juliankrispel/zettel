import type { Allocator, PositionId } from "./ids.js";
import type { IslandRun } from "./runs.js";
import type { Props } from "./props.js";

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
  // Pin 1 support (ADR 017, `MountHandle.applyExternal`'s clock-advance): a `change`
  // payload (`IslandChange.change`) and an island's `props` are both opaque to core
  // (`unknown` / a bare `Record<string, unknown>`) — core cannot enumerate the
  // PositionIds either one carries without asking the type that owns the shape. These
  // two hooks are that ask: `idsInChange` enumerates every id an `applyChange` payload
  // carries (e.g. table's `TableChange.id`/`livenessId`/`anchorRow`/`anchorCol`/
  // `rows`/`cols`); `idsInProps` enumerates every id a FULL `props` object carries (used
  // when an island run is INSERTED wholesale, e.g. a splice bringing in an
  // already-populated table — its `props.rowIds`/`colIds` etc. need the same
  // clock-advance a freshly-minted id would). Both are LIBERAL, not "minted-ids-only":
  // report every id you know about, including a plain reference to something that
  // already existed — `Allocator.observe` no-ops unless it actually needs to advance, so
  // over-reporting is harmless and under-reporting is the bug this hook exists to close.
  // Both are optional and default to "no ids" — an island type that doesn't implement
  // them just contributes nothing extra to the scan (today's pre-hook behavior).
  readonly idsInChange?: (change: unknown) => readonly PositionId[];
  // Strictly the ids minted by this change. Wire envelopes use this narrower set to name
  // the new counter range without pulling existing referenced ids into that range.
  readonly mintedIdsInChange?: (change: unknown) => readonly PositionId[];
  readonly idsInProps?: (props: Props) => readonly PositionId[];
}

const models = new Map<string, IslandModelFacet>();
// Registration is an explicit CALL (Pin 2), never an import side effect. Idempotent:
// re-registering a type overwrites the prior facet (a plain map set).
export const defineIslandModel = (type: string, facet: IslandModelFacet): void => { models.set(type, facet); };
export const getIslandModel = (type: string): IslandModelFacet | undefined => models.get(type);

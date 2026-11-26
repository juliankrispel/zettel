import type { Allocator, PositionId } from "./ids.js";
import type { IslandRun } from "./runs.js";
import type { Props } from "./props.js";
// Type-only, both of them — erased at runtime, so neither closes a cycle (ops.ts imports THIS
// module for `getIslandModel`).
import type { Doc } from "./doc.js";
import type { Op } from "./ops.js";

// What a `reMint` returns (spec §5). `ops` is the whole inverse of a retirement — a fresh
// `island-file` under a NEW id, plus whatever the type needs to re-point at it (for a comment
// thread: the anchor mark add valued with the new handle). `claimedTargets` names the mark op
// ids this facet has taken RESPONSIBILITY for re-adding, so `invert`'s base-diff can be scoped
// to exclude them (Pin 2). Anything not claimed is still the base-diff's to restore.
export interface IslandReMint {
  readonly ops: readonly Op[];
  readonly claimedTargets: readonly PositionId[];
}

// ADR 004's shape, amended by the causal clock: `applyChange` now receives the transaction's
// clock, and a last-writer-wins register a facet keeps must be decided by it.
//
// The MODEL facet of an island type: how an `op:"island"` structural change is
// reduced against the island run (the convergent apply), plus declared field-
// touches (op-kind -> the `props` fields it writes). The field-touch table is
// metadata for LEGIBILITY + fuzz generators — NOT per-type rebase code: island
// ops rebase trivially and convergence lives in `applyChange` itself.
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
  // `agent` and a non-negative integer `counter` is read as a position id (and one with such an
  // `id` and an integer `length` as an id range claiming `id.counter + (length - 1)`), so the id
  // allocators stay above it; a counter or tail at or past the largest safe integer exhausts the
  // allocator of that agent (ids.ts, "THE COUNTER CEILING"). Reading too much is safe; a field that looks like none of these is
  // invisible to both scans.
  readonly applyChange: (island: IslandRun, change: unknown, clock: number) => IslandRun;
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
  // `rows`/`cols`); `idsInProps` enumerates every id a FULL `props` object carries (once
  // used when an island run is INSERTED wholesale, e.g. a splice bringing in an
  // already-populated table — its `props.rowIds`/`colIds` etc. need the same
  // clock-advance a freshly-minted id would; that now goes through `propsIds`, below).
  // Both are LIBERAL, not "minted-ids-only": report every id you know about, including a plain
  // reference to something that already existed — `Allocator.observe` no-ops unless it actually needs to advance, so
  // over-reporting is harmless and under-reporting is the bug this hook exists to close.
  // Both are optional and default to "no ids" — an island type that doesn't implement
  // them just contributes nothing extra to the scan (today's pre-hook behavior).
  // NEITHER hook has a caller in the engines any more: a facet that throws on malformed peer
  // input (props, or a change payload its `applyChange` tolerated) threw out of `createStore` and
  // out of `applyExternal` after the doc had advanced, so both engines find ids STRUCTURALLY with
  // `propsIds` (high-clock.ts), over props and over change payloads alike, as `highClock` finds
  // clocks. A type need not implement either hook for its ids or its stamps to count.
  readonly idsInChange?: (change: unknown) => readonly PositionId[];
  // Strictly the ids minted by this change. Wire envelopes use this narrower set to name
  // the new counter range without pulling existing referenced ids into that range.
  readonly mintedIdsInChange?: (change: unknown) => readonly PositionId[];
  /**
   * @deprecated Core no longer calls this: ids in island props are found structurally
   * (`propsIds`, high-clock.ts). Kept because the island packages still implement it.
   */
  readonly idsInProps?: (props: Props) => readonly PositionId[];
  // Spec §5 / ADR 019 §5 — the inverse of a RETIREMENT, dispatched exactly as `invertChange`
  // is (no per-island-type branch in core). `invert` calls this when a transaction's id-form
  // `remove` names an island that resolves, via the seam, to an UNPLACED island in the PRE-op
  // doc. The answer is never "un-retire": the retired set is grow-only and the verbatim
  // guarantee of §1.3 is that a retired id stays retired forever. It is a RE-MINT — a second
  // life under a new id, carrying the same conversation.
  //
  // THE TWO ARGUMENTS COME FROM DIFFERENT STATES, on purpose. `doc` is the transaction's overall
  // PRE-doc — the state before ANY of its ops — so whatever the facet resolves in it (for a
  // thread: the anchor mark) is found regardless of where the retirement sat in the op order.
  // `island` is the PRE-OP value, so a same-transaction edit to the island survives into its
  // second life. Reading both from the pre-op state made the inverse order-dependent: with the
  // anchor retired first, the facet found none and the base-diff resurrected the old handle.
  // Fresh ids come from `alloc` (ADR 012: a same-agent undo must dominate what it reverses) —
  // never minted ad hoc.
  //
  // Absent (or returning null) makes the retirement a graceful barrier, exactly as an absent
  // `invertChange` does for island ops.
  readonly reMint?: (doc: Doc, island: IslandRun, alloc: Allocator) => IslandReMint | null;
}

const models = new Map<string, IslandModelFacet>();
// Registration is an explicit CALL (Pin 2), never an import side effect. Idempotent:
// re-registering a type overwrites the prior facet (a plain map set).
export const defineIslandModel = (type: string, facet: IslandModelFacet): void => { models.set(type, facet); };
export const getIslandModel = (type: string): IslandModelFacet | undefined => models.get(type);

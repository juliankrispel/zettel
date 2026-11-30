import { pidEquals, serializePositionId, type PositionId } from "./ids.js";
import type { Doc } from "./doc.js";
import type { IslandRun } from "./runs.js";
import type { Path } from "./islands.js";

// THE resolution seam (spec §2). Every "find the island this op names" in the repo goes through
// here. Contract: absence REFUSES — findIsland may return undefined, but no caller may convert
// that into a substitute value (an empty doc, a dropped op). Named outcomes only: a skip with a
// receipt, a barrier, a thrown IslandAbsentError, or a documented nothing-to-observe.
export interface IslandHit { readonly island: IslandRun }

export const findIsland = (doc: Doc, id: PositionId): IslandHit | undefined => {
  // The store already resolves stable ids. An island's slot edit must not search every
  // preceding paragraph merely to find the island whose id the transaction names.
  const r = doc.store.runsFrom(id)[Symbol.iterator]().next().value;
  if (r?.kind === "island" && pidEquals(r.id, id)) return { island: r };
  return undefined;
};

// A slot id comes from a path or a record, so it is data: "constructor" or "__proto__" must
// read as an unwritten slot, never as something off Object.prototype.
export const ownSlot = (island: IslandRun, slotId: string): Doc | undefined =>
  Object.hasOwn(island.slots, slotId) ? island.slots[slotId] : undefined;

export class IslandAbsentError extends Error {
  constructor(readonly islandId: PositionId) {
    // Human-readable `peer@counter` (matches the skip-detail convention in ops.ts)
    // alongside the canonical serialized token, for anyone grepping logs by either form.
    super(`island ${islandId.peer}@${islandId.counter} (${serializePositionId(islandId)}) not in doc`);
  }
}

export const requireIsland = (doc: Doc, id: PositionId): IslandHit => {
  const hit = findIsland(doc, id);
  if (hit === undefined) throw new IslandAbsentError(id);
  return hit;
};

// The non-throwing walk for the two callers whose named outcome is "undefined" (invert's
// graceful barrier; the observation layer's nothing-to-observe). Everyone else uses
// docAtPath/requireIsland and gets the refusal.
export const findIslandAt = (doc: Doc, path: Path | undefined, id: PositionId): IslandHit | undefined => {
  let d: Doc = doc;
  for (const step of path ?? []) {
    const hop = findIsland(d, step.islandId);
    if (hop === undefined) return undefined;
    const slot = ownSlot(hop.island, step.slotId);
    if (slot === undefined) return undefined;
    d = slot;
  }
  return findIsland(d, id);
};

import type { Doc } from "./doc.js";
import type { IslandRun } from "./runs.js";

// A slot id comes from a path or a serialized document, so it is data: "constructor" or "__proto__" must
// read as an unwritten slot, never as something off Object.prototype. Internal to the model
// package (not re-exported from the index).
export const ownSlot = (island: IslandRun, slotId: string): Doc | undefined =>
  Object.hasOwn(island.slots, slotId) ? island.slots[slotId] : undefined;

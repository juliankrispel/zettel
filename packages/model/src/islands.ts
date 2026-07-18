import type { PositionId } from "./ids.js";
import type { SlotId } from "./props.js";

export interface IslandStep {
  readonly islandId: PositionId;
  readonly slotId: SlotId;
}
export type Path = readonly IslandStep[];

import type { PositionId } from "./ids.js";
import type { Anchor } from "./anchor.js";

export type MarkOpId = PositionId;
export type MarkAction = "add" | "remove";
export interface MarkOp {
  readonly id: MarkOpId;
  readonly type: string;
  readonly action: MarkAction;
  readonly start: Anchor;
  readonly end: Anchor;
  readonly value?: unknown;
}

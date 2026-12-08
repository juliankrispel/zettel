// Not re-exported from the package: `apply` (ops.ts) and the reading index's fold share it.
import { pid, rankCompare, type PositionId } from "./ids.js";
import { runLength, type Run } from "./runs.js";

export const idOfPositionInRun = (r: Run, i: number): PositionId =>
  r.kind === "text" ? pid(r.startId.peer, r.startId.counter + i) : r.id;

// The first inserted id that does not outrank the one before it, and that one, if any: `apply`
// refuses such a splice whole, deletes included, and the reading index's fold does too.
export const outOfOrder = (content: readonly Run[]): readonly [PositionId, PositionId] | undefined => {
  let last: PositionId | undefined;
  for (const r of content) {
    if (runLength(r) === 0) continue;
    const id = idOfPositionInRun(r, 0);
    if (last !== undefined && rankCompare(id, last) <= 0) return [id, last];
    last = idOfPositionInRun(r, runLength(r) - 1);
  }
  return undefined;
};

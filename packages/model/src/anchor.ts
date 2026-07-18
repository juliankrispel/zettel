import { pidEquals, type PositionId } from "./ids.js";
import { positionCount, positionIdAt, offsetOf, type Doc } from "./doc.js";

export type Bias = "before" | "after";
export type AnchorRef = PositionId | "doc-start";
export interface Anchor { readonly ref: AnchorRef; readonly bias: Bias }

export const anchorAt = (doc: Doc, offset: number, bias: Bias): Anchor =>
  offset === 0 ? { ref: "doc-start", bias } : { ref: positionIdAt(doc, offset - 1), bias };

export const resolveAnchor = (doc: Doc, a: Anchor): number => {
  if (a.ref === "doc-start") return 0;
  const at = offsetOf(doc, a.ref);
  if (at !== null) return at + 1; // just to the right of the ref position
  // ref deleted: re-anchor to the surviving position that used to neighbour it.
  // Deterministic: the number of surviving positions ordered before the ref.
  return survivorsBefore(doc, a.ref);
};

// Count positions whose id sorts before `ref` in document order among survivors.
// Because the ref carries (agent, counter) and runs are ordered, we walk and count
// positions that lie to the left of where `ref` would have been.
const survivorsBefore = (doc: Doc, ref: PositionId): number => {
  let acc = 0;
  for (const r of doc.runs) {
    if (r.kind === "marker") { acc += 1; continue; }
    // text run: positions a:startCounter..startCounter+len-1
    if (r.startId.agent === ref.agent) {
      const len = r.text.length;
      const startsBefore = r.startId.counter + len <= ref.counter;
      const straddles = r.startId.counter <= ref.counter && ref.counter < r.startId.counter + len;
      if (startsBefore) { acc += len; continue; }
      if (straddles) return acc + (ref.counter - r.startId.counter);
    }
    acc += r.text.length;
  }
  return acc;
};

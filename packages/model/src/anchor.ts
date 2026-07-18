import { pidEquals, type PositionId } from "./ids.js";
import { positionCount, positionIdAt, offsetOf, type Doc } from "./doc.js";

export type Bias = "before" | "after";
export type AnchorRef = PositionId | "doc-start" | "doc-end";
export interface Anchor { readonly ref: AnchorRef; readonly bias: Bias }

export const anchorAt = (doc: Doc, offset: number, bias: Bias): Anchor => {
  if (bias === "after") return offset === 0 ? { ref: "doc-start", bias } : { ref: positionIdAt(doc, offset - 1), bias };
  return offset >= positionCount(doc) ? { ref: "doc-end", bias } : { ref: positionIdAt(doc, offset), bias };
};

export const resolveAnchor = (doc: Doc, a: Anchor): number => {
  if (a.ref === "doc-start") return 0;
  if (a.ref === "doc-end") return positionCount(doc);
  const at = offsetOf(doc, a.ref);
  if (a.bias === "after") return at !== null ? at + 1 : survivorsBefore(doc, a.ref);
  return at !== null ? at : survivorsBefore(doc, a.ref);
};

// Count positions that lie strictly before `ref`'s original document position,
// among the survivors. Same-agent counter order matches document order in M0's
// generators, so this is exact for a single agent. Cross-agent ordering is a
// deliberate FIRST CUT (see Task 9 fuzz harness / future ADR): a different-agent
// run is counted wholesale as "before", which the fuzz harness is expected to
// stress and refine.
const survivorsBefore = (doc: Doc, ref: PositionId): number => {
  let acc = 0;
  for (const r of doc.runs) {
    if (r.kind === "marker") { acc += 1; continue; }
    if (r.startId.agent === ref.agent) {
      const len = r.text.length;
      if (r.startId.counter + len <= ref.counter) { acc += len; continue; } // entirely before ref
      if (r.startId.counter <= ref.counter) return acc + (ref.counter - r.startId.counter); // straddles ref
      continue; // same agent, entirely after ref: contributes 0
    }
    acc += r.text.length; // different agent: first-cut treats as before (deferred cross-agent rule)
  }
  return acc;
};

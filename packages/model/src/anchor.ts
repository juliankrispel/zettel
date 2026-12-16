import type { PositionId } from "./ids.js";
import { positionCount, offsetOf, isDeleted, type Doc } from "./doc.js";
import type { RunStore } from "./store.js";

export type Bias = "before" | "after";
export type AnchorRef = PositionId | "doc-start" | "doc-end";
/** A place between positions, held by a position's id so it survives edits around it, as a mark's
 *  ends are. A host reads one off a `MarkOp` and turns it into an offset with `resolveAnchor`. */
export interface Anchor {
  /** The position it is held by, or the document's start or end. */
  readonly ref: AnchorRef;
  /** `"before"`: just before `ref`; `"after"`: just after it. */
  readonly bias: Bias;
}

/** What placing an anchor reads: a document's live positions. A `Doc` is one; so is a document an
 *  edit is about to make, read without making it. */
export interface Positions { readonly store: Pick<RunStore, "positionIdAt" | "liveLength"> }

export const anchorAt = (doc: Positions, offset: number, bias: Bias): Anchor => {
  if (bias === "after") return offset === 0 ? { ref: "doc-start", bias } : { ref: doc.store.positionIdAt(offset - 1), bias };
  return offset >= doc.store.liveLength() ? { ref: "doc-end", bias } : { ref: doc.store.positionIdAt(offset), bias };
};

// Exact re-anchoring, enabled by tombstones: every ref that was ever in this
// doc is still present (dead or alive), so offsetOf never returns null for an
// in-doc anchor.
/** The offset in `doc` an anchor stands at now. An anchor held by a deleted position stands where
 *  that position was; one held by a position `doc` has never had stands at the document's end. */
export const resolveAnchor = (doc: Doc, a: Anchor): number => {
  if (a.ref === "doc-start") return 0;
  if (a.ref === "doc-end") return positionCount(doc);
  const at = offsetOf(doc, a.ref);
  if (at === null) return positionCount(doc); // foreign ref -> end (defensive, unreachable for in-doc anchors)
  if (isDeleted(doc, a.ref)) return at;        // dead ref: exact collapse point, bias has no live width
  return a.bias === "after" ? at + 1 : at;     // live ref
};

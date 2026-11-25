import { offsetOf, isDeleted, type Doc } from "./doc.js";
import type { PositionId } from "./ids.js";

// Resolve a block handle (a marker PositionId) against the current doc.
//   { exact: true }  -> the block still exists; `position` is its live offset.
//   { exact: false } -> the block WAS here and died (merge/delete); `position`
//                       is the collapse point (former offset -> inside the
//                       merged/neighbor block). Tombstone-preserved (ADR 006/013).
//   null             -> the id was NEVER in this doc (foreign/unknown handle).
// The null vs {exact:false} distinction is deliberate: dead-link UX must tell
// "gone" from "not mine". Block-level sibling of resolveAnchor (ADR 013).
export const resolveBlock = (doc: Doc, handle: PositionId): { position: number; exact: boolean } | null => {
  const at = offsetOf(doc, handle);
  if (at === null) return null;
  return { position: at, exact: !isDeleted(doc, handle) };
};

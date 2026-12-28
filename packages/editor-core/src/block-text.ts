import type { Doc, PositionId } from "@zettel/model";

/** Object-replacement placeholder for one opaque model position (an island or inline-object). */
export const OBJECT_REPLACEMENT = "\uFFFC";

/** Model-side text of the block rooted at `markerId`, in live model-offset space (text verbatim,
 *  one `OBJECT_REPLACEMENT` per opaque position). Returns null if `markerId` was never seen or
 *  is deleted. Runs in O(block) via `doc.store.runsFrom`. */
export const blockModelTextOf = (doc: Doc, markerId: PositionId): string | null => {
  const off = doc.store.offsetOf(markerId);
  if (off === null) return null;
  if (doc.store.isDeleted(markerId)) return null;
  let seenOwnMarker = false;
  let out = "";
  for (const r of doc.store.runsFrom(markerId)) {
    if (r.deleted) continue;
    if (r.kind === "marker") {
      if (seenOwnMarker) break;
      seenOwnMarker = true;
      continue;
    }
    if (!seenOwnMarker) return null;
    out += r.kind === "text" ? r.text : OBJECT_REPLACEMENT;
  }
  if (!seenOwnMarker) return null;
  return out;
};

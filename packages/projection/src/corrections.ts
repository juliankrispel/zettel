import { offsetOf, pidEquals, type Doc, type PositionId } from "@zettel/model";
// orphaned-parent: parent id not present anywhere in the doc as a marker.
export const parentIsPresent = (doc: Doc, parent: PositionId): boolean =>
  doc.runs.some((r) => r.kind === "marker" && pidEquals(r.id, parent));

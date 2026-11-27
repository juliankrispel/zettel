import { defaultSchema, type Doc } from "@zettel/model";
import type { ProjTree } from "./tree.js";
import { segment, assembleForest, deadMarkerTypeIn, type Decoration, type ProjectOpts } from "./segment.js";

export const project = (doc: Doc, decorations?: readonly Decoration[], opts?: ProjectOpts): ProjTree => {
  const { schema = defaultSchema } = opts ?? {};
  return assembleForest(segment(doc, decorations, opts).items, deadMarkerTypeIn(doc), schema);
};

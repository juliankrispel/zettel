import type { Doc } from "@zettel/model";
import type { ProjTree } from "./tree.js";
import { segment, assembleForest, type Decoration } from "./segment.js";

export const project = (doc: Doc, decorations?: readonly Decoration[]): ProjTree =>
  assembleForest(segment(doc, decorations).items);

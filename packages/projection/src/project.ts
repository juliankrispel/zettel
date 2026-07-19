import type { Doc } from "@zettel/model";
import type { ProjTree } from "./tree.js";
import { segment, assembleForest } from "./segment.js";

export const project = (doc: Doc): ProjTree => assembleForest(segment(doc).items);

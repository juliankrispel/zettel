import type { Doc } from "@zettel/model";
import type { ProjTree } from "./tree.js";
import { segment, assembleForest, deadMarkerTypeIn, type Decoration, type ProjectOpts } from "./segment.js";

/** The document as a tree of blocks, as the editor draws it, read by `opts.schema`, with
 *  `decorations` painted onto its text as a `class` attribute. A host's serializer or renderer
 *  walks it. Blocks the document nests wrongly are repaired in the reading, never in the document. */
export const project = (doc: Doc, decorations: readonly Decoration[] | undefined, opts: ProjectOpts): ProjTree =>
  assembleForest(segment(doc, decorations, opts).items, deadMarkerTypeIn(doc), opts.schema);

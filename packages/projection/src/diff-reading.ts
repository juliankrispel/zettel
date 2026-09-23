// THE DIFF READING: what a NAMED SET OF WRITES did to this record -- removals shown in place,
// additions flagged, everything else exactly as the live reading has it.
//
// READ-ONLY, and that is structural rather than stylistic. A DOM built from this reading contains
// characters that occupy NO model position (a tombstone advances no live offset, segment.ts), so
// `blockTextOf` and `blockModelTextOf` would disagree over it by construction, and an inverter
// diffing them would read that disagreement as a real edit.
// packages/view-dom/src/block-text.ts:98-121 writes the boundary down in full: `mount()` has no
// option that can produce such a DOM, and nothing here gives it one. This backs a `render()`.
import type { Doc } from "@zettel/model";
import type { ProjTree } from "./tree.js";
import type { Decoration } from "./segment.js";
import type { ChangeSet } from "./change-set.js";
import { project } from "./project.js";

export const diffReading = (doc: Doc, changes: ChangeSet, decorations?: readonly Decoration[]): ProjTree =>
  project(doc, decorations, { changes });

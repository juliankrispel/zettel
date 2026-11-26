// THE DIFF READING: what a NAMED SET OF WRITES did to this record -- removals shown in place,
// additions flagged, everything else exactly as the live reading has it.
//
// READ-ONLY, and that is structural rather than stylistic. A DOM built from this reading contains
// characters that occupy NO model position (a tombstone advances no live offset, segment.ts), so
// `blockTextOf` and `blockModelTextOf` would disagree over it by construction, and an inverter
// diffing them would read that disagreement as a real edit.
// packages/view-dom/src/block-text.ts:98-121 writes the boundary down in full: `mount()` has no
// option that can produce such a DOM, and nothing here gives it one. This backs a `render()`.
import { defaultSchema, type Doc, type Schema } from "@zettel/model";
import type { ProjTree } from "./tree.js";
import type { Decoration } from "./segment.js";
import type { ChangeSet } from "./change-set.js";
import { serializeChangeSet } from "./change-set.js";
import { project } from "./project.js";

// Keyed by the schema the reading corrected against, then by `doc.store` (the identity every other
// reading memo in this codebase keys by) and by the change set's serialization, which is
// order-independent -- so the same SET asked twice, in two orders, is one walk, while two different
// sets, or two schemas, can never collide onto one answer.
const memo = new WeakMap<Schema, WeakMap<object, Map<string, ProjTree>>>();

export const diffReading = (
  doc: Doc, changes: ChangeSet, decorations?: readonly Decoration[], schema: Schema = defaultSchema,
): ProjTree => {
  // Decorations are caller state and change per keystroke on a live surface; a reading cached
  // across them would be served stale. Only the undecorated reading is cached -- which is the one
  // the CLI and the MCP door ask for, and the only one asked for repeatedly.
  if (decorations !== undefined) return project(doc, decorations, { changes, schema });
  const key = serializeChangeSet(changes);
  const perSchema = memo.get(schema) ?? new WeakMap<object, Map<string, ProjTree>>();
  const perDoc = perSchema.get(doc.store) ?? new Map<string, ProjTree>();
  const hit = perDoc.get(key);
  if (hit !== undefined) return hit;
  const tree = project(doc, undefined, { changes, schema });
  perDoc.set(key, tree);
  perSchema.set(doc.store, perDoc);
  memo.set(schema, perSchema);
  return tree;
};

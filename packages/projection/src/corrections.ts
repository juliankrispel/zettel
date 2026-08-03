import type { PositionId } from "@zettel/model";

export interface RawBlock {
  readonly id: PositionId;
  readonly blockType: string;
  readonly parent: PositionId | undefined;
  readonly checked?: boolean;
}

// Which block types may contain which. Absent key => leaf (contains no blocks).
// "root" is the implicit top level.
//
// NOTE (gesture authors): these corrections guarantee a valid *reading* of any
// doc -- every block gets a coherent parent, orphaned/cyclic/invalid parents
// promote to root -- NOT a gesture's intended *semantics*. Deleting a parent
// item's marker yields a valid reading (its child sub-list reads as a top-level
// list) that is the WRONG merge outcome; a gesture that needs a specific child
// outcome must compose the ops to achieve it (see the Backspace-merge deferral
// in view-dom's mount.ts).
// NOTE: "root" is declared vocabulary, not enforcement — `resolveParentDetailed` returns
// early for a block with no parent, so nothing consults this row. It is the answer to
// "what may a document contain" that the serializer and the input rules read.
export const CONTAINMENT: Readonly<Record<string, readonly string[]>> = {
  root: ["paragraph", "heading", "heading-2", "heading-3", "list", "ordered-list", "blockquote", "code"],
  list: ["list-item"],
  "ordered-list": ["list-item"],
  "list-item": ["paragraph", "heading", "heading-2", "heading-3", "list", "ordered-list", "code"],
  blockquote: ["paragraph", "heading", "heading-2", "heading-3", "list", "ordered-list"],
};

const canContain = (parentType: string, childType: string): boolean =>
  (CONTAINMENT[parentType] ?? []).includes(childType);

// Why `resolveParent` promoted a block to root, or "none" if its declared parent was
// honored as-is (or it had no declared parent to begin with). Exposed separately from
// the plain PositionId|undefined result (via `resolveParentDetailed` below) because the
// incremental projector's cycle-safe valve (Task 7, packages/projection/src/projector.ts)
// needs to distinguish "cycle" from the other two reasons: per ADR 005, only a cycle's
// root-promotion can ripple to blocks OUTSIDE the corrected block's own direct children
// (walking up ANY block's ancestor chain that passes through the cyclic pair also
// re-discovers the cycle, however far away that block sits) — orphaned-parent and
// invalid-nesting are both provably local: neither reads or changes anything about the
// corrected block's own `blockType`, so no other block's `resolveParent` computation
// (which only ever consults raw `blockType`/`parent` fields, never a corrected value)
// can be affected by them.
export type ParentCorrectionReason = "none" | "orphaned" | "cycle" | "invalid-nesting";

// Resolve a block's corrected parent id (or undefined = root), plus WHY (see
// `ParentCorrectionReason` above). Order: orphaned-parent -> cycle -> invalid-nesting.
// (invalid-nesting added in Task 3.) `resolveParent` below is the plain-result oracle,
// implemented in terms of this — identical behavior, reason just discarded.
export const resolveParentDetailed = (
  block: RawBlock, byId: ReadonlyMap<string, RawBlock>,
): { readonly parent: PositionId | undefined; readonly reason: ParentCorrectionReason } => {
  const key = (p: PositionId) => `${p.agent}:${p.counter}`;
  const p = block.parent;
  if (p === undefined) return { parent: undefined, reason: "none" };
  if (!byId.has(key(p))) return { parent: undefined, reason: "orphaned" }; // orphaned -> root
  // cycle: walk up; if we revisit `block`, break to root
  const seen = new Set<string>([key(block.id)]);
  let cur: PositionId | undefined = p;
  while (cur) {
    if (seen.has(key(cur))) return { parent: undefined, reason: "cycle" }; // cycle -> root
    seen.add(key(cur));
    cur = byId.get(key(cur))?.parent;
  }
  // invalid-nesting: check if parent can contain this block
  const parentBlock = byId.get(key(p));
  if (parentBlock && !canContain(parentBlock.blockType, block.blockType)) return { parent: undefined, reason: "invalid-nesting" }; // invalid nesting -> root
  return { parent: p, reason: "none" };
};

// Resolve a block's corrected parent id (or undefined = root). Pure oracle, unchanged
// behavior — `assembleForest`/`buildForest` (segment.ts) and `corrections` (repairs.ts)
// both still call this exact function.
export const resolveParent = (block: RawBlock, byId: ReadonlyMap<string, RawBlock>): PositionId | undefined =>
  resolveParentDetailed(block, byId).parent;

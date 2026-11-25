import type { PositionId } from "@zettel/model";

export interface RawBlock {
  readonly id: PositionId;
  readonly blockType: string;
  readonly parent: PositionId | undefined;
  readonly checked?: boolean;
  /** This whole block is gone: a DIFF READING is showing the passage a named write removed. */
  readonly removed?: true;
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
// early for a block with no parent, so nothing consults this row directly. It is the answer
// to "what may a document contain" that the serializer and the input rules read.
//
// `marginalia` (the end-of-doc comment region, @zettel/marginalia's MARGINALIA marker) was
// MISSING from this row until 2026-08-06, and was found as an ABSENCE rather than a bug:
// the shadow-container enclosure predicate (ADR 025) asked "can root contain this?" of
// every root block and reported `root > marginalia` on the live roadmap record. It was
// harmless — the predicate keys on "is a container KNOWN for this type", so an undeclared
// type is left alone rather than wrapped — but a vocabulary that is incomplete by accident
// will be incomplete again, which is what `root-vocabulary.test.ts` now pins.
export const CONTAINMENT: Readonly<Record<string, readonly string[]>> = {
  root: ["paragraph", "heading", "heading-2", "heading-3", "list", "ordered-list", "blockquote", "code", "details", "marginalia"],
  list: ["list-item"],
  "ordered-list": ["list-item"],
  "list-item": ["paragraph", "heading", "heading-2", "heading-3", "list", "ordered-list", "code"],
  blockquote: ["paragraph", "heading", "heading-2", "heading-3", "list", "ordered-list"],
  details: ["paragraph", "heading", "heading-2", "heading-3", "list", "ordered-list", "blockquote", "code", "details"],
};

export const canContain = (parentType: string, childType: string): boolean =>
  (CONTAINMENT[parentType] ?? []).includes(childType);

// The container a root-invalid block falls back to when its DECLARED parent carries no
// usable evidence (absent, or itself unable to contain the child). Keyed by child type;
// `list-item` is the only type root cannot contain today, so this has exactly one row.
// An unlisted type means "no container known" — the reading then leaves the block at
// root rather than inventing a wrapper, which is unreachable today but keeps the rule
// total by construction rather than by the vocabulary happening to line up.
export const DEFAULT_CONTAINER: Readonly<Record<string, string>> = { "list-item": "list" };

// The type of the shadow container that makes `childType` legal at root, or undefined if
// the child is already root-legal / no container is known. `declaredParentType` is the RAW
// markerType of the block's declared parent — live OR tombstoned. Recovering it through a
// tombstone is what lets a deleted `ordered-list` still read as an ordered list rather
// than degrading to a bullet list (docs/decisions/025). Pure, and a function of the
// block's own fields only, so it inherits `resolveParent`'s locality (ADR 005).
export const shadowTypeFor = (childType: string, declaredParentType: string | undefined): string | undefined => {
  if (canContain("root", childType)) return undefined;
  if (declaredParentType !== undefined && canContain(declaredParentType, childType)) return declaredParentType;
  return DEFAULT_CONTAINER[childType];
};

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

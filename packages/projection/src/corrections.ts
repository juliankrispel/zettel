import type { PositionId } from "@zettel/model";

export interface RawBlock { readonly id: PositionId; readonly blockType: string; readonly parent: PositionId | undefined }

// Which block types may contain which. Absent key => leaf (contains no blocks).
// "root" is the implicit top level.
export const CONTAINMENT: Readonly<Record<string, readonly string[]>> = {
  root: ["paragraph", "heading", "list", "blockquote"],
  list: ["list-item"],
  "list-item": ["paragraph", "list"],
  blockquote: ["paragraph", "heading", "list"],
};

const canContain = (parentType: string, childType: string): boolean =>
  (CONTAINMENT[parentType] ?? []).includes(childType);

// Resolve a block's corrected parent id (or undefined = root).
// Order: orphaned-parent -> cycle -> invalid-nesting. (invalid-nesting added in Task 3.)
export const resolveParent = (block: RawBlock, byId: ReadonlyMap<string, RawBlock>): PositionId | undefined => {
  const key = (p: PositionId) => `${p.agent}:${p.counter}`;
  const p = block.parent;
  if (p === undefined) return undefined;
  if (!byId.has(key(p))) return undefined; // orphaned -> root
  // cycle: walk up; if we revisit `block`, break to root
  const seen = new Set<string>([key(block.id)]);
  let cur: PositionId | undefined = p;
  while (cur) {
    if (seen.has(key(cur))) return undefined; // cycle -> root
    seen.add(key(cur));
    cur = byId.get(key(cur))?.parent;
  }
  // invalid-nesting: check if parent can contain this block
  const parentBlock = byId.get(key(p));
  if (parentBlock && !canContain(parentBlock.blockType, block.blockType)) return undefined; // invalid nesting -> root
  return p;
};

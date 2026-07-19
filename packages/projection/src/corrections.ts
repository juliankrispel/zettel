import { pidEquals, type PositionId } from "@zettel/model";

export interface RawBlock { readonly id: PositionId; readonly blockType: string; readonly parent: PositionId | undefined }

// Resolve a block's corrected parent id (or undefined = root).
// Order: orphaned-parent -> cycle. (invalid-nesting added in Task 3.)
export const resolveParent = (block: RawBlock, byId: ReadonlyMap<string, RawBlock>): PositionId | undefined => {
  const key = (p: PositionId) => `${p.agent}:${p.counter}`;
  let p = block.parent;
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
  return p;
};

import { attrsOf, pidEquals, project, type BlockNode, type ChildNode, type Doc, type PositionId, type Schema } from "@zettel/editor";
import { blocks } from "./vocabulary.js";

/** The kinds of list the kit tells apart: bulleted, numbered, and task (checkbox) lists. */
export type ListFamily = "bullet" | "ordered" | "task";

// A task item is a list item whose `checked` holds a boolean; any other stored value reads as no
// checkbox at all.
const isTaskItem = (item: BlockNode): boolean => attrsOf(item, blocks["list-item"])?.checked !== undefined;

/** The family of list `block` is: `"ordered"` for an ordered list; for a list, `"task"` when every
 *  item holds a boolean `checked`, `"bullet"` when none does or it has no items. Null for a list
 *  that mixes the two, and for a block that is no list. */
export const listFamilyOf = (block: BlockNode): ListFamily | null => {
  if (block.blockType === "ordered-list") return "ordered";
  if (block.blockType !== "list") return null;
  if (block.children.length === 0) return "bullet";
  if (block.children.every(isTaskItem)) return "task";
  if (!block.children.some(isTaskItem)) return "bullet";
  return null;
};

interface SiblingContext {
  readonly siblings: readonly ChildNode[] | readonly BlockNode[];
  readonly index: number;
}

const siblingContext = (
  siblings: readonly ChildNode[] | readonly BlockNode[],
  id: PositionId,
): SiblingContext | null => {
  for (let index = 0; index < siblings.length; index++) {
    const block = siblings[index]!;
    if (block.kind === "block" && pidEquals(block.id, id)) return { siblings, index };
    const nested = siblingContext(block.children, id);
    if (nested !== null) return nested;
  }
  return null;
};

/** The lists of one family drawn next to a block, as `adjacentCompatibleLists` finds them. */
export interface AdjacentCompatibleLists {
  /** The list just before the block, when it is of the family; else null. */
  readonly previous: PositionId | null;
  /** The lists of the family that follow the block in an unbroken run, in order. */
  readonly following: readonly PositionId[];
}

/** Compatible list containers immediately around the named non-container block. */
export const adjacentCompatibleLists = (
  doc: Doc,
  blockId: PositionId,
  family: ListFamily,
  schema: Schema,
): AdjacentCompatibleLists => {
  const context = siblingContext(project(doc, undefined, { schema }).children, blockId);
  if (context === null) return { previous: null, following: [] };
  const before = context.siblings[context.index - 1];
  const previous = before?.kind === "block" && listFamilyOf(before) === family ? before.id : null;
  const following: PositionId[] = [];
  for (let index = context.index + 1; index < context.siblings.length; index++) {
    const candidate = context.siblings[index]!;
    if (candidate.kind !== "block" || listFamilyOf(candidate) !== family) break;
    following.push(candidate.id);
  }
  return { previous, following };
};

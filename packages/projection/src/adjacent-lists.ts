import { defaultSchema, indent, offsetOf, pidEquals, spliceAt, type Allocator, type Doc, type Op, type PositionId, type Schema } from "@zettel/model";
import { project } from "./project.js";
import type { BlockNode, ChildNode } from "./tree.js";

export type ListFamily = "bullet" | "ordered" | "task";

// A task item is one whose `checked` attribute holds a boolean; any other stored value reads as
// no checkbox at all.
const isTaskItem = (item: BlockNode): boolean => typeof item.attrs?.["checked"] === "boolean";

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

export interface AdjacentCompatibleLists {
  readonly previous: PositionId | null;
  readonly following: readonly PositionId[];
}

/** Compatible list containers immediately around the named non-container block. */
export const adjacentCompatibleLists = (
  doc: Doc,
  blockId: PositionId,
  family: ListFamily,
  schema: Schema = defaultSchema,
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

/** Reparent every direct item from source into target, then retire the empty source marker. */
export const mergeListIntoOps = (
  doc: Doc,
  source: PositionId,
  target: PositionId,
  alloc: Pick<Allocator, "alloc">,
  schema: Schema = defaultSchema,
): Op[] => {
  const context = siblingContext(project(doc, undefined, { schema }).children, source);
  const block = context?.siblings[context.index];
  if (block?.kind !== "block" || listFamilyOf(block) === null) return [];
  const at = offsetOf(doc, source);
  if (at === null) return [];
  return [
    ...block.children.map((item) => indent(doc, item.id, target, alloc.alloc(1)[0]!)),
    spliceAt(doc, at, 1, undefined, undefined, undefined, alloc.alloc(1)[0]!),
  ];
};

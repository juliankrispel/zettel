import type { Attrs, PositionId, Props, SlotId } from "@zettel/model";
/** A stretch of a block's text whose characters carry the same marks. */
export interface TextNode {
  /** Tells it from the other inline nodes. */
  readonly kind: "text";
  /** The text. */
  readonly text: string;
  /** Its marks by name, each with its value (`true` for a mark without one), `class` where a
   *  decoration paints it, and the flags `ProjectOpts.showDeleted` and `changes` add. */
  readonly attrs: Attrs;
}
/** An inline object in a block's text. */
export interface InlineObjectNode {
  /** Tells it from the other inline nodes. */
  readonly kind: "inline-object";
  /** Its id. */
  readonly id: PositionId;
  /** Its type, as its definition names it. */
  readonly objectType: string;
  /** The values it was made with. */
  readonly props: Props;
}
/** An island in a block's text, with each slot read as a tree of its own. */
export interface IslandNode {
  /** Tells it from the other inline nodes. */
  readonly kind: "island";
  /** Its id. */
  readonly id: PositionId;
  /** Its type, as its definition names it. */
  readonly islandType: string;
  /** The values it was made with. */
  readonly props: Props;
  /** The attributes its type declares, each set (or else from `props`) with a value that fits;
   *  a name with neither is absent. */
  readonly attrs: Readonly<Record<string, unknown>>;
  /** Each slot's tree, by slot name. */
  readonly slots: Readonly<Record<SlotId, ProjTree>>;
}
/** What a block's text holds, in order: text, inline objects and islands. */
export type InlineNode = TextNode | InlineObjectNode | IslandNode;
/** One block of the tree: its type, its text as inline nodes, and the blocks inside it. */
export interface BlockNode {
  /** Tells it from a shadow container. */
  readonly kind: "block";
  /** Its type, as its definition names it. */
  readonly blockType: string;
  /** Its id: the id of its marker. */
  readonly id: PositionId;
  /** Its own text, in order. */
  readonly inline: readonly InlineNode[];
  /** The blocks drawn inside it, in order. */
  readonly children: readonly BlockNode[];
  /**
   * The attributes `blockType` declares in the reading's schema that are set on this block's
   * marker, as stored (not checked against the declared type). Absent when none is set, and
   * always absent on a block whose type the schema does not know.
   */
  readonly attrs?: Readonly<Record<string, unknown>>;
  /**
   * A block one of `ProjectOpts.changes`' writes removed, shown where it was. Absent in every
   * other reading, `showDeleted` included.
   */
  readonly removed?: true;
  /**
   * The schema of this reading does not know `blockType`. Such a block keeps its place and its
   * children; a surface decides how to show it. Absent on every block the schema knows.
   */
  readonly unknown?: true;
}
// A container the READING synthesizes so the projected tree satisfies the schema's nesting
// rules even when the record does not (e.g. a `list-item` whose `list` parent was tombstoned would
// otherwise sit at root, where no list-item may live). It corresponds to NO run in the
// record, so it deliberately has NO id-shaped field: there is no identity to mis-address,
// which makes wrong-referent use (offsetOf/addMark/handle against a dead marker)
// unconstructible rather than merely discouraged.
/** A container the reading adds where the document lacks one its blocks need (a list around
 *  list items whose list was deleted). It is no block of the document, so it has no id. */
export interface ShadowNode {
  /** Tells it from a block. */
  readonly kind: "shadow";
  /** The container's type. */
  readonly blockType: string;
  /** The blocks it holds. */
  readonly children: readonly BlockNode[];
}
/** A child of the tree's root: a block, or a container the reading added (`kind: "shadow"`). */
export type ChildNode = BlockNode | ShadowNode;
/** The tree `project` reads a document as: the top-level blocks, in order. */
export interface ProjTree {
  /** Tells it from a block. */
  readonly kind: "root";
  /** The top-level blocks, in order. */
  readonly children: readonly ChildNode[];
}

// The root children, asserting none of them is a shadow container. For callers that KNOW
// their document is well-formed — overwhelmingly tests with hand-built fixtures. It throws
// rather than filtering, because silently dropping a shadow would hide a repair the caller
// did not expect and turn a structural surprise into a missing-content mystery.
export const rootBlocks = (t: ProjTree): readonly BlockNode[] => {
  for (const c of t.children) {
    if (c.kind === "shadow") {
      throw new Error(`rootBlocks: this reading contains a ${c.blockType} shadow container (the document has containment damage); handle ChildNode explicitly`);
    }
  }
  return t.children as readonly BlockNode[];
};

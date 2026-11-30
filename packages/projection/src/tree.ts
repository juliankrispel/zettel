import type { Attrs, PositionId, Props, SlotId } from "@zettel/model";
export interface TextNode { readonly kind: "text"; readonly text: string; readonly attrs: Attrs }
export interface InlineObjectNode { readonly kind: "inline-object"; readonly id: PositionId; readonly objectType: string; readonly props: Props }
export interface IslandNode { readonly kind: "island"; readonly id: PositionId; readonly islandType: string; readonly props: Props; readonly attrs: Readonly<Record<string, unknown>>; readonly slots: Readonly<Record<SlotId, ProjTree>>; readonly grid?: readonly (readonly ProjTree[])[] }
export type InlineNode = TextNode | InlineObjectNode | IslandNode;
export interface BlockNode {
  readonly kind: "block";
  readonly blockType: string;
  readonly id: PositionId;
  readonly inline: readonly InlineNode[];
  readonly children: readonly BlockNode[];
  /**
   * The attributes `blockType` declares in the reading's schema that are set on this block's
   * marker, as stored (not checked against the declared type). Absent when none is set, and
   * always absent on a block whose type the schema does not know.
   */
  readonly attrs?: Readonly<Record<string, unknown>>;
  /**
   * The passage a named write REMOVED, shown by a diff reading at the boundary it used to hold.
   *
   * Absent everywhere else: the live reading has no such block, and neither does `showDeleted`,
   * whose contract is text with markers skipped.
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
export interface ShadowNode {
  readonly kind: "shadow";
  readonly blockType: string;
  readonly children: readonly BlockNode[];
}
export type ChildNode = BlockNode | ShadowNode;
export interface ProjTree { readonly kind: "root"; readonly children: readonly ChildNode[] }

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

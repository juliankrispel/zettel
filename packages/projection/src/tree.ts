import type { Attrs, PositionId, Props, SlotId } from "@zettel/model";
export interface TextNode { readonly kind: "text"; readonly text: string; readonly attrs: Attrs }
export interface InlineObjectNode { readonly kind: "inline-object"; readonly id: PositionId; readonly objectType: string; readonly props: Props }
export interface IslandNode { readonly kind: "island"; readonly id: PositionId; readonly islandType: string; readonly props: Props; readonly slots: Readonly<Record<SlotId, ProjTree>>; readonly grid?: readonly (readonly ProjTree[])[] }
export type InlineNode = TextNode | InlineObjectNode | IslandNode;
export interface BlockNode {
  readonly kind: "block";
  readonly blockType: string;
  readonly id: PositionId;
  readonly inline: readonly InlineNode[];
  readonly children: readonly BlockNode[];
  readonly checked?: boolean;
}
export interface ProjTree { readonly kind: "root"; readonly children: readonly BlockNode[] }

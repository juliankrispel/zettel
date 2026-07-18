import type { PositionId } from "@zettel/model";
export interface TextNode { readonly kind: "text"; readonly text: string }
export interface BlockNode { readonly kind: "block"; readonly blockType: string; readonly id: PositionId; readonly children: readonly TextNode[] }
export interface ProjTree { readonly kind: "root"; readonly children: readonly BlockNode[] }

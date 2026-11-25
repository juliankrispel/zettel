export interface Span {
  readonly type: "bold" | "italic" | "underline" | "strikethrough" | "link" | "code";
  readonly from: number; // inclusive, in the block's local plain-text offset space
  readonly to: number; // exclusive
  readonly value?: string; // link href
}
export interface Inline {
  readonly text: string; // formatting stripped to plain text
  readonly spans: readonly Span[];
}

export type Block =
  | { readonly kind: "heading"; readonly level: number; readonly inline: Inline }
  | { readonly kind: "paragraph"; readonly inline: Inline }
  | { readonly kind: "blockquote"; readonly inline: Inline }
  | { readonly kind: "code"; readonly lang: string | undefined; readonly text: string }
  | { readonly kind: "image"; readonly alt: string; readonly src: string }
  | { readonly kind: "list"; readonly ordered: boolean; readonly items: readonly ListItem[] };

export interface ListItem {
  readonly checked?: boolean; // GFM task-list item when present
  readonly inline: Inline; // the item's own one-line content
  readonly children: readonly Block[]; // nested lists
}

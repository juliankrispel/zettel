export type Span = { readonly from: number; readonly to: number } & ( // [from, to) in the block's local plain-text offset space
  | { readonly type: "bold" | "italic" | "underline" | "strikethrough" | "link" | "code"; readonly value?: string } // value: link href
  // A host mark, written with the delimiters its writer gave. `value` names the mark and its value,
  // so only runs of the same mark with the same value are merged.
  | { readonly type: "host"; readonly value: string; readonly open: string; readonly close: string });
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
  | { readonly kind: "table"; readonly header: readonly Inline[]; readonly rows: readonly (readonly Inline[])[]; readonly raw?: string }
  | { readonly kind: "list"; readonly ordered: boolean; readonly items: readonly ListItem[] }
  // Markdown a host's block writer already wrote, written as is.
  | { readonly kind: "raw"; readonly text: string };

export interface ListItem {
  readonly checked?: boolean; // GFM task-list item when present
  readonly inline: Inline; // the item's own one-line content
  readonly children: readonly Block[]; // nested lists
}

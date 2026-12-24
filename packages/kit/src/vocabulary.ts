// The kit's vocabulary, written as schema data. It reproduces the nesting and mark edge behaviour
// that were hard-coded before, row for row; tests pin it against those tables.
import { defineBlock, defineMark } from "@zettel/editor";

export const HEADINGS = ["heading", "heading-2", "heading-3"] as const;

/** Each definition by name, keeping what it declares; `code` is both a block and a mark. */
export const blocks = {
  paragraph: defineBlock("paragraph"),
  heading: defineBlock("heading"),
  "heading-2": defineBlock("heading-2"),
  "heading-3": defineBlock("heading-3"),
  code: defineBlock("code", { multiline: true, attrs: { lang: "string" } }),
  list: defineBlock("list", { text: false, contains: ["list-item"], dissolves: true }),
  "ordered-list": defineBlock("ordered-list", { text: false, contains: ["list-item"], attrs: { start: "number" }, dissolves: true }),
  "list-item": defineBlock("list-item", {
    contains: ["paragraph", ...HEADINGS, "list", "ordered-list", "code"],
    attrs: { checked: "boolean" },
    defaultContainer: "list",
    dissolves: true,
  }),
  blockquote: defineBlock("blockquote", { contains: ["paragraph", ...HEADINGS, "list", "ordered-list"] }),
  details: defineBlock("details", {
    contains: ["paragraph", ...HEADINGS, "list", "ordered-list", "blockquote", "code", "details"],
  }),
};
/** The kit's marks by name, keeping what each declares: a host passes one to `toggleMark` or a
 *  view. A link carries its URL as its value. */
export const marks = {
  bold: defineMark("bold", { expands: true }),
  italic: defineMark("italic", { expands: true }),
  underline: defineMark("underline", { expands: true }),
  strikethrough: defineMark("strikethrough", { expands: true }),
  link: defineMark("link", { expands: false, value: "string" }),
  code: defineMark("code", { expands: false }),
};

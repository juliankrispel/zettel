// The kit's vocabulary, written as schema data. It reproduces the nesting and mark edge behaviour
// that were hard-coded before, row for row; tests pin it against those tables.
import { defineBlock, defineInlineObject, defineMark } from "@zettel/editor";

const HEADINGS = ["heading", "heading-2", "heading-3"] as const;

/** Each definition by name, keeping what it declares; `code` is both a block and a mark. */
export const blocks = {
  paragraph: defineBlock("paragraph"),
  heading: defineBlock("heading"),
  "heading-2": defineBlock("heading-2"),
  "heading-3": defineBlock("heading-3"),
  code: defineBlock("code", { multiline: true, attrs: { lang: "string" } }),
  list: defineBlock("list", { text: false, contains: ["list-item"] }),
  "ordered-list": defineBlock("ordered-list", { text: false, contains: ["list-item"], attrs: { start: "number" } }),
  "list-item": defineBlock("list-item", {
    contains: ["paragraph", ...HEADINGS, "list", "ordered-list", "code"],
    attrs: { checked: "boolean" },
    defaultContainer: "list",
  }),
  blockquote: defineBlock("blockquote", { contains: ["paragraph", ...HEADINGS, "list", "ordered-list"] }),
  details: defineBlock("details", {
    contains: ["paragraph", ...HEADINGS, "list", "ordered-list", "blockquote", "code", "details"],
  }),
};
export const marks = {
  bold: defineMark("bold", { expands: true }),
  italic: defineMark("italic", { expands: true }),
  underline: defineMark("underline", { expands: true }),
  strikethrough: defineMark("strikethrough", { expands: true }),
  link: defineMark("link", { expands: false, value: "string" }),
  code: defineMark("code", { expands: false }),
  // A reference to one block, not a style. Expanding, a mark over an empty block's marker ends
  // at the doc's end and swallows whatever is appended next; non-expanding keeps both ends on
  // the marker itself.
  "in-reply-to": defineMark("in-reply-to", { expands: false }),
  // A proposal's span: typing at either edge must not grow what the proposal covers.
  "suggest-insert": defineMark("suggest-insert", { expands: false }),
  "suggest-delete": defineMark("suggest-delete", { expands: false }),
};
export const inlineObjects = {
  mention: defineInlineObject("mention", { props: { seat: "string" } }),
};

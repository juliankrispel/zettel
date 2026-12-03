// The vocabulary the editor ships with, written as schema data. It reproduces the nesting and
// mark edge behaviour that were hard-coded before, row for row; tests pin it against those tables.
import { createSchema, defineBlock, defineInlineObject, defineMark, type Definition, type Schema } from "./schema.js";

const HEADINGS = ["heading", "heading-2", "heading-3"] as const;

// Each default definition by name, keeping what it declares; `code` is both a block and a mark.
export const defaultBlocks = {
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
export const defaultMarks = {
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
export const defaultInlineObjects = {
  mention: defineInlineObject("mention", { props: { seat: "string" } }),
};

export const defaultDefinitions: readonly Definition[] = [
  ...Object.values(defaultBlocks), ...Object.values(defaultMarks), ...Object.values(defaultInlineObjects),
];

export const defaultSchema: Schema = createSchema({
  name: "zettel-default",
  version: 1,
  textBlock: "paragraph",
  root: ["paragraph", ...HEADINGS, "list", "ordered-list", "blockquote", "code", "details"],
  use: defaultDefinitions,
});

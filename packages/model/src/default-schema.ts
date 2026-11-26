// The vocabulary the editor ships with, written as schema data. It reproduces the nesting and
// mark edge behaviour that were hard-coded before, row for row; tests pin it against those tables.
import { createSchema, defineBlock, defineInlineObject, defineMark, type Definition, type Schema } from "./schema.js";

const HEADINGS = ["heading", "heading-2", "heading-3"] as const;

export const defaultDefinitions: readonly Definition[] = [
  defineBlock("paragraph"),
  defineBlock("heading"),
  defineBlock("heading-2"),
  defineBlock("heading-3"),
  defineBlock("code", { attrs: { lang: "string" } }),
  defineBlock("list", { text: false, contains: ["list-item"] }),
  defineBlock("ordered-list", { text: false, contains: ["list-item"], attrs: { start: "number" } }),
  defineBlock("list-item", {
    contains: ["paragraph", ...HEADINGS, "list", "ordered-list", "code"],
    attrs: { checked: "boolean" },
    defaultContainer: "list",
  }),
  defineBlock("blockquote", { contains: ["paragraph", ...HEADINGS, "list", "ordered-list"] }),
  defineBlock("details", {
    contains: ["paragraph", ...HEADINGS, "list", "ordered-list", "blockquote", "code", "details"],
  }),

  defineMark("bold", { expands: true }),
  defineMark("italic", { expands: true }),
  defineMark("underline", { expands: true }),
  defineMark("strikethrough", { expands: true }),
  defineMark("link", { expands: false, value: "string" }),
  defineMark("code", { expands: false }),
  defineMark("in-reply-to", { expands: false }),
  defineMark("suggest-insert", { expands: false }),
  defineMark("suggest-delete", { expands: false }),

  defineInlineObject("mention", { props: { seat: "string" } }),
];

export const defaultSchema: Schema = createSchema({
  name: "zettel-default",
  version: 1,
  textBlock: "paragraph",
  root: ["paragraph", ...HEADINGS, "list", "ordered-list", "blockquote", "code", "details"],
  use: defaultDefinitions,
});

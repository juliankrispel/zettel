import { expect, test } from "vitest";
import { schemaOf } from "@zettel/editor";
import { kit } from "./index.js";
import { kitDefinitions as defaultDefinitions } from "@zettel/test-islands";

const defaultSchema = schemaOf(kit);

// What the default schema declared before it moved into the kit, which `schemaOf(kit)` now derives
// from the kit's text block, views and view-less definitions.
test("schemaOf(kit) declares the default schema's blocks, marks, inline objects and root", () => {
  const { data } = defaultSchema;
  expect(Object.keys(data.blocks).sort()).toEqual(["blockquote", "code", "details", "heading", "heading-2", "heading-3", "list", "list-item", "ordered-list", "paragraph"]);
  // `in-reply-to`, `suggest-insert` and `suggest-delete` moved to @zettel/review.
  expect(Object.keys(data.marks).sort()).toEqual(["bold", "code", "italic", "link", "strikethrough", "underline"]);
  expect(Object.keys(data.inlineObjects)).toEqual(["mention"]);
  expect([...data.root].sort()).toEqual(["paragraph", "heading", "heading-2", "heading-3", "list", "ordered-list", "blockquote", "code", "details"].sort());
  expect(Object.keys(data.islands)).toEqual([]);
});

// The edge rule each name had in the fixed table the default schema replaced: these were
// non-expanding, and every other name got the expanding default. The fixed table's other three
// names, `in-reply-to`, `suggest-insert` and `suggest-delete`, are @zettel/review's now, and its
// marks.test.ts pins them.
const FIXED = { startBias: "before", endBias: "after" } as const;
const EXPANDING = { startBias: "after", endBias: "before" } as const;
const previousRules: Record<string, typeof FIXED | typeof EXPANDING> = {
  link: FIXED, code: FIXED, blockType: FIXED, parent: FIXED, checked: FIXED, start: FIXED,
  bold: EXPANDING, italic: EXPANDING, underline: EXPANDING, strikethrough: EXPANDING,
  class: EXPANDING, "never-declared": EXPANDING,
};

test("mark edge rules match the previous fixed table, except lang", () => {
  for (const [n, rule] of Object.entries(previousRules)) expect([n, defaultSchema.markBias(n)]).toEqual([n, rule]);
});

test("lang is an attribute, so it no longer expands", () => {
  expect(defaultSchema.markBias("lang")).toEqual({ startBias: "before", endBias: "after" });
});

test("code is both a block and a mark, and they are different kinds", () => {
  expect(defaultSchema.block("code")?.kind).toBe("block");
  expect(defaultSchema.mark("code")?.kind).toBe("mark");
  expect(defaultDefinitions.filter((d) => d.name === "code").map((d) => d.kind).sort()).toEqual(["block", "mark"]);
});

test("the schema is named, versioned, and writes text into paragraphs", () => {
  expect([defaultSchema.name, defaultSchema.version, defaultSchema.textBlock]).toEqual(["zettel", 1, "paragraph"]);
});

test("lists hold list items rather than text; every other block holds text", () => {
  for (const [name, spec] of Object.entries(defaultSchema.data.blocks)) {
    expect([name, spec.text]).toEqual([name, name !== "list" && name !== "ordered-list"]);
  }
});

test("mention is an inline object with a seat", () => {
  expect(defaultSchema.data.inlineObjects["mention"]).toEqual({ props: { seat: "string" } });
});

test("attributes: lang, start, checked, and none on any other block", () => {
  const expected: Record<string, readonly string[]> = { code: ["lang"], "ordered-list": ["start"], "list-item": ["checked"] };
  const names = Object.keys(defaultSchema.data.blocks);
  for (const name of names) expect([name, defaultSchema.attrNamesOf(name)]).toEqual([name, expected[name] ?? []]);
});

import { expect, test } from "vitest";
import { defaultDefinitions, defaultSchema } from "./default-schema.js";
import { configFor, markConfig } from "./marks.js";

test("mark edge rules match markConfig, except lang", () => {
  const names = [...Object.keys(markConfig), "bold", "italic", "underline", "strikethrough", "island-retire", "class", "never-declared"];
  for (const n of names) expect([n, defaultSchema.markBias(n)]).toEqual([n, configFor(n)]);
});

test("lang is an attribute, so it no longer expands", () => {
  expect(configFor("lang")).toEqual({ startBias: "after", endBias: "before" });
  expect(defaultSchema.markBias("lang")).toEqual({ startBias: "before", endBias: "after" });
});

test("code is both a block and a mark, and they are different kinds", () => {
  expect(defaultSchema.block("code")?.kind).toBe("block");
  expect(defaultSchema.mark("code")?.kind).toBe("mark");
  expect(defaultDefinitions.filter((d) => d.name === "code").map((d) => d.kind).sort()).toEqual(["block", "mark"]);
});

test("the schema is named, versioned, and writes text into paragraphs", () => {
  expect([defaultSchema.name, defaultSchema.version, defaultSchema.textBlock]).toEqual(["zettel-default", 1, "paragraph"]);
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
  expect(names.length).toBe(10);
  for (const name of names) expect([name, defaultSchema.attrNamesOf(name)]).toEqual([name, expected[name] ?? []]);
});

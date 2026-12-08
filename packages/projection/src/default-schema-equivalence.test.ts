import { expect, test } from "vitest";
import { ROOT } from "@zettel/model";
import { schemaOf } from "@zettel/editor";
import { kit } from "@zettel/kit";

const defaultSchema = schemaOf(kit);

// A FROZEN SNAPSHOT of the pre-schema tables, copied verbatim from corrections.ts before they were
// deleted. The projection now reads its nesting from the schema; these literals are the record of
// what it read before, so the default schema can be held to them row for row. Never edit them to
// follow a schema change: a difference here is a behaviour change and must be decided as one.
const CONTAINMENT: Readonly<Record<string, readonly string[]>> = {
  root: ["paragraph", "heading", "heading-2", "heading-3", "list", "ordered-list", "blockquote", "code", "details"],
  list: ["list-item"],
  "ordered-list": ["list-item"],
  "list-item": ["paragraph", "heading", "heading-2", "heading-3", "list", "ordered-list", "code"],
  blockquote: ["paragraph", "heading", "heading-2", "heading-3", "list", "ordered-list"],
  details: ["paragraph", "heading", "heading-2", "heading-3", "list", "ordered-list", "blockquote", "code", "details"],
};
const DEFAULT_CONTAINER: Readonly<Record<string, string>> = { "list-item": "list" };
const oldCanContain = (parentType: string, childType: string): boolean =>
  (CONTAINMENT[parentType] ?? []).includes(childType);

// Ordinary names only: the old lookup throws on prototype keys, which the schema tests pin separately.
const types = [...new Set([
  ...Object.keys(CONTAINMENT), ...Object.values(CONTAINMENT).flat(),
  ...Object.keys(defaultSchema.data.blocks), "no-such-type",
])];

test("the default schema allows exactly the nesting CONTAINMENT allowed", () => {
  for (const parent of types) for (const child of types) {
    expect([parent, child, defaultSchema.canContain(parent === "root" ? ROOT : parent, child)])
      .toEqual([parent, child, oldCanContain(parent, child)]);
  }
});

test("default containers match", () => {
  for (const t of types) expect([t, defaultSchema.defaultContainerOf(t)]).toEqual([t, DEFAULT_CONTAINER[t]]);
});

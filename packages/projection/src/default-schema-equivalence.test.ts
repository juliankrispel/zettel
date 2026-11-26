import { expect, test } from "vitest";
import { defaultSchema, ROOT } from "@zettel/model";
import { CONTAINMENT, DEFAULT_CONTAINER, canContain } from "./corrections.js";

// Ordinary names only: the old lookup throws on prototype keys, which the schema tests pin separately.
const types = [...new Set([...Object.keys(CONTAINMENT), ...Object.values(CONTAINMENT).flat(), "no-such-type"])];

test("the default schema allows exactly the nesting CONTAINMENT allows", () => {
  for (const parent of types) for (const child of types) {
    expect([parent, child, defaultSchema.canContain(parent === "root" ? ROOT : parent, child)])
      .toEqual([parent, child, canContain(parent, child)]);
  }
});

test("default containers match", () => {
  for (const t of types) expect([t, defaultSchema.defaultContainerOf(t)]).toEqual([t, DEFAULT_CONTAINER[t]]);
});

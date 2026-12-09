import { expect, test } from "vitest";
import { fallbackCollector } from "./fallback.js";

// The first two layer and reason values below are illustrative; `sumtree.ts` emits the third
// exactly (its `multi-leaf-span` decline from `tryFastSplice` paired with `scattered-revive`
// from `tryFastRangeDelete`).
test("a collector counts fallbacks and keeps them per layer", () => {
  const c = fallbackCollector();
  expect(c.count()).toBe(0);

  c.sink({ layer: "threads", reason: "unlisted-shape" });
  c.sink({ layer: "threads", reason: "mark-log-changed" });
  c.sink({ layer: "sumtree", reason: "multi-leaf-span+scattered-revive" });

  expect(c.count()).toBe(3);
  expect(c.byLayer().get("threads")).toBe(2);
  expect(c.byLayer().get("sumtree")).toBe(1);
  expect(c.all().map((f) => f.reason)).toEqual(["unlisted-shape", "mark-log-changed", "multi-leaf-span+scattered-revive"]);
});

// A gate asserts zero. It must be able to distinguish "nothing happened" from "nothing was
// reported" -- which is why every layer also gets a positive control.
test("an untouched collector reports zero for an unknown layer rather than throwing", () => {
  const c = fallbackCollector();
  expect(c.byLayer().get("never-ran")).toBeUndefined();
  expect(c.count()).toBe(0);
});

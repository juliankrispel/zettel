import { expect, test } from "vitest";
import { fallbackCollector } from "./fallback.js";

// The layers and reasons below are ones that ACTUALLY SHIP -- `threads.ts` emits both of the first
// two, and `sumtree.ts` emits that exact positional composite (its `multi-leaf-span` decline from
// `tryFastSplice` paired with `scattered-revive` from `tryFastRangeDelete`). Corrected 2026-08-03:
// the previous version invented `"revive-splice"`, which no layer has ever emitted. A seam's own
// test is where a reader looks to see what the seam carries, so a made-up example there teaches
// the wrong vocabulary -- cheap to get right, and this file is the only place it costs nothing.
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
// reported" -- which is why every layer also gets a positive control (Task 9).
test("an untouched collector reports zero for an unknown layer rather than throwing", () => {
  const c = fallbackCollector();
  expect(c.byLayer().get("never-ran")).toBeUndefined();
  expect(c.count()).toBe(0);
});

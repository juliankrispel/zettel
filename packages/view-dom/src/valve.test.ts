import { test, expect } from "vitest";
import { chooseRange } from "./valve.js";
import type { StaticRangeLike } from "./range.js";

// Pure function -- plain objects stand in for StaticRangeLike, no DOM needed.
const fakeRange = (tag: string): StaticRangeLike =>
  ({ startContainer: { tag } as unknown as Node, startOffset: 0, endContainer: { tag } as unknown as Node, endOffset: 0 });

test("exactly one target range: used directly, source 'target'", () => {
  const r = fakeRange("one");
  expect(chooseRange([r], null)).toEqual({ range: r, source: "target" });
});

test("more than one target range: first one used, source 'multi-first' (counted)", () => {
  const first = fakeRange("first");
  const second = fakeRange("second");
  expect(chooseRange([first, second], null)).toEqual({ range: first, source: "multi-first" });
});

test("zero target ranges with a live selection: falls back to it, source 'fallback'", () => {
  const sel = fakeRange("selection");
  expect(chooseRange([], sel)).toEqual({ range: sel, source: "fallback" });
});

test("zero target ranges and no selection: falls back to null, source 'fallback'", () => {
  expect(chooseRange([], null)).toEqual({ range: null, source: "fallback" });
});

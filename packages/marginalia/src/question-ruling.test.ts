import { apply, arrayStore, attributesAt, createAllocator, marker, text, tx, type Doc, type PositionId } from "@zettel/model";
import { questionMarkOps } from "./comments.js";
import { expect, test } from "vitest";

// One paragraph at offset 0 (its marker), text "opt" at 1..4.
const seed = (agent: string): { doc: Doc; markerId: PositionId } => {
  const alloc = createAllocator(agent);
  const markerId = alloc.alloc(1)[0]!;
  const doc: Doc = { store: arrayStore([marker(markerId, "list-item"), text(alloc.alloc(3)[0]!, "opt")]), markOps: [] };
  return { doc, markerId };
};

test("with no incumbent claim, it is a bare add — one op, no retirement", () => {
  const { doc, markerId } = seed("aaa");
  const alloc = createAllocator("aaa");
  const ops = questionMarkOps(doc, alloc, { markerOffset: 0, markerId }, "status", "decided");
  expect(ops).toHaveLength(1);
  const after = apply(doc, tx({ origin: "mark", agent: "aaa" }, ...ops));
  expect(attributesAt(after, 0)["status"]).toBe("decided");
});

// THE ROW 47 GATE, at builder granularity. `aaa` sorts BELOW `zzz`, so a bare add could never win.
test("a lower-sorting seat that rules LAST is the seat the reading shows", () => {
  const { doc, markerId } = seed("aaa");
  const high = createAllocator("zzz");
  const first = apply(doc, tx({ origin: "mark", agent: "zzz" },
    ...questionMarkOps(doc, high, { markerOffset: 0, markerId }, "chosen", true)));
  expect(attributesAt(first, 0)["chosen"]).toBe(true);

  const low = createAllocator("aaa");
  const ops = questionMarkOps(first, low, { markerOffset: 0, markerId }, "chosen", false);
  expect(ops.length).toBeGreaterThan(1); // a retirement, then the add
  const second = apply(first, tx({ origin: "mark", agent: "aaa" }, ...ops));
  expect(attributesAt(second, 0)["chosen"]).toBe(false);
});

// A THIRD act after `zzz` wins is load-bearing: `aaa` then `zzz` (low-then-high) is winnable
// by a bare add on `pidCompare` alone and proves nothing about retirement (that was the
// decorative half — a review caught it). Only `zzz` then `aaa` (high-then-low) requires the
// retire branch, since a bare add from the lower-sorting seat can never outrank a live
// higher-sorting incumbent. This test now exercises both directions.
test("marks keep changing hands in both directions, including the retirement-requiring one", () => {
  const { doc, markerId } = seed("aaa");
  const low = createAllocator("aaa");
  const a = apply(doc, tx({ origin: "mark", agent: "aaa" },
    ...questionMarkOps(doc, low, { markerOffset: 0, markerId }, "chosen", false)));
  const high = createAllocator("zzz");
  const b = apply(a, tx({ origin: "mark", agent: "zzz" },
    ...questionMarkOps(a, high, { markerOffset: 0, markerId }, "chosen", true)));
  expect(attributesAt(b, 0)["chosen"]).toBe(true);

  // `aaa` rules again, displacing `zzz`'s now-incumbent claim — unreachable without retirement.
  const ops = questionMarkOps(b, low, { markerOffset: 0, markerId }, "chosen", false);
  expect(ops.length).toBeGreaterThan(1); // a retirement, then the add
  const c = apply(b, tx({ origin: "mark", agent: "aaa" }, ...ops));
  expect(attributesAt(c, 0)["chosen"]).toBe(false);
});

// tools/newsprint/web/rail.test.ts
import { test, expect } from "vitest";
import { unionBox, placeCards } from "./rail.ts";

// F1, as a pure function: an anchor split across 11 sibling spans has ONE box, and it is the
// union. jsdom reports every rect as zero, so the geometry itself is gated in Chromium
// (e2e/conversation.e2e.ts) -- what is testable here is the arithmetic, fed the numbers a real
// browser produced on the homepage record.
//
// Fed in NON-document order on purpose (round-1 review, minor finding): three already-sorted,
// already-adjacent rects can't tell a true min/max union apart from a cheaper "first.top /
// last.bottom" -- both give the same answer when the array already arrives in reading order.
// Scrambling the order is what makes this gate able to say the implementation is a real union.
test("the union spans every painted fragment, not the first — fed out of document order", () => {
  const rects = [
    { top: 970, bottom: 993, height: 23 },
    { top: 924, bottom: 947, height: 23 },
    { top: 947, bottom: 970, height: 23 },
  ];
  expect(unionBox(rects)).toEqual({ top: 924, bottom: 993 });
});

// A whitespace-only span paints no box in Blink (row 16's failure class, met again in the
// probe). A zero-height rect must not drag the union up.
test("zero-height fragments are ignored, not averaged in", () => {
  expect(unionBox([{ top: 0, bottom: 0, height: 0 }, { top: 500, bottom: 523, height: 23 }]))
    .toEqual({ top: 500, bottom: 523 });
});

test("no measurable fragment yields null — never 0", () => {
  expect(unionBox([])).toBe(null);
  expect(unionBox([{ top: 0, bottom: 0, height: 0 }])).toBe(null);
});

test("cards are placed from their union tops, in order, without overlapping", () => {
  const boxes = new Map([["a", { top: 100, bottom: 120 }], ["b", { top: 110, bottom: 130 }]]);
  const heights = new Map([["a", 60], ["b", 60]]);
  const placed = placeCards(boxes, ["a", "b"], heights, null, 8);
  expect(placed[0]!.y).toBe(100);
  expect(placed[1]!.y).toBeGreaterThanOrEqual(placed[0]!.y + 60 + 8);
});

test("an unmeasurable thread is not placed at 0 — it is not placed at all", () => {
  const placed = placeCards(new Map([["a", { top: 300, bottom: 320 }]]), ["ghost", "a"], new Map([["a", 40], ["ghost", 40]]), null, 8);
  expect(placed.map((p) => p.id)).toEqual(["a"]);
});

// `layoutRail`'s own contract (packages/marginalia/src/layout.ts): input MUST be sorted
// ascending by anchorY. `placeCards`'s `.sort(...)` before calling it is what upholds that
// contract on `layoutRail`'s behalf -- every test above hands `order` already in ascending
// anchorY order, so deleting the sort would go unnoticed by them (round-1 review, important
// finding 1). `order` here lists "b" (the LOWER anchor) before "a" (the higher one) on purpose.
test("cards are placed in ascending anchorY order even when `order` lists them out of order", () => {
  const boxes = new Map([["a", { top: 100, bottom: 120 }], ["b", { top: 200, bottom: 220 }]]);
  const heights = new Map([["a", 60], ["b", 60]]);
  const placed = placeCards(boxes, ["b", "a"], heights, null, 8); // "b" (anchorY 200) listed FIRST
  expect(placed.map((p) => p.id)).toEqual(["a", "b"]);
  expect(placed[0]!.y).toBeLessThan(placed[1]!.y);
});

// The `active` parameter (round-1 review, important finding 2): `layoutRail`'s contract says
// "at most one card is active; it pins to its exact anchorY" while its neighbours pack around
// it. Three anchors close enough to collide if placed naively: without the pin, "b" would be
// pushed down to clear "a" by `gap`; with "b" active, "b" holds its own anchorY exactly and "a"
// (above) and "c" (below) are the ones that move to clear it instead.
test("an active card pins to its own anchorY; its neighbours pack around it", () => {
  const boxes = new Map([
    ["a", { top: 100, bottom: 120 }],
    ["b", { top: 110, bottom: 130 }],
    ["c", { top: 115, bottom: 135 }],
  ]);
  const heights = new Map([["a", 60], ["b", 60], ["c", 60]]);
  const placed = placeCards(boxes, ["a", "b", "c"], heights, "b", 8);
  const y = new Map(placed.map((p) => [p.id, p.y]));
  expect(y.get("b")).toBe(110); // pinned exactly at its own anchorY, not packed
  expect(y.get("a")!).toBeLessThanOrEqual(110 - 60 - 8); // pushed UP to clear b by the gap
  expect(y.get("c")!).toBeGreaterThanOrEqual(110 + 60 + 8); // pushed DOWN to clear b by the gap
});

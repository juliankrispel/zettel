// tools/newsprint/web/rail.test.ts
import { test, expect } from "vitest";
import { unionBox, placeCards } from "./rail.ts";

// F1, as a pure function: an anchor split across 11 sibling spans has ONE box, and it is the
// union. jsdom reports every rect as zero, so the geometry itself is gated in Chromium
// (e2e/conversation.e2e.ts) -- what is testable here is the arithmetic, fed the numbers a real
// browser produced on the homepage record.
test("the union spans every painted fragment, not the first", () => {
  const rects = [
    { top: 924, bottom: 947, height: 23 },
    { top: 947, bottom: 970, height: 23 },
    { top: 970, bottom: 993, height: 23 },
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

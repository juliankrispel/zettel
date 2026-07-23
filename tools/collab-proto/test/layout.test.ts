import { test } from "node:test";
import assert from "node:assert/strict";
import { layoutRail, type Card } from "../src/layout.ts";

// The margin-rail layout (sneakernet-collab § 6): a PURE function that turns
// comment-card anchors into non-overlapping y-positions. The tests ARE the
// deliverable — they pin every branch of the algorithm.

const y = (cards: readonly Card[], gap: number): Record<string, number> =>
  Object.fromEntries(layoutRail(cards, gap).map((p) => [p.id, p.y]));

test("empty input yields empty output", () => {
  assert.deepEqual(layoutRail([], 8), []);
});

test("a single card sits exactly at its anchor", () => {
  assert.deepEqual(layoutRail([{ id: "a", anchorY: 42, height: 30 }], 8), [{ id: "a", y: 42 }]);
});

test("cards that already clear each other stay at their anchors", () => {
  const cards: Card[] = [
    { id: "a", anchorY: 0, height: 30 },
    { id: "b", anchorY: 100, height: 30 },
  ];
  assert.deepEqual(y(cards, 8), { a: 0, b: 100 });
});

test("overlap pushes the lower card down by height + gap", () => {
  const cards: Card[] = [
    { id: "a", anchorY: 0, height: 30 },
    { id: "b", anchorY: 10, height: 30 },
  ];
  // b wants 10 but a's bottom (30) + gap (8) = 38 wins
  assert.deepEqual(y(cards, 8), { a: 0, b: 38 });
});

test("two cards sharing one anchorY stack: second is pushed to height + gap", () => {
  const cards: Card[] = [
    { id: "a", anchorY: 0, height: 20 },
    { id: "b", anchorY: 0, height: 20 },
  ];
  assert.deepEqual(y(cards, 5), { a: 0, b: 25 });
});

test("a chain of overlaps cascades down", () => {
  const cards: Card[] = [
    { id: "a", anchorY: 0, height: 20 },
    { id: "b", anchorY: 5, height: 20 },
    { id: "c", anchorY: 10, height: 20 },
  ];
  // a=0, b=max(5, 28)=28, c=max(10, 56)=56
  assert.deepEqual(y(cards, 8), { a: 0, b: 28, c: 56 });
});

test("an active card is pinned exactly at its anchor and neighbours relax BOTH ways", () => {
  const cards: Card[] = [
    { id: "a", anchorY: 0, height: 40 },
    { id: "b", anchorY: 45, height: 40, active: true },
    { id: "c", anchorY: 50, height: 40 },
  ];
  // b pinned at 45. Below: c=max(50, 45+40+10=95)=95. Above: a=min(0, 45-10-40=-5)=-5.
  assert.deepEqual(y(cards, 10), { a: -5, b: 45, c: 95 });
});

test("an above-neighbour that already clears the active card stays at its anchor", () => {
  const cards: Card[] = [
    { id: "a", anchorY: 0, height: 20 },
    { id: "b", anchorY: 200, height: 40, active: true },
    { id: "c", anchorY: 205, height: 40 },
  ];
  // a already clears b (0+20+10 <= 200), so a stays. c is pushed below b.
  assert.deepEqual(y(cards, 10), { a: 0, b: 200, c: 250 });
});

test("the active card at index 0 pins and only pushes downward", () => {
  const cards: Card[] = [
    { id: "a", anchorY: 30, height: 20, active: true },
    { id: "b", anchorY: 35, height: 20 },
  ];
  assert.deepEqual(y(cards, 5), { a: 30, b: 55 });
});

test("the active card at the last index pins and only relaxes upward", () => {
  const cards: Card[] = [
    { id: "a", anchorY: 40, height: 20 },
    { id: "b", anchorY: 45, height: 20, active: true },
  ];
  // b pinned at 45; a=min(40, 45-5-20=20)=20
  assert.deepEqual(y(cards, 5), { a: 20, b: 45 });
});

test("reflow: growing a card's height pushes its follower further down", () => {
  const v1: Card[] = [
    { id: "a", anchorY: 0, height: 30 },
    { id: "b", anchorY: 10, height: 30 },
  ];
  assert.equal(y(v1, 8).b, 38);
  const v2: Card[] = [
    { id: "a", anchorY: 0, height: 50 }, // grew
    { id: "b", anchorY: 10, height: 30 },
  ];
  assert.equal(y(v2, 8).b, 58, "b must reflow to the new bottom of a");
});

test("output preserves input order and is pure (no mutation of input)", () => {
  const cards: Card[] = [
    { id: "a", anchorY: 0, height: 30 },
    { id: "b", anchorY: 10, height: 30 },
  ];
  const snapshot = structuredClone(cards);
  const out = layoutRail(cards, 8);
  assert.deepEqual(out.map((p) => p.id), ["a", "b"]);
  assert.deepEqual(cards, snapshot, "input array/objects must not be mutated");
});

// THE WALL, ASSERTED AT ITS OWN BOUNDARY.
//
// `isRewrite` decides one thing — is this change too extensive to read as an inline word diff —
// and two surfaces now spend that decision: the reading page draws Before/After above the wall
// (`zoom/conversation/suggestion-diff.ts`), and the MCP door requires an answer above it
// (`zettel_suggest`). The rendering tests live beside the renderer and reach this predicate
// THROUGH a rendered card, which is the right test of a card and the wrong test of a threshold:
// a card can go on looking correct while the arithmetic drifts one word either way.
//
// So the numbers are pinned here, directly, at the two edges that decide: the word floor, and the
// fraction. Each case says which clause it is about, because a case that fails should name the
// clause that moved.
import { expect, test } from "vitest";
import { isRewrite } from "./rewrite.js";

const twelve = "one two three four five six seven eight nine ten eleven twelve";

test("under the word floor an inline diff stays, however much of the block changed", () => {
  // Every word replaced — 100% — but eleven words cannot be a wall.
  const eleven = "one two three four five six seven eight nine ten eleven";
  expect(isRewrite(eleven, "alpha beta gamma delta epsilon zeta eta theta iota kappa lambda")).toBe(false);
  expect(isRewrite("wrong", "right")).toBe(false);
});

test("at the floor, the fraction decides", () => {
  // Two words changed of twelve: 2 removed + 2 inserted over 12 + 12 = 4/24, well under a third.
  expect(isRewrite(twelve, "one two three four five six seven eight nine ten ELEVENTH TWELFTH")).toBe(false);
  // Every word changed: 24/24.
  expect(isRewrite(twelve, "alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu")).toBe(true);
});

test("exactly a third is not more than a third", () => {
  // Four words replaced in twelve: 4 removed + 4 inserted = 8, over 12 + 12 = 24. Exactly 1/3.
  const third = "ALPHA BETA GAMMA DELTA five six seven eight nine ten eleven twelve";
  expect(isRewrite(twelve, third)).toBe(false);
  // One more word changed tips it over.
  const over = "ALPHA BETA GAMMA DELTA EPSILON six seven eight nine ten eleven twelve";
  expect(isRewrite(twelve, over)).toBe(true);
});

test("an unchanged wording is never a rewrite", () => {
  expect(isRewrite(twelve, twelve)).toBe(false);
});

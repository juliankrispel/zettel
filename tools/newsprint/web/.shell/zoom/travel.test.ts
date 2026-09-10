// Gates for the passage travel (spec §11, board `2DQ-0`).
//
// The animation itself is not testable here -- jsdom implements no Web Animations API and no
// layout, so `getBoundingClientRect()` is all zeroes and `element.animate` does not exist. That
// is not a reason to skip these: what CAN be tested here is every decision the module makes
// BEFORE it reaches the browser -- which edges travel, what the arithmetic computes, and which
// box a multi-fragment mark travels from. Those are where the bugs live. The flight itself is an
// e2e's job.

import { describe, expect, test } from "vitest";
import {
  directionOf, unionOf,
  type Box,
} from "./travel.ts";
import type { Level } from "./levels.ts";

const doc: Level = { kind: "document" };
const passage: Level = { kind: "passage", handle: "p1" };
const convo: Level = { kind: "conversation", handle: "c1" };
const other: Level = { kind: "conversation", handle: "c2" };
const turn: Level = { kind: "turn", handle: "t1" };

describe("which edges travel", () => {
  test("the document to a conversation travels in, and back travels out", () => {
    expect(directionOf(doc, convo)).toBe("in");
    expect(directionOf(convo, doc)).toBe("out");
  });

  // THIS TEST REPLACES ONE THAT WAS GREEN AND WRONG. It read "a passage level never travels: it is
  // a list, not the same words", and it locked in a false belief about this codebase for a whole
  // release: `mountPassageHeader` builds ONE `.zoom-convo-passage` and `main.ts` hands that same
  // instance to the conversation page AND the passage page, so the passage is pinned at Level 1
  // exactly as it is at Level 2. The defect it protected was visible on the first record anyone
  // tried -- a paragraph carrying two conversations routes to Level 1, so paragraph marks cut while
  // phrase marks travelled, the same gesture behaving differently on a count the reader cannot see.
  test("a passage level travels: Level 1 pins the same passage Level 2 does", () => {
    expect(directionOf(doc, passage)).toBe("in");
    expect(directionOf(passage, doc)).toBe("out");
  });

  // THE EDGES THAT MUST NOT TRAVEL, each for its own reason, and each asserted separately -- a
  // single "returns null for anything else" would pass against a module that had forgotten one.
  test("Level 1 to Level 2 does not travel: the header is the same element, and it stays", () => {
    expect(directionOf(passage, convo)).toBeNull();
    expect(directionOf(convo, passage)).toBeNull();
  });

  test("a branch never travels the passage: the shared turn carries that edge instead", () => {
    expect(directionOf(convo, turn)).toBeNull();
    expect(directionOf(turn, convo)).toBeNull();
    expect(directionOf(doc, turn)).toBeNull();
  });

  test("one conversation to another does not travel", () => {
    // Two different passages. There is no shared element, so a flight here would carry the first
    // passage's words to the second passage's slot -- a continuity that is a lie about the record.
    expect(directionOf(convo, other)).toBeNull();
  });

  test("a level to itself does not travel", () => {
    expect(directionOf(doc, doc)).toBeNull();
    expect(directionOf(convo, convo)).toBeNull();
  });
});

describe("a mark is not one box", () => {
  test("the travel starts from the union of every fragment", () => {
    // A passage broken across a line: the tail of line one, then the head of line two. Starting
    // from `fragments[0]` would fly in from the end of the first line, which is not where the
    // reader sees the passage.
    const a: Box = { left: 300, top: 100, width: 120, height: 22 };
    const b: Box = { left: 40, top: 122, width: 260, height: 22 };
    expect(unionOf([a, b])).toEqual({ left: 40, top: 100, width: 380, height: 44 });
  });

  test("one fragment unions to itself", () => {
    const only: Box = { left: 12, top: 34, width: 56, height: 78 };
    expect(unionOf([only])).toEqual(only);
  });

  test("no fragments is null, not an empty box at the origin", () => {
    // An unpainted mark must read as "nothing to travel from" rather than as a zero-area box at
    // (0,0), which would fly the header in from the top-left corner of the viewport.
    expect(unionOf([])).toBeNull();
  });
});

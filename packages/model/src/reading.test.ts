import { test, expect } from "vitest";
import { doc, marker, text, pid } from "./index.js";
import { readingOf } from "./reading.js";

// "one" at offsets 1-3 (marker at 0), "two" at offsets 5-7 (marker at 4).
// `doc()` takes runs directly (fixtures.ts) -- no spliceAt/apply needed to build this fixture.
const twoBlocks = () =>
  doc(
    marker(pid("t", 1), "paragraph"), text(pid("t", 2), "one"),
    marker(pid("t", 5), "heading"), text(pid("t", 6), "two"),
  );

test("blockSpanAt returns the block a caret sits in, with text and contentStart", () => {
  const r = readingOf(twoBlocks());
  expect(r.blockSpanAt(2)?.text).toBe("one");
  expect(r.blockSpanAt(2)?.contentStart).toBe(1);
  expect(r.blockSpanAt(6)?.type).toBe("heading");
  expect(r.blockSpanAt(6)?.text).toBe("two");
});

test("blockSpan reads ONE block by marker id", () => {
  const r = readingOf(twoBlocks());
  expect(r.blockSpan(pid("t", 5))?.text).toBe("two");
  expect(r.blockSpan(pid("zzz", 9))).toBe(null);
});

// THE BOUNDARY GATE. The asymmetry that is REAL is marker-offset vs caret-offset: blockAt is
// strictly preceding, so asking it about a MARKER'S OWN offset returns the PRECEDING block.
// blockInfo(markerId) is that question's answer and no caller should ever compose it by hand.
// blockInfo does not exist until Task 7 -- so this test pins only the blockAt half that exists
// now (the marker's own offset returns the block before it), and leaves the blockInfo half to
// that task.
//
// (The spec's original claim -- that blockAt and blockSpanAt diverge at a block's contentStart
// -- was REFUTED by measurement before this was written; see the spec's struck paragraph. They
// agree at every caret offset, and that equivalence is now itself pinned below.)
test("BOUNDARY: a marker's own offset is not its own block", () => {
  const d = twoBlocks();
  const r = readingOf(d);
  const markerOff = 4; // marker "t":5 sits here; its contentStart is 5

  // The real trap: blockAt at the marker's OWN offset names the block BEFORE it.
  expect(r.blockAt(markerOff)).toEqual(pid("t", 1));
});

// THE GUARDED EQUIVALENCE. blockAt and blockSpanAt agree at EVERY caret offset, because a
// block's contentStart is its marker's offset + 1 -- the two definitions are one statement
// shifted by the marker. Measured, then pinned: if they ever diverge at a caret offset, a
// contract changed and this says so.
test("BOUNDARY: blockAt and blockSpanAt agree at every caret offset", () => {
  const d = twoBlocks();
  const r = readingOf(d);
  for (let o = 0; o <= 8; o++) { // contentStart (5), one before, one after, and the rest
    const viaBlockAt = r.blockAt(o);
    const expected = viaBlockAt === null ? null : r.blockSpan(viaBlockAt);
    expect(r.blockSpanAt(o), `blockAt and blockSpanAt diverged at caret offset ${o}`)
      .toEqual(expected);
  }
});

test("Reading exposes no unbounded door", () => {
  const r = readingOf(twoBlocks()) as unknown as Record<string, unknown>;
  for (const forbidden of ["runs", "chunks", "markOps", "store", "doc"]) {
    expect(r[forbidden], `Reading must not expose ${forbidden}`).toBeUndefined();
  }
});

// THE DEEP DOOR. The shallow check above only proves `Reading` itself carries no `.store`. ADR
// 007/022 require the stronger claim: no value a `Reading` method RETURNS carries one either --
// not nested, not on a prototype. A single leaked reference anywhere in a returned value's
// reachable graph restores the O(record) path this interface exists to remove.
test("Reading exposes no unbounded door in its RETURN VALUES either", () => {
  const r = readingOf(twoBlocks());
  const span = r.blockSpan(pid("t", 5)) as Record<string, unknown> | null;
  expect(span).not.toBeNull();
  for (const forbidden of ["store", "doc", "runs", "chunks"]) {
    expect(span?.[forbidden], `BlockSpan must not expose ${forbidden}`).toBeUndefined();
  }
  // Plain frozen data: no iterator protocol, no function values reachable.
  expect(typeof (span as Record<string, unknown>)[Symbol.iterator as unknown as string]).toBe("undefined");
  for (const value of Object.values(span as Record<string, unknown>)) {
    expect(typeof value).not.toBe("function");
  }
  expect(Object.isFrozen(span)).toBe(true);
});

import { expect, test } from "vitest";
import { pid } from "./ids.js";
import { text, marker, doc } from "./fixtures.js";
import { applyOp } from "./ops.js";
import { attributesAt } from "./marks.js";
import { addMark } from "@zettel/test-islands/bound";
import { isDeleted, offsetOf, type Doc } from "./doc.js";
import { authorOf, authorship, markAuthorOf, markOpAt, addedSince, deleterOf } from "./attribution.js";
import { tx } from "./transaction.js";

// ── basics ────────────────────────────────────────────────────────────────

test("authorOf reads the peer straight off the id", () => {
  expect(authorOf(pid("x", 7))).toBe("x");
});

test("authorship of a single-author doc is one segment", () => {
  const d = doc(text(pid("x", 0), "abc"));
  expect(authorship(d, 0, 3)).toEqual([{ from: 0, to: 3, peer: "x" }]);
});

test("authorship clamps a partial range [from,to) — within a run and across a run boundary", () => {
  // [A "abc"][B "de"] : offsets 0..2 = A, 3..4 = B.
  const d = doc(text(pid("A", 0), "abc"), text(pid("B", 0), "de"));
  // (a) partial WITHIN A's run: [1,3) -> just "bc" of A
  expect(authorship(d, 1, 3)).toEqual([{ from: 1, to: 3, peer: "A" }]);
  // (b) partial ACROSS the A|B boundary: [2,4) -> A's "c" then B's "d", clamped
  expect(authorship(d, 2, 4)).toEqual([
    { from: 2, to: 3, peer: "A" },
    { from: 3, to: 4, peer: "B" },
  ]);
  // (c) partial WITHIN B's run: [4,5) -> just "e" of B
  expect(authorship(d, 4, 5)).toEqual([{ from: 4, to: 5, peer: "B" }]);
});

test("markAuthorOf on an unmarked offset is undefined", () => {
  const d = doc(text(pid("x", 0), "abcd"));
  expect(markAuthorOf(d, 0, "bold")).toBeUndefined();
});

test("addedSince with a watermark above all counters returns []", () => {
  const d = doc(text(pid("x", 0), "abc"));
  expect(addedSince(d, "x", 1000)).toEqual([]);
});

test("deleterOf a live position is undefined", () => {
  const d = doc(text(pid("x", 0), "abc"));
  expect(deleterOf(d, pid("x", 0))).toBeUndefined();
});

// ── PIN 1: tombstone author + deleter ───────────────────────────────────────
// The id itself always answers "who authored this", dead or alive. Liveness
// (and who flipped it) is a separate question, answered by the livenessId
// register, not by the id.

test("PIN 1: a deleted position still answers its author; deleterOf reports who killed it", () => {
  const d0 = doc(marker(pid("A", 0), "paragraph"), text(pid("A", 1), "hi"));
  // Peer B deletes A's "hi" text (ids A:1, A:2). livenessId pid("B",100) is spaced far
  // from A's claimed counters (1,2) so it can never collide with a text run's own ids.
  const d1 = applyOp(d0, { op: "splice", deleteIds: [pid("A", 1), pid("A", 2)], livenessId: pid("B", 100) });

  expect(authorOf(pid("A", 1))).toBe("A"); // the dead still answer their author
  expect(isDeleted(d1, pid("A", 1))).toBe(true);
  expect(deleterOf(d1, pid("A", 1))).toBe("B");
});

// ── PIN 3: lost-LWW mark provenance ─────────────────────────────────────────
// markAuthorOf must report the SURVIVOR of the attributesAt LWW fold, never the
// loser — whichever axis (peer or counter) breaks the tie.

test("PIN 3a: peer breaks the tie — higher peer wins, markAuthorOf reports the winner not the loser", () => {
  const base = doc(text(pid("base", 0), "abcd"));
  let d = applyOp(base, addMark(base, 0, 4, "bold", pid("A", 5), true));
  d = applyOp(d, addMark(d, 0, 4, "bold", pid("B", 5), true)); // pidCompare(B:5, A:5) > 0 -> B wins

  expect(markAuthorOf(d, 1, "bold")).toBe("B");
  expect(markAuthorOf(d, 1, "bold")).not.toBe("A"); // the loser's author must not surface
});

test("PIN 3b: counter breaks the tie — higher counter wins (same peer), and it's genuinely that op's value that survives", () => {
  const base = doc(text(pid("base", 0), "abcd"));
  let d = applyOp(base, addMark(base, 0, 4, "bold", pid("A", 3), "loser-value"));
  d = applyOp(d, addMark(d, 0, 4, "bold", pid("A", 9), "winner-value")); // pidCompare(A:9, A:3) > 0 -> A:9 wins

  expect(markAuthorOf(d, 1, "bold")).toBe("A");
  // Same peer on both sides, so author alone can't distinguish winner from loser —
  // confirm via attributesAt that the A:9 op's value (not A:3's) is the one that won.
  expect(attributesAt(d, 1)).toEqual({ bold: "winner-value" });
});

// ── PIN 4: jumping counters ──────────────────────────────────────────────
// addedSince must filter on the ACTUAL ids present in the doc, never an assumed
// dense [watermark, max] range — proven by a peer whose counters jump.

test("PIN 4: addedSince filters on actual ids across a counter jump, not a dense range", () => {
  const d = doc(
    text(pid("X", 0), "ab"), // X:0, X:1
    text(pid("Y", 10), "e"), // interleaved other peer, must not appear for X
    text(pid("X", 50), "cd"), // X:50, X:51 — counters JUMP from 1 to 50
  );

  expect(addedSince(d, "X", 1)).toEqual([pid("X", 1), pid("X", 50), pid("X", 51)]); // excludes X:0
  expect(addedSince(d, "X", 50)).toEqual([pid("X", 50), pid("X", 51)]); // only the post-jump ids
});

// ── markOpAt ──────────────────────────────────────────────────────────────

const siblingFixture = (): Doc => doc(
  marker(pid("a", 0), "list-item"), text(pid("a", 1), "x"),
  marker(pid("b", 0), "list-item"), text(pid("b", 1), "y"),
);

test("markOpAt returns the winning op itself, id included, unlike markAuthorOf which discards it", () => {
  const base = siblingFixture();
  const d = applyOp(base, addMark(base, 0, 1, "chosen", pid("m", 7), true));
  const op = markOpAt(d, 0, "chosen");
  expect(op?.id).toEqual(pid("m", 7));
  expect(op?.action).toBe("add");
  expect(offsetOf(d, pid("a", 0))).toBe(0); // fixture check: candidate offsets line up with the markers
});

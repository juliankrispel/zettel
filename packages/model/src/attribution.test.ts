import { expect, test } from "vitest";
import { pid } from "./ids.js";
import { text, marker, doc } from "./fixtures.js";
import { applyOp } from "./ops.js";
import { addMark, attributesAt, retireMark } from "./marks.js";
import { isDeleted, offsetOf, type Doc } from "./doc.js";
import { authorOf, authorship, markAuthorOf, markOpAt, resolveAmongSiblings, addedSince, deleterOf } from "./attribution.js";
import { tx } from "./transaction.js";

// ── basics ────────────────────────────────────────────────────────────────

test("authorOf reads the agent straight off the id", () => {
  expect(authorOf(pid("x", 7))).toBe("x");
});

test("authorship of a single-author doc is one segment", () => {
  const d = doc(text(pid("x", 0), "abc"));
  expect(authorship(d, 0, 3)).toEqual([{ from: 0, to: 3, agent: "x" }]);
});

test("authorship clamps a partial range [from,to) — within a run and across a run boundary", () => {
  // [A "abc"][B "de"] : offsets 0..2 = A, 3..4 = B.
  const d = doc(text(pid("A", 0), "abc"), text(pid("B", 0), "de"));
  // (a) partial WITHIN A's run: [1,3) -> just "bc" of A
  expect(authorship(d, 1, 3)).toEqual([{ from: 1, to: 3, agent: "A" }]);
  // (b) partial ACROSS the A|B boundary: [2,4) -> A's "c" then B's "d", clamped
  expect(authorship(d, 2, 4)).toEqual([
    { from: 2, to: 3, agent: "A" },
    { from: 3, to: 4, agent: "B" },
  ]);
  // (c) partial WITHIN B's run: [4,5) -> just "e" of B
  expect(authorship(d, 4, 5)).toEqual([{ from: 4, to: 5, agent: "B" }]);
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
  // Agent B deletes A's "hi" text (ids A:1, A:2). livenessId pid("B",100) is spaced far
  // from A's claimed counters (1,2) so it can never collide with a text run's own ids.
  const d1 = applyOp(d0, { op: "splice", deleteIds: [pid("A", 1), pid("A", 2)], livenessId: pid("B", 100) });

  expect(authorOf(pid("A", 1))).toBe("A"); // the dead still answer their author
  expect(isDeleted(d1, pid("A", 1))).toBe(true);
  expect(deleterOf(d1, pid("A", 1))).toBe("B");
});

// ── PIN 3: lost-LWW mark provenance ─────────────────────────────────────────
// markAuthorOf must report the SURVIVOR of the attributesAt LWW fold, never the
// loser — whichever axis (agent or counter) breaks the tie.

test("PIN 3a: agent breaks the tie — higher agent wins, markAuthorOf reports the winner not the loser", () => {
  const base = doc(text(pid("base", 0), "abcd"));
  let d = applyOp(base, addMark(base, 0, 4, "bold", pid("A", 5), true));
  d = applyOp(d, addMark(d, 0, 4, "bold", pid("B", 5), true)); // pidCompare(B:5, A:5) > 0 -> B wins

  expect(markAuthorOf(d, 1, "bold")).toBe("B");
  expect(markAuthorOf(d, 1, "bold")).not.toBe("A"); // the loser's author must not surface
});

test("PIN 3b: counter breaks the tie — higher counter wins (same agent), and it's genuinely that op's value that survives", () => {
  const base = doc(text(pid("base", 0), "abcd"));
  let d = applyOp(base, addMark(base, 0, 4, "bold", pid("A", 3), "loser-value"));
  d = applyOp(d, addMark(d, 0, 4, "bold", pid("A", 9), "winner-value")); // pidCompare(A:9, A:3) > 0 -> A:9 wins

  expect(markAuthorOf(d, 1, "bold")).toBe("A");
  // Same agent on both sides, so author alone can't distinguish winner from loser —
  // confirm via attributesAt that the A:9 op's value (not A:3's) is the one that won.
  expect(attributesAt(d, 1)).toEqual({ bold: "winner-value" });
});

// ── PIN 4: jumping counters ──────────────────────────────────────────────
// addedSince must filter on the ACTUAL ids present in the doc, never an assumed
// dense [watermark, max] range — proven by an agent whose counters jump.

test("PIN 4: addedSince filters on actual ids across a counter jump, not a dense range", () => {
  const d = doc(
    text(pid("X", 0), "ab"), // X:0, X:1
    text(pid("Y", 10), "e"), // interleaved other agent, must not appear for X
    text(pid("X", 50), "cd"), // X:50, X:51 — counters JUMP from 1 to 50
  );

  expect(addedSince(d, "X", 1)).toEqual([pid("X", 1), pid("X", 50), pid("X", 51)]); // excludes X:0
  expect(addedSince(d, "X", 50)).toEqual([pid("X", 50), pid("X", 51)]); // only the post-jump ids
});

// ── resolveAmongSiblings: singular is a property of the READING, not the record ──────────
// docs/superpowers/specs/2026-08-15-question-cards-design.md, "Singular is a property of the
// READING". Retire-then-add (ADR 019/row 47) resolves competition over ONE span; this resolves
// it across a SET of spans, which no writer can enforce because no writer sees every peer's
// claim before it commits.

const siblingFixture = (): Doc => doc(
  marker(pid("a", 0), "list-item"), text(pid("a", 1), "x"),
  marker(pid("b", 0), "list-item"), text(pid("b", 1), "y"),
);
const siblingCandidates = [{ markerId: pid("a", 0), markerOffset: 0 }, { markerId: pid("b", 0), markerOffset: 2 }];

test("resolveAmongSiblings: no live claim anywhere resolves to undefined", () => {
  const d = siblingFixture();
  expect(resolveAmongSiblings(d, "chosen", siblingCandidates)).toBeUndefined();
});

test("resolveAmongSiblings: a single live claim resolves to it, uncontested", () => {
  const base = siblingFixture();
  const d = applyOp(base, addMark(base, 0, 1, "chosen", pid("m", 0), true));
  expect(resolveAmongSiblings(d, "chosen", siblingCandidates)).toEqual({ winner: pid("a", 0), contested: false });
});

// THE CONCURRENT CASE ITSELF: two seats, "aaa" and "zzz", EACH mint their own `chosen=true`
// over a DIFFERENT sibling option -- neither transaction retires anything, because neither
// writer could see the other's claim. This is the WRITE side of a union merge; the record
// legitimately holds both, live, at different offsets.
test("resolveAmongSiblings: two live claims on different siblings resolve to the pidCompare-max, and report contested", () => {
  const base = siblingFixture();
  const d1 = applyOp(base, addMark(base, 0, 1, "chosen", pid("aaa", 0), true));
  const merged = applyOp(d1, addMark(d1, 2, 3, "chosen", pid("zzz", 0), true));
  // "zzz" sorts ABOVE "aaa" by pidCompare (agent name first), so zzz's claim -- on sibling
  // "b" -- must be the resolved winner, even though "aaa"'s claim was minted first.
  expect(resolveAmongSiblings(merged, "chosen", siblingCandidates)).toEqual({ winner: pid("b", 0), contested: true });
});

test("resolveAmongSiblings: the SAME two transactions applied in the OTHER order resolve to the SAME winner", () => {
  const base = siblingFixture();
  const opA = addMark(base, 0, 1, "chosen", pid("aaa", 0), true);
  const opB = addMark(base, 2, 3, "chosen", pid("zzz", 0), true);

  const orderAB = applyOp(applyOp(base, opA), opB);
  const orderBA = applyOp(applyOp(base, opB), opA);

  const resolvedAB = resolveAmongSiblings(orderAB, "chosen", siblingCandidates);
  const resolvedBA = resolveAmongSiblings(orderBA, "chosen", siblingCandidates);
  expect(resolvedAB).toEqual(resolvedBA);
  expect(resolvedAB).toEqual({ winner: pid("b", 0), contested: true });
});

// THE SEQUENTIAL CASE, at this fold's own level: a RETIRED sibling claim must not count toward
// `contested`, and must not win -- row 47's gate, one level up.
test("resolveAmongSiblings: a retired sibling claim neither wins nor counts toward contested", () => {
  const base = siblingFixture();
  const first = addMark(base, 0, 1, "chosen", pid("m", 0), true);
  let d = applyOp(base, first);
  d = applyOp(d, retireMark(first.markOp, pid("m", 1)));
  d = applyOp(d, addMark(d, 2, 3, "chosen", pid("m", 2), true));
  expect(resolveAmongSiblings(d, "chosen", siblingCandidates)).toEqual({ winner: pid("b", 0), contested: false });
});

test("resolveAmongSiblings: a `chosen: false` claim is not a winner and does not count toward contested", () => {
  const base = siblingFixture();
  const d = applyOp(base, addMark(base, 0, 1, "chosen", pid("m", 0), false));
  expect(resolveAmongSiblings(d, "chosen", siblingCandidates)).toBeUndefined();
});

test("markOpAt returns the winning op itself, id included, unlike markAuthorOf which discards it", () => {
  const base = siblingFixture();
  const d = applyOp(base, addMark(base, 0, 1, "chosen", pid("m", 7), true));
  const op = markOpAt(d, 0, "chosen");
  expect(op?.id).toEqual(pid("m", 7));
  expect(op?.action).toBe("add");
  expect(offsetOf(d, pid("a", 0))).toBe(0); // fixture check: candidate offsets line up with the markers
});

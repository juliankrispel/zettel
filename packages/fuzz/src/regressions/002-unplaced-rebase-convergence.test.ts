import { expect, test } from "vitest";
import {
  pid, text, doc, marker, spliceAt, tx, apply, rebase, serialize, anchorAt,
  createAllocator, resolveAnchor, type MarkOp, type IslandRun,
} from "@zettel/model";

// Captures: filing an unplaced island + concurrent body splice must converge.
// Transaction A = filing (island-file op + anchor mark over [1,6)) -- BOTH ops live in
// txA, so the mark rebases through `rebase` alongside the filing (the point of this
// regression: a mark minted in the SAME transaction as the island-file it anchors must
// survive a concurrent body edit exactly as the filing itself does).
// Transaction B = body splice inserting 4 chars at offset 0 by another agent
// Test: rebase(A, B) preserves A's island-file op (and its mark op), and A-then-B ==
// B-then-A serialization.
test("regression 002: unplaced-rebase-convergence", () => {
  // Base doc: "hello world" (positions 1-5 = "hello", 7-11 = "world")
  const base = doc(
    marker(pid("a", 0), "paragraph"),
    text(pid("a", 1), "hello"),
    marker(pid("b", 0), "paragraph"),
    text(pid("b", 1), "world"),
  );

  // Thread island to be filed
  const threadId = pid("t", 0);
  const island: IslandRun = {
    kind: "island",
    id: threadId,
    islandType: "test-island",
    props: {},
    slots: {},
  };

  // Anchor mark over [1,6) covering "hello"
  const anchorMarkId = pid("k", 0);
  const anchorMark: MarkOp = {
    id: anchorMarkId,
    type: "test-anchor",
    action: "add",
    start: anchorAt(base, 1, "before"),
    end: anchorAt(base, 6, "after"),
    value: "thread-handle",
  };

  // Transaction A: file the island + add anchor mark (both ops in ONE transaction --
  // the plan's shape: a filing and the mark that anchors it are minted together).
  const txA = tx(
    { origin: "a", agent: "a" },
    { op: "island-file", island },
    { op: "mark", markOp: anchorMark },
  );

  // Transaction B: insert 4 chars at offset 0 by agent "b"
  const allocB = createAllocator("b", 0);
  const txB = tx(
    { origin: "b", agent: "b" },
    spliceAt(base, 0, 0, [text(allocB.alloc(2)[0]!, "XXXX")]),
  );

  // Test (a): rebase(A, B) returns A's island-file op AND its mark op unchanged --
  // both rebase trivially against a splice (rebase.ts: "mark/island/island-file ops
  // rebase trivially"), because a mark's anchor is position-id-addressed, not
  // offset-addressed.
  const rebased = rebase(txA, txB);
  expect(rebased.ops.length).toBe(2);
  expect(rebased.ops[0]).toEqual(txA.ops[0]);
  expect(rebased.ops[1]).toEqual(txA.ops[1]);

  // Test (b): apply A-then-B and B-then-A from base, serialize must match
  const dAB = apply(apply(base, txA), txB);
  const dBA = apply(apply(base, txB), txA);
  expect(serialize(dAB)).toBe(serialize(dBA));

  // Test (c): anchor in both orders reflects B's insert (from = 5, to = 10)
  // The original anchor was [1,6) = "hello". After B inserts 4 chars at 0,
  // the anchor should shift to [5,10) (offset by 4).
  const fromAB = resolveAnchor(dAB, dAB.markOps[0]!.start);
  const toAB = resolveAnchor(dAB, dAB.markOps[0]!.end);
  const fromBA = resolveAnchor(dBA, dBA.markOps[0]!.start);
  const toBA = resolveAnchor(dBA, dBA.markOps[0]!.end);

  expect({ from: fromAB, to: toAB }).toEqual({ from: 5, to: 10 });
  expect({ from: fromBA, to: toBA }).toEqual({ from: 5, to: 10 });

  // Convergence equality alone is blind to a SYMMETRIC drop: if applyOp's island-file
  // arm is gutted to skip unplaced.set(), both orders A-then-B and B-then-A will
  // symmetrically fail to add the island, so serialize(dAB) === serialize(dBA) still
  // holds — the island is absent in both. The size assertions are what make this gate
  // non-decorative for that mutation class: they verify the island actually exists.
  expect(dAB.unplaced.size).toBe(1);
  expect(dBA.unplaced.size).toBe(1);
});

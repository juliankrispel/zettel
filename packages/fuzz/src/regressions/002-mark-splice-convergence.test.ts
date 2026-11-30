import { expect, test } from "vitest";
import {
  pid, text, doc, marker, spliceAt, tx, apply, serialize, anchorAt,
  createAllocator, resolveAnchor, type MarkOp,
} from "@zettel/model";

// Transaction A = an anchor mark over [1,6).
// Transaction B = body splice inserting 4 chars at offset 0 by another peer.
// Test: A-then-B == B-then-A serialization, and the anchor lands on the same text in both.
test("regression 002: a mark and a concurrent splice converge", () => {
  // Base doc: "hello world" (positions 1-5 = "hello", 7-11 = "world")
  const base = doc(
    marker(pid("a", 0), "paragraph"),
    text(pid("a", 1), "hello"),
    marker(pid("b", 0), "paragraph"),
    text(pid("b", 1), "world"),
  );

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

  // Transaction A: add the anchor mark
  const txA = tx(
    { origin: "a", peer: "a" },
    { op: "mark", markOp: anchorMark },
  );

  // Transaction B: insert 4 chars at offset 0 by peer "b"
  const allocB = createAllocator("b", 0);
  const txB = tx(
    { origin: "b", peer: "b" },
    spliceAt(base, 0, 0, [text(allocB.alloc(2)[0]!, "XXXX")]),
  );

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
});

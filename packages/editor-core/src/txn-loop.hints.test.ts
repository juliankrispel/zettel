// THE UNGATED SITES IN THE LAYER THAT PUBLISHES THE CONTRACT (Task 9, fix round 1).
//
// `takeHints()` is a PUBLIC `TxnLoop` method. Its doc comment promises every txn this loop
// applied since the last drain, in apply order. Task 9 shipped `commit`'s half properly gated
// (deleting its `recordApplied` reddens 4/4 of `packages/view-dom/src/reading-probe-chain.test.ts`)
// and the other sites NOT gated -- the full suite stayed green with `undoRedo`'s record or
// `applyExternal`'s record deleted. A promise a caller can read must be held by the layer that
// makes it.
//
// This is the same standard Task 9's own report set in finding 5, where `readingFor`'s
// terminal-identity guard was caught ungated and closed. Each test below states which line it
// guards; each was proven by deleting that line.
//
// COUNTED, NEVER TIMED. The container observed is the reading layer's fallback sink -- the door
// every `recomputeIndex` must leave through (`indexFor` reports before it calls the oracle, and a
// VERIFIED FOLD reports nothing, which is the whole point of it). So an empty reason list means the
// chain was folded, and a non-empty one names which path was taken instead.
import { expect, test } from "vitest";
import {
  doc, marker, text, pid, tx, spliceAt, turnInto, readingOf, fallbackCollector,
  debugSetReadingFallbackSinkForTest, debugMemoStateForTest, recomputeIndex, type Doc,
} from "@zettel/model";
import { createTxnLoop } from "./txn-loop.js";

const base = (): Doc => doc(
  marker(pid("seed", 0), "paragraph"), text(pid("seed", 1), "hello"),
  marker(pid("seed", 10), "paragraph"), text(pid("seed", 11), "world"),
);

const collect = (fn: () => void): readonly string[] => {
  const c = fallbackCollector();
  const restore = debugSetReadingFallbackSinkForTest(c.sink);
  try { fn(); } finally { restore(); }
  return c.all().map((f) => f.reason);
};

// A read of the loop's doc, carrying whatever the loop says it applied. This is the exact call a
// consumer of `takeHints()` makes.
const readWithHints = (loop: ReturnType<typeof createTxnLoop>): void => {
  readingOf(loop.getDoc(), loop.takeHints()).blockSpanAt(1);
};

// GUARDS `undoRedo`'s `recordApplied(beforeDoc, ..., doc)`. An undo is not exempt from the fold:
// `history.ts` appends exactly the counter-transaction it applied and hands back the doc applying
// it produced, so both endpoints are in hand at that line and nowhere else. Deleting it makes this
// test report `foreign-lineage`.
test("an undo hands its counter-transaction to the next read", () => {
  const loop = createTxnLoop(base(), { peer: "u" });
  const d0 = loop.getDoc();
  loop.commit(tx({ origin: "test", peer: "u" }, spliceAt(d0, 1, 0, [text(pid("u", 1), "Z")])), "edit");
  readingOf(loop.getDoc(), loop.takeHints()).blockSpanAt(1); // prime on the post-commit doc, uncollected

  const reasons = collect(() => {
    expect(loop.undoRedo("undo"), "fixture check: there was something to undo").toBe(true);
    readWithHints(loop);
  });
  expect(reasons, "the undo's own transaction never reached the next read").toEqual([]);
  // And the undo really moved the doc, so the empty list above is not the empty list of a no-op.
  expect(loop.getDoc().store, "fixture check: the undo produced a new store").not.toBe(d0.store);
});

// GUARDS *WHAT* `undoRedo` RECORDS, not merely that it records -- the half the test above cannot
// see, and the reason `undoRedo` no longer re-derives its own transaction (txn-loop.ts, the
// `const entry` derived once and passed twice).
//
// WHY A SEPARATE FIXTURE. The test above undoes a SPLICE, and a splice-only chain is exactly the
// shape `reading.ts`'s residual measured to be blind: `IndexState` indexes markers and claims, so
// folding the wrong text splice and folding the right one produce the SAME state. This one undoes
// a `turnInto` -- a mark op, the shape every block conversion is made of -- so the transaction's
// identity is visible in the index. Three history entries exist by the time the undo lands, so
// "the last entry" and "some other entry" are genuinely different transactions; with one entry a
// wrong-index mutation would be indistinguishable from the right one and the gate could not fail.
//
// COUNTED, NEVER TIMED, and read through TWO doors: the memoized `IndexState` against
// `recomputeIndex`'s oracle (the differential every other seam gate uses), and the user-visible
// consequence -- `blockSpan().effectiveType` -- so a reader who does not hold the index in their
// head can still see what the defect costs.
//
// PROVEN BY MUTATION: recording `result.history.log[0]!.tx` instead of the appended entry (honest
// endpoints, a real transaction, just not THIS one) leaves the whole suite green and reddens only
// here -- the fold keeps the retired `blockType` claim, so an undone list item stays `list-item`.
test("an undo records the counter-transaction ITSELF, not merely some transaction with honest endpoints", () => {
  const loop = createTxnLoop(base(), { peer: "u" });
  const d0 = loop.getDoc();
  const seedMarker = pid("seed", 0);

  // log[0]: a plain splice. Deliberately FIRST, so `log[0]` is a real, honest, applied
  // transaction -- the mutation this gate exists to catch is not "records garbage", it is
  // "records the wrong one of several true things".
  loop.commit(tx({ origin: "test", peer: "u" }, spliceAt(d0, 1, 0, [text(pid("u", 1), "Z")])), "edit");
  // log[1]: the block conversion. `turnInto` is a mark op and REUSES the store (marks.ts), so this
  // advance is visible only in `markOps` -- which is the whole reason the index's identity is the
  // PAIR and not the store alone.
  loop.commit(tx({ origin: "test", peer: "u" }, turnInto(loop.getDoc(), seedMarker, "list-item", pid("u", 50))), "edit");
  expect(
    readingOf(loop.getDoc(), loop.takeHints()).blockSpan(seedMarker)?.effectiveType,
    "fixture check: the conversion landed",
  ).toBe("list-item"); // also primes the memo on the post-conversion doc, uncollected

  // log[2]: the counter-transaction. Under the mutation, `log[0]`'s splice is folded instead.
  const reasons = collect(() => {
    expect(loop.undoRedo("undo"), "fixture check: there was something to undo").toBe(true);
    readWithHints(loop);
  });
  expect(reasons, "the chain was rejected -- this gate needs a FOLD to observe, not a recompute").toEqual([]);

  const undone = loop.getDoc();
  expect(
    debugMemoStateForTest(undone),
    "the folded index disagrees with the oracle: undoRedo recorded a transaction other than the one it applied",
  ).toEqual(recomputeIndex(undone));
  expect(
    readingOf(undone).blockSpan(seedMarker)?.effectiveType,
    "an undone block conversion still reads as converted",
  ).toBe("paragraph");
});

// GUARDS `applyExternal`'s `recordApplied(beforeThis, t, doc)` AGAINST DELETION, and against that
// ALONE. Deleting it makes this test report `foreign-lineage`.
//
// IT DOES NOT GATE *WHAT* IS RECORDED, and the first version of this comment claimed it did
// ("recording once outside the loop would leave the two-txn case unable to verify"). Measured and
// false: recording once after the loop, with the batch's honest endpoints and only its LAST
// transaction named, leaves this test green -- `verifies` proves ENDPOINTS, and those endpoints are
// honest. The two-transaction fixture is kept because a batch is the shape this seam actually meets,
// not because it discriminates that slip. What discriminates it is the corpus compound gate in
// `packages/fuzz/src/reading-fallback.test.ts`, which drives this seam with a whole member in one
// batch and compares the FOLDED index against the oracle -- see its comment for the three
// conditions that has to satisfy, and for the case nothing catches.
test("a peer batch through applyExternal hands EVERY transaction to the next read", () => {
  const loop = createTxnLoop(base(), { peer: "u" });
  const d0 = loop.getDoc();
  readingOf(d0).blockSpanAt(1); // prime, uncollected

  // Two peer transactions in ONE batch, the second built against the first's result -- so a chain
  // that skipped either link could not reach the doc actually being read.
  const t1 = tx({ origin: "peer", peer: "p" }, spliceAt(d0, 1, 0, [text(pid("p", 16), "A")]));
  const loopPeek = createTxnLoop(d0, { peer: "x" });
  loopPeek.applyExternal(t1, {});
  const t2 = tx({ origin: "peer", peer: "p" }, spliceAt(loopPeek.getDoc(), 1, 0, [text(pid("p", 17), "B")]));

  const reasons = collect(() => {
    expect(loop.applyExternal([t1, t2], {}), "fixture check: the batch was integrated").toBe(true);
    readWithHints(loop);
  });
  expect(reasons, "a peer batch's transactions never reached the next read").toEqual([]);
});

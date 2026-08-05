// THE THREE UNGATED SITES IN THE LAYER THAT PUBLISHES THE CONTRACT (Task 9, fix round 1).
//
// `takeHints()` is a PUBLIC `TxnLoop` method. Its doc comment promises three things: every txn
// this loop applied since the last drain, in apply order; and nothing at all across a `setDoc`.
// Task 9 shipped `commit`'s half properly gated (deleting its `recordApplied` reddens 4/4 of
// `packages/view-dom/src/reading-probe-chain.test.ts`) and the other three sites NOT gated -- the
// full 1,573-test suite stayed green with each of `undoRedo`'s record, `applyExternal`'s record and
// `setDoc`'s drop deleted.
//
// THE THIRD IS THE ONE THAT MATTERS, and it is a contract defect rather than a coverage gap. Until
// this file existed, the `setDoc` promise was kept only by `mount.ts`'s `readingFor` terminal
// check -- A DIFFERENT LAYER'S GUARD. Any future consumer that reads the documented contract and
// trusts it would fold a chain describing a doc this loop never produced. A promise a caller can
// read must be held by the layer that makes it.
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
  doc, marker, text, pid, tx, spliceAt, readingOf, fallbackCollector,
  debugSetReadingFallbackSinkForTest, type Doc,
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

// `debugSetReadingFallbackSinkForTest` resets `everComputed` to false on entry, so an episode's
// FIRST miss always reports `cold-start` no matter what the process has already computed. A test
// that means to pin `foreign-lineage` has to spend that first miss deliberately, on a doc it does
// not care about -- the same shape `reading-fallback.test.ts`'s own positive control uses.
const spendColdStart = (): void => { readingOf(doc(marker(pid("cs", 0), "paragraph"), text(pid("cs", 1), "x"))).blockAt(1); };

// A read of the loop's doc, carrying whatever the loop says it applied. This is the exact call a
// consumer of `takeHints()` makes; `getDoc()` is evaluated first (left to right), which is the
// order the Store's own `takeHints` had to defend with an internal derive and this loop does not
// need to, because its doc is never lazy.
const readWithHints = (loop: ReturnType<typeof createTxnLoop>): void => {
  readingOf(loop.getDoc(), loop.takeHints()).blockSpanAt(1);
};

// GUARDS `undoRedo`'s `recordApplied(beforeDoc, ..., doc)`. An undo is not exempt from the fold:
// `history.ts` appends exactly the counter-transaction it applied and hands back the doc applying
// it produced, so both endpoints are in hand at that line and nowhere else. Deleting it makes this
// test report `foreign-lineage`.
test("an undo hands its counter-transaction to the next read", () => {
  const loop = createTxnLoop(base(), { agent: "u" });
  const d0 = loop.getDoc();
  loop.commit(tx({ origin: "test", agent: "u" }, spliceAt(d0, 1, 0, [text(pid("u", 1), "Z")])), "edit");
  readingOf(loop.getDoc(), loop.takeHints()).blockSpanAt(1); // prime on the post-commit doc, uncollected

  const reasons = collect(() => {
    expect(loop.undoRedo("undo"), "fixture check: there was something to undo").toBe(true);
    readWithHints(loop);
  });
  expect(reasons, "the undo's own transaction never reached the next read").toEqual([]);
  // And the undo really moved the doc, so the empty list above is not the empty list of a no-op.
  expect(loop.getDoc().store, "fixture check: the undo produced a new store").not.toBe(d0.store);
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
  const loop = createTxnLoop(base(), { agent: "u" });
  const d0 = loop.getDoc();
  readingOf(d0).blockSpanAt(1); // prime, uncollected

  // Two peer transactions in ONE batch, the second built against the first's result -- so a chain
  // that skipped either link could not reach the doc actually being read.
  const t1 = tx({ origin: "peer", agent: "p" }, spliceAt(d0, 1, 0, [text(pid("p", 1), "A")]));
  const loopPeek = createTxnLoop(d0, { agent: "x" });
  loopPeek.applyExternal(t1, {});
  const t2 = tx({ origin: "peer", agent: "p" }, spliceAt(loopPeek.getDoc(), 1, 0, [text(pid("p", 2), "B")]));

  const reasons = collect(() => {
    expect(loop.applyExternal([t1, t2], {}), "fixture check: the batch was integrated").toBe(true);
    readWithHints(loop);
  });
  expect(reasons, "a peer batch's transactions never reached the next read").toEqual([]);
});

// GUARDS `setDoc`'s `hints = null` -- THE CONTRACT DEFECT, not merely a coverage gap. ADR 023's
// `setDoc` replaces the doc with one the Store derived; no sequence of txns THIS loop applied
// describes that jump, so the chain must be dropped. Deleting the line makes this test report
// `hint-rejected` instead of `foreign-lineage` -- and `hint-rejected`'s triage note says to chase
// a seam bug, which is exactly the wrong place to send a reader when the honest answer is "nobody
// has a chain for this doc".
//
// What this guard buys is DIAGNOSTIC HONESTY, and that is the whole of the claim -- an earlier
// version of this comment reached for a stronger one ("a `setDoc` that installed a doc a pending
// link already names would verify") and it does not hold: `sameDoc` requires a reference-identical
// `.store`, so any chain that verifies against the installed doc is a chain that genuinely IS
// correct for it. There is no corruption behind this line. There is a triager sent to the wrong
// place, every time an ADR 023 surface reads after a `setDoc`, which is often enough to be worth a
// line of code.
test("a setDoc DROPS the chain rather than offering one for a doc this loop never produced", () => {
  const loop = createTxnLoop(base(), { agent: "u" });
  const d0 = loop.getDoc();
  readingOf(d0).blockSpanAt(1); // prime, uncollected
  loop.commit(tx({ origin: "test", agent: "u" }, spliceAt(d0, 1, 0, [text(pid("u", 1), "Z")])), "edit");

  // A doc from somewhere else entirely -- what ADR 023's Store hands in.
  const elsewhere = doc(marker(pid("store", 0), "paragraph"), text(pid("store", 1), "derived"));

  const reasons = collect(() => {
    spendColdStart();
    loop.setDoc(elsewhere);
    readWithHints(loop);
  });
  expect(
    reasons,
    "a chain describing the pre-setDoc doc was offered for the doc setDoc installed",
  ).toEqual(["cold-start", "foreign-lineage"]);

  // And the drop is not permanent: the next txn this loop applies is hintable again, from the doc
  // the read above just memoized. A `hints = null` that never recovered would trade one defect for
  // a quieter one.
  const next = collect(() => {
    loop.commit(tx({ origin: "test", agent: "u" }, spliceAt(loop.getDoc(), 1, 0, [text(pid("u", 5), "Q")])), "edit");
    readWithHints(loop);
  });
  expect(next, "the loop never recovered after dropping a chain").toEqual([]);
});

import { test, expect } from "vitest";
import fc from "fast-check";
import { doc, text, pid, tx, spliceAt, materialize, apply, emptyHistory, commit, undo, createAllocator, type Transaction } from "@zettel/model";
import {
  arbBaseDoc, arbConcurrentPair, arbMarkerBase, arbMarkerPair, arbMultiAgentBase, arbCrossPair,
  arbCoincidentInsertTriple, arbUndoTriple, arbSameAgentDeleteReviveDelete, arbCrossAgentReviveThenDelete,
} from "./arbitraries.js";
import { deliveryOrderFree, rawDeliver, type DeliveryDivergence } from "./delivery-order.js";

test("delivery-order survey: classify order-freeness across the concurrent corpus", () => {
  // Use fc.sample to draw fixed corpora, then run the (deterministic) property on each.
  const draws: Array<[string, () => DeliveryDivergence | null]> = [];
  for (const [d, [t1, t2]] of fc.sample(arbBaseDoc.chain((b) => fc.tuple(fc.constant(b), arbConcurrentPair(b))), 400))
    draws.push(["concurrent-splice/mark", () => deliveryOrderFree(d, [t1, t2])]);
  for (const [d, [t1, t2]] of fc.sample(arbMarkerBase.chain((b) => fc.tuple(fc.constant(b), arbMarkerPair(b))), 300))
    draws.push(["marker-block", () => deliveryOrderFree(d, [t1, t2])]);
  for (const [d, [t1, t2]] of fc.sample(arbMultiAgentBase.chain((b) => fc.tuple(fc.constant(b), arbCrossPair(b))), 300))
    draws.push(["cross-agent-splice", () => deliveryOrderFree(d, [t1, t2])]);
  for (const [d, [t1, t2, t3]] of fc.sample(arbBaseDoc.chain((b) => fc.tuple(fc.constant(b), arbCoincidentInsertTriple(b))), 200))
    draws.push(["coincident-insert-triple", () => deliveryOrderFree(d, [t1, t2, t3])]);
  // Undo family: [localEdit, undo-counter-tx, remoteEdit] — the undo tx is obtained via the
  // REAL undo engine (commit + undo against a throwaway History), so it carries the actual
  // counter-ids/re-inserted content. This is where raw delivery's dep-buffering (the undo tx
  // depends on localEdit's inserted ids and/or a captured anchor) actually gets exercised.
  for (const [d, [t1, t2, t3]] of fc.sample(arbBaseDoc.chain((b) => fc.tuple(fc.constant(b), arbUndoTriple(b))), 300))
    draws.push(["undo-local-remote", () => deliveryOrderFree(d, [t1, t2, t3])]);
  // Revive family (Task 8): re-runs the survey now that undo-of-delete REVIVES (a liveness LWW
  // register write) instead of re-inserting a lookalike copy. Pin (a): same-agent
  // delete->revive->delete (control — pidCompare's counter tie-break should make this exact
  // regardless of delivery order). Pin (b): a causally-later CROSS-agent delete after the
  // revive — the shape where pidCompare's agent-first comparator could disagree with causal
  // recency; both agent-name orderings are drawn (see REVIVE_AGENT_PAIRS in arbitraries.ts).
  for (const [d, [t1, t2, t3]] of fc.sample(arbBaseDoc.chain((b) => fc.tuple(fc.constant(b), arbSameAgentDeleteReviveDelete(b))), 300))
    draws.push(["revive-same-agent-chain", () => deliveryOrderFree(d, [t1, t2, t3])]);
  for (const [d, [t1, t2, t3]] of fc.sample(arbBaseDoc.chain((b) => fc.tuple(fc.constant(b), arbCrossAgentReviveThenDelete(b))), 300))
    draws.push(["revive-cross-agent-delete", () => deliveryOrderFree(d, [t1, t2, t3])]);

  const byFamily = new Map<string, DeliveryDivergence[]>();
  let processed = 0;
  for (const [fam, run] of draws) {
    const d = run(); // rawDeliver must never THROW on a causal order — that would be a bug, not a divergence
    processed++;
    if (d) { const a = byFamily.get(fam) ?? []; a.push(d); byFamily.set(fam, a); }
  }

  // Emit the classification (the deliverable). This console line is READ by the controller
  // to route Task 4; keep it.
  const summary = [...byFamily.entries()].map(([f, ds]) => `${f}: ${ds.length} divergence(s), kinds=${[...new Set(ds.map((d) => d.kind))].join("/")}`);
  // eslint-disable-next-line no-console
  console.log("DELIVERY-ORDER SURVEY:\n" + (summary.length ? summary.join("\n") : "fully order-free across all families"));

  // REAL assertion — totality: the survey ran the property over every draw without
  // rawDeliver/deliveryOrderFree throwing (a non-causal order or a delivery bug would
  // throw). The divergence CLASSIFICATION (order-freeness) is data the controller reads
  // from the survey line above to route Task 4; it is not a pass/fail gate here.
  expect(processed).toBe(draws.length);
});

// REGRESSION (Step 4): the survey found divergences only at coincident-insert anchors —
// two concurrent transactions both splicing after the SAME position. This is the minimal,
// hand-shrunk instance: two single-char inserts from distinct agents, both anchored at
// "doc-start" of a one-character base doc. Raw (unrebased) causal delivery orders them
// oppositely depending on arrival order — there is no tie-break rule (agent id, etc.)
// applied when no rebase runs, unlike `rebase`/`apply` which do resolve this deterministically.
// Pins the outcome-2 classification: raw delivery is order-free EXCEPT at coincident anchors.
test("regression: raw delivery diverges on two concurrent same-anchor inserts (coincident-insert minimal case)", () => {
  const base = doc(text(pid("base", 0), "x"));
  const t1 = tx({ origin: "a", agent: "a" }, spliceAt(base, 0, 0, [text(pid("a", 0), "A")]));
  const t2 = tx({ origin: "b", agent: "b" }, spliceAt(base, 0, 0, [text(pid("b", 0), "B")]));

  // The divergence: delivering [t1, t2] vs [t2, t1] raw produces different documents.
  expect(materialize(rawDeliver(base, [t1, t2]))).toBe("BAx");
  expect(materialize(rawDeliver(base, [t2, t1]))).toBe("ABx");

  const divergence = deliveryOrderFree(base, [t1, t2]);
  expect(divergence).not.toBeNull();
  expect(divergence?.kind).toBe("raw-vs-raw");
});

// FIXED DIVERGENCE CLASS (Step 3, undo family; was Task 5's dup-regression, now flipped
// to pin the FIX) — distinct from coincident-insert-anchor. `invert()` used to re-insert
// previously-deleted content, REUSING the original position ids, so after an undo
// resurrected deleted content the doc held TWO atoms sharing that id: a dead tombstone at
// the old slot and a live copy at the resurrected slot. `spliceRuns` matches an insert's
// `after` anchor against EVERY atom with that id, so a third-party op anchored there got
// its content spliced in TWICE if it landed after the resurrection in delivery order.
//
// `invertSplice` (packages/model/src/transaction.ts) now REVIVES the deleted ids in place
// instead of re-inserting a lookalike copy — same ids, no duplicate atom. A third party's
// anchor therefore matches exactly ONE atom regardless of delivery order, so the
// duplication is gone AND the two delivery orders converge (no divergence at all, not even
// a tie-break-style raw-vs-raw one). Minimal hand-shrunk case: base "ajvea" (ids base:0..4).
// Local deletes "vea" (base:2..4, real undo obtained via commit+undo — the actual engine,
// not a hand-rolled inverse). Remote independently inserts "R" anchored after base:4 (a
// legitimate anchor into the shared base).
test("regression: undo's revive-in-place no longer duplicates a third party's anchored insert (dup-regression, flipped to pin the fix)", () => {
  const base = doc(text(pid("base", 0), "ajvea"));
  const t1 = tx({ origin: "a", agent: "a" }, spliceAt(base, 2, 3, undefined, undefined, undefined, pid("a", 900))); // delete "vea"
  const afterLocal = apply(base, t1);
  const h = commit(emptyHistory("a"), t1, base);
  const alloc = createAllocator("a", 1_000_000);
  const { history: h2 } = undo(h, afterLocal, alloc, 0);
  const undoTx: Transaction = h2.log[h2.log.length - 1]!.tx; // the real undo tx (revives base:2..4 in place, same ids)
  const t3 = tx({ origin: "b", agent: "b" }, spliceAt(base, 5, 0, [text(pid("b", 0), "R")]));

  // Same three causal transactions, two causal orders — both now converge on a SINGLE "R",
  // regardless of whether the revive is delivered before or after the remote insert.
  expect(materialize(rawDeliver(base, [t1, undoTx, t3]))).toBe("ajveaR"); // FIXED: no longer "ajveaRR"
  expect(materialize(rawDeliver(base, [t1, t3, undoTx]))).toBe("ajveaR");

  const divergence = deliveryOrderFree(base, [t1, undoTx, t3]);
  expect(divergence).toBeNull(); // no divergence of any kind — revive-in-place is order-free here
});

// NON-VACUITY (Task 8, Step 4): the revive family (600 draws: 300 same-agent chain + 300
// cross-agent chain, both agent-name orderings) found ZERO divergences — this pins the
// ADVERSARIAL cross-agent pairing by hand so that result isn't just "the interesting case
// never got drawn". pidCompare is agent-first-then-counter (packages/model/src/ids.ts), so
// the liveness register's winner is decided by AGENT NAME, not causal recency. Here agent "z"
// deletes p and undoes (revives p, real engine via commit+undo); agent "a" — whose name sorts
// BEFORE "z" — then deletes p again, built against the POST-REVIVE doc, so it is causally
// LATER than the revive. Because "a" < "z" by pidCompare, the causally-later delete does NOT
// outrank the earlier revive's livenessId: p survives as LIVE. That is a real semantic
// asymmetry (a causally-later cross-agent write can silently lose to an earlier one — see
// docs/war-stories.md) worth documenting for Task 10's ADR, but it is NOT a delivery-order
// divergence: every causal delivery order agrees on the same (surprising but consistent)
// outcome, so `deliveryOrderFree` is null and Task 8's escalation criterion is NOT triggered.
test("regression: revive-family cross-agent race is order-free even in the adversarial agent-name pairing (asymmetry does not bite as a divergence)", () => {
  const base = doc(text(pid("base", 0), "p"));
  const t1 = tx({ origin: "z", agent: "z" }, spliceAt(base, 0, 1, undefined, undefined, undefined, pid("z", 900))); // agent "z" deletes p
  const afterT1 = apply(base, t1);
  const h = commit(emptyHistory("z"), t1, base);
  const alloc = createAllocator("z", 1_000_000);
  const { history: h2 } = undo(h, afterT1, alloc, 0);
  const t2: Transaction = h2.log[h2.log.length - 1]!.tx; // agent "z" undoes -> revives p (real engine, same ids)
  const afterT2 = apply(afterT1, t2);
  // Agent "a" (sorts BEFORE "z") deletes p, causally LATER than the revive (built off afterT2).
  const t3 = tx({ origin: "a", agent: "a" }, spliceAt(afterT2, 0, 1, undefined, undefined, undefined, pid("a", 900)));

  // Every causal delivery order agrees: "a"'s causally-later delete loses the LWW race to
  // "z"'s earlier revive (agent-first pidCompare), so p stays live in ALL of them.
  expect(materialize(rawDeliver(base, [t1, t2, t3]))).toBe("p");
  expect(materialize(rawDeliver(base, [t1, t3, t2]))).toBe("p");
  expect(materialize(rawDeliver(base, [t3, t1, t2]))).toBe("p");

  const divergence = deliveryOrderFree(base, [t1, t2, t3]);
  expect(divergence).toBeNull(); // order-free — the asymmetry is consistent, not order-dependent
});

test("rawDeliver forwards each transaction's clock: a later clock wins whichever name sorts higher", () => {
  // "zz" deletes the "h" at clock 1; "aa" revives it at clock 2. By name alone "zz" would win; by
  // clock "aa" does, in either delivery order, exactly as `apply` decides it.
  const P = pid("s", 0);
  const base = doc(text(P, "hi"));
  const del: Transaction = { meta: { origin: "t", agent: "zz", clock: 1 }, ops: [{ op: "splice", deleteIds: [P], livenessId: pid("zz", 1) }] };
  const rev: Transaction = { meta: { origin: "t", agent: "aa", clock: 2 }, ops: [{ op: "splice", deleteIds: [], reviveIds: [P], livenessId: pid("aa", 1) }] };
  expect(materialize(apply(apply(base, del), rev))).toBe("hi");
  expect(materialize(rawDeliver(base, [del, rev]))).toBe("hi");
  expect(materialize(rawDeliver(base, [rev, del]))).toBe("hi");
});

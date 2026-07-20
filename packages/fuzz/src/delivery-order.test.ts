import { test, expect } from "vitest";
import fc from "fast-check";
import { doc, text, pid, tx, spliceAt, materialize, apply, emptyHistory, commit, undo, type Transaction } from "@zettel/model";
import { arbBaseDoc, arbConcurrentPair, arbMarkerBase, arbMarkerPair, arbMultiAgentBase, arbCrossPair, arbCoincidentInsertTriple, arbUndoTriple } from "./arbitraries.js";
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
  const { history: h2 } = undo(h, afterLocal);
  const undoTx: Transaction = h2.log[h2.log.length - 1]!.tx; // the real undo tx (revives base:2..4 in place, same ids)
  const t3 = tx({ origin: "b", agent: "b" }, spliceAt(base, 5, 0, [text(pid("b", 0), "R")]));

  // Same three causal transactions, two causal orders — both now converge on a SINGLE "R",
  // regardless of whether the revive is delivered before or after the remote insert.
  expect(materialize(rawDeliver(base, [t1, undoTx, t3]))).toBe("ajveaR"); // FIXED: no longer "ajveaRR"
  expect(materialize(rawDeliver(base, [t1, t3, undoTx]))).toBe("ajveaR");

  const divergence = deliveryOrderFree(base, [t1, undoTx, t3]);
  expect(divergence).toBeNull(); // no divergence of any kind — revive-in-place is order-free here
});

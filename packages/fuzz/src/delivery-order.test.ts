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

// NEW DIVERGENCE CLASS (Step 3, undo family) — distinct from coincident-insert-anchor.
// `invert()`'s re-insertion of previously-deleted content REUSES the original position ids
// (transaction.ts's sliceOnePosition preserves startId), so after an undo resurrects deleted
// content, the doc holds TWO atoms sharing that id: a dead tombstone at the old slot and a
// live copy at the resurrected slot. `spliceRuns` matches an insert's `after` anchor against
// EVERY atom with that id (ops.ts: `if (pidEquals(a.id, after)) out.push(...contentAtoms)`),
// so a third-party op anchored at that (now-duplicated) id gets its content spliced in TWICE
// if it lands AFTER the resurrection in delivery order — a real content-duplication bug, not
// a mere tie-break/reordering ambiguity. Confirmed to reproduce identically via a rebase-based
// sequential apply (not just rawDeliver), so it is not purely a raw-delivery/buffering artifact.
// Minimal hand-shrunk case: base "ajvea" (ids base:0..4). Local deletes "vea" (base:2..4, real
// undo obtained via commit+undo — the actual engine, not a hand-rolled inverse). Remote
// independently inserts "R" anchored after base:4 (a legitimate anchor into the shared base).
test("regression: undo's id-reusing resurrection duplicates a third party's anchored insert (new divergence class, not coincident-anchor)", () => {
  const base = doc(text(pid("base", 0), "ajvea"));
  const t1 = tx({ origin: "a", agent: "a" }, spliceAt(base, 2, 3, undefined, undefined, undefined, pid("a", 900))); // delete "vea"
  const afterLocal = apply(base, t1);
  const h = commit(emptyHistory("a"), t1, base);
  const { history: h2 } = undo(h, afterLocal);
  const undoTx: Transaction = h2.log[h2.log.length - 1]!.tx; // the real undo tx (re-inserts "vea", reusing ids base:2..4)
  const t3 = tx({ origin: "b", agent: "b" }, spliceAt(base, 5, 0, [text(pid("b", 0), "R")]));

  // Same three causal transactions, two causal orders — remote's single "R" is duplicated
  // to "RR" iff the undo (resurrection) is delivered BEFORE the remote insert.
  expect(materialize(rawDeliver(base, [t1, undoTx, t3]))).toBe("ajveaRR"); // BUG: duplicated
  expect(materialize(rawDeliver(base, [t1, t3, undoTx]))).toBe("ajveaR"); // single insert

  const divergence = deliveryOrderFree(base, [t1, undoTx, t3]);
  expect(divergence).not.toBeNull();
  expect(divergence?.kind).toBe("raw-vs-raw");
});

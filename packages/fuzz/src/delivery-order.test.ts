import { test, expect } from "vitest";
import fc from "fast-check";
import { doc, text, pid, tx, spliceAt, materialize } from "@zettel/model";
import { arbBaseDoc, arbConcurrentPair, arbMarkerBase, arbMarkerPair, arbMultiAgentBase, arbCrossPair, arbCoincidentInsertTriple } from "./arbitraries.js";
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

// Tier-2 scaling for ADR 023's condition 1, in the shape ADR 022's enforcement section requires:
// spy on call counts, sweep sizes, never wall time. A bound proven at one small fixture is one
// point on a curve nobody swept.
import { expect, test } from "vitest";
import { pid, text, tx, spliceAt } from "@zettel/model";
import { createStore } from "@zettel/editor-core";
import { buildAgedRecord } from "./aged-record.js";

const SIZES = [8, 80, 800] as const;

test("an in-order peer transaction costs ONE apply at every record size", () => {
  for (const n of SIZES) {
    const base = buildAgedRecord(n);
    const store = createStore(base, { agent: "local" });
    store.getDoc();
    const before = store.debugApplyCount();

    const t = tx({ origin: "peer", agent: "peer" }, spliceAt(store.getDoc(), 1, 0, [text(pid("peer", 0), "Z")]));
    store.applyExternal([{ txn: t, order: { seq: 1, agent: "peer", counter: 0 }, consumed: 0 }]);
    store.getDoc();

    expect(store.debugApplyCount() - before, `n=${n}: an in-order arrival must not re-derive`).toBe(1);
  }
});

test("an out-of-order peer transaction costs the window, not the record", () => {
  for (const n of SIZES) {
    const base = buildAgedRecord(n);
    const store = createStore(base, { agent: "local" });
    // 100 in-order peer transactions.
    for (let i = 0; i < 100; i++) {
      const t = tx({ origin: "peer", agent: "peer" }, spliceAt(store.getDoc(), 1, 0, [text(pid("peer", i), "x")]));
      store.applyExternal([{ txn: t, order: { seq: i + 10, agent: "peer", counter: i }, consumed: i }]);
    }
    store.getDoc();
    const before = store.debugApplyCount();

    const s = tx({ origin: "late", agent: "late" }, spliceAt(base, 1, 0, [text(pid("late", 0), "S")]));
    store.applyExternal([{ txn: s, order: { seq: 105, agent: "late", counter: 0 }, consumed: 0 }]);
    store.getDoc();

    const cost = store.debugApplyCount() - before;
    expect(cost, `n=${n}: replayed ${cost}; must be window-bounded, not record-bounded`).toBeLessThanOrEqual(70);
  }
});

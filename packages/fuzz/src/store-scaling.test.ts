// Tier-2 scaling for ADR 023's condition 1, in the shape ADR 022's enforcement section requires:
// spy on call counts, sweep sizes, never wall time. A bound proven at one small fixture is one
// point on a curve nobody swept.
//
// WHAT THE `n` SWEEP DOES AND DOES NOT PROVE (found during review, recorded so the next reader
// isn't misled): `n` here is `buildAgedRecord`'s BLOCK COUNT -- the size of the base DOCUMENT --
// not the Store's txn LOG length. `Store.getDoc()`'s counted `apply()` calls are a pure function
// of log length (see store.ts's `getDoc`/`invalidateFrom`): nothing on that path reads document
// content to decide how many times to call `apply()`. So sweeping `n` is honest evidence that
// derivation cost carries no O(document-size) tax -- worth pinning, since a future change could
// add one -- but it CANNOT by itself expose a regression in the log-length-bounded fast path ADR
// 023 condition 1 actually describes ("bounded by the concurrency window rather than record
// size"); that axis is log length, which both tests below vary via a 100-entry build-up, not via
// `n`. Do not read "passes at every n" as proof the suffix-replay fast path works -- it isn't;
// see each test's own comment for what actually discriminates it.
import { expect, test } from "vitest";
import { pid, text, tx, spliceAt } from "@zettel/model";
import { createStore } from "@zettel/editor-core";
import { buildAgedRecord } from "./aged-record.js";

const SIZES = [8, 80, 800] as const;

test("an in-order peer transaction costs ONE apply at every record size", () => {
  for (const n of SIZES) {
    const base = buildAgedRecord(n);
    const store = createStore(base, { agent: "local" });
    // 100 in-order peer transactions BEFORE the measured one, and a `getDoc()` to warm the memo,
    // so the measured arrival lands on a NON-EMPTY log. This is load-bearing, not padding: against
    // an EMPTY log, "resume from the memo prefix" and "reset to base and re-derive" both cost
    // exactly 1 apply -- indistinguishable -- so a fast-path regression could not fail this
    // assertion. Verified by injection (task-6-report.md): with the checkpoint/prefix fast path
    // disabled, this same shape costs ~101 applies, not 1.
    for (let i = 0; i < 100; i++) {
      const t = tx({ origin: "peer", agent: "peer" }, spliceAt(store.getDoc(), 1, 0, [text(pid("peer", i), "x")]));
      store.applyExternal([{ txn: t, order: { seq: i + 10, agent: "peer", counter: i }, consumed: i }]);
    }
    store.getDoc();
    const before = store.debugApplyCount();

    const t = tx({ origin: "peer", agent: "peer" }, spliceAt(store.getDoc(), 1, 0, [text(pid("peer", 100), "Z")]));
    store.applyExternal([{ txn: t, order: { seq: 110, agent: "peer", counter: 100 }, consumed: 100 }]);
    store.getDoc();

    expect(store.debugApplyCount() - before, `n=${n}: an in-order arrival into a warm 100-entry log must not re-derive`).toBe(1);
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

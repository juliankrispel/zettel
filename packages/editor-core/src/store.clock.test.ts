// The replay Store is the second engine allowed to stamp a clock (causal-clock Task 7). It never
// invents one: the caller's Lamport `seq` IS the clock of a local commit/undo/redo. A peer's
// transaction is logged and replayed with the `meta` it arrived with -- its OrderKey's seq is a
// replay rank, never a clock.
import { describe, expect, test } from "vitest";
import {
  doc, marker, text, pid, tx, spliceAt, serialize, materialize, isDeleted, highClock,
  type Doc, type Transaction, type Allocator,
} from "@zettel/model";
import { createStore, type ExternalEntry } from "./store.js";

const seed = (): Doc => doc(marker(pid("seed", 0), "paragraph"), text(pid("seed", 1), "hello world"));

const bang = (d: Doc, alloc: Allocator) => ({
  txn: tx({ origin: "insert", agent: alloc.agent }, spliceAt(d, 1, 0, [text(alloc.alloc(1)[0]!, "!")])),
  extra: null,
});

describe("store stamps seq as the clock", () => {
  test("commit(seq) writes seq as the transaction's clock", () => {
    const s = createStore(seed(), { agent: "julian" });
    const r = s.commit(4, bang);
    expect(r.txn.meta.clock).toBe(4);
    expect(s.logTxnAt(0)!.meta.clock).toBe(4);
    expect(highClock(s.getDoc())).toBe(4);
    const u = s.undo(5) as { txn: Transaction };
    expect(u.txn.meta.clock).toBe(5);
    const re = s.redo(6)!;
    expect(re.txn.meta.clock).toBe(6);
    expect(highClock(s.getDoc())).toBe(6);
  });

  test("commit refuses a seq that does not exceed the document's clock", () => {
    const store = createStore(seed(), { agent: "julian" });
    store.commit(3, bang);
    expect(() => store.commit(3, bang)).toThrow("store: seq 3 does not exceed the doc's clock 3");
    expect(() => store.commit(2, bang)).toThrow("store: seq 2 does not exceed the doc's clock 3");
    expect(() => store.undo(3)).toThrow("store: seq 3 does not exceed the doc's clock 3");
    expect(() => store.redo(1)).toThrow("store: seq 1 does not exceed the doc's clock 3");
    // A refused commit leaves nothing behind.
    expect(store.logKeys()).toHaveLength(1);
    expect(store.commit(4, bang).txn.meta.clock).toBe(4);
  });

  test("an insert-only peer at clock 7 makes seq 7 refused on a fresh store", () => {
    const s = createStore(seed(), { agent: "julian" });
    const base = seed();
    s.applyExternal([{
      txn: tx({ origin: "insert", agent: "peer", clock: 7 }, spliceAt(base, 1, 0, [text(pid("peer", 0), "P")])),
      order: { seq: 7, agent: "peer", counter: 0 },
      consumed: 0,
    }]);
    expect(() => s.commit(7, bang)).toThrow("store: seq 7 does not exceed the doc's clock 7");
    expect(s.commit(8, bang).txn.meta.clock).toBe(8);
  });

  test("a late peer arrival that rewinds the replay does not lower the clock", () => {
    const s = createStore(seed(), { agent: "julian" });
    const base = seed();
    const peer = (seq: number, counter: number): ExternalEntry => ({
      txn: tx({ origin: "insert", agent: "peer", clock: seq }, spliceAt(base, 1, 0, [text(pid("peer", counter), "P")])),
      order: { seq, agent: "peer", counter },
      consumed: counter,
    });
    s.applyExternal([peer(2, 0)]);
    s.commit(5, bang);
    s.applyExternal([peer(1, 1)]); // lands BEHIND the commit: the replay rewinds to base
    expect(() => s.commit(5, bang)).toThrow("store: seq 5 does not exceed the doc's clock 5");
  });

  test("a seq of 0 on a clockless document is accepted and stays clockless", () => {
    const s = createStore(seed(), { agent: "julian" });
    const r = s.commit(0, bang);
    expect("clock" in r.txn.meta).toBe(false);
    const u = s.undo(0) as { txn: Transaction };
    expect("clock" in u.txn.meta).toBe(false);
    expect(highClock(s.getDoc())).toBe(0);
    expect(serialize(s.getDoc())).not.toContain('"clock"');
  });

  test("a peer transaction with no clock is replayed at clock zero even with a seq", () => {
    const s = createStore(seed(), { agent: "julian" });
    const base = seed();
    const entry: ExternalEntry = {
      txn: tx({ origin: "insert", agent: "peer" }, spliceAt(base, 1, 0, [text(pid("peer", 0), "P")])),
      order: { seq: 9, agent: "peer", counter: 0 },
      consumed: 0,
    };
    s.applyExternal([entry]);
    expect("clock" in s.logTxnAt(0)!.meta).toBe(false);
    expect(highClock(s.getDoc())).toBe(0);
    expect(serialize(s.getDoc())).not.toContain('"clock"');
  });

  test("a canonicalizer that rebuilds meta cannot drop the clock", () => {
    const rebuild = (t: Transaction): Transaction => ({ ops: t.ops, meta: { origin: t.meta.origin, agent: t.meta.agent } });
    const s = createStore(seed(), { agent: "julian", canonicalizeTxn: rebuild });
    expect(s.commit(2, bang).txn.meta.clock).toBe(2);
    expect(s.logTxnAt(0)!.meta.clock).toBe(2);
    const base = seed();
    s.applyExternal([{
      txn: tx({ origin: "insert", agent: "peer", clock: 7 }, spliceAt(base, 1, 0, [text(pid("peer", 0), "P")])),
      order: { seq: 7, agent: "peer", counter: 0 },
      consumed: 0,
    }]);
    expect(s.logTxnAt(1)!.meta.clock).toBe(7);
    expect(highClock(s.getDoc())).toBe(7);
  });

  test("two replicas given the same transactions in different arrival order serialize identically", () => {
    // A register conflict where CLOCK order and NAME order disagree: "zz" (higher name) deletes the
    // "h" at seq 1; "aa" (lower name) revives it at seq 2. By name alone "zz" would win and the "h"
    // would stay dead; by clock "aa" wins and it is live -- on both replicas, whatever arrived first.
    const P = pid("seed", 1);
    const zz = createStore(seed(), { agent: "zz" });
    const del = zz.commit(1, (d, alloc) => ({
      txn: tx({ origin: "delete", agent: "zz" }, spliceAt(d, 1, 1, undefined, undefined, undefined, alloc.alloc(1)[0]!)),
      extra: null,
    }));
    const aa = createStore(seed(), { agent: "aa" });
    aa.applyExternal([{ txn: del.txn, order: { seq: 1, agent: "zz", counter: del.from }, consumed: del.from + del.used - 1 }]);
    const rev = aa.commit(2, (_d, alloc) => ({
      txn: { meta: { origin: "revive", agent: "aa" }, ops: [{ op: "splice", deleteIds: [], reviveIds: [P], livenessId: alloc.alloc(1)[0]! }] },
      extra: null,
    }));
    expect(rev.txn.meta.clock).toBe(2);

    const delEntry: ExternalEntry = { txn: del.txn, order: { seq: 1, agent: "zz", counter: del.from }, consumed: del.from + del.used - 1 };
    const revEntry: ExternalEntry = { txn: rev.txn, order: { seq: 2, agent: "aa", counter: rev.from }, consumed: rev.from + rev.used - 1 };

    const forward = createStore(seed(), { agent: "obs" }); forward.applyExternal([delEntry]); forward.applyExternal([revEntry]);
    const reverse = createStore(seed(), { agent: "obs" }); reverse.applyExternal([revEntry]); reverse.applyExternal([delEntry]);
    expect(serialize(forward.getDoc())).toBe(serialize(reverse.getDoc()));
    expect(serialize(aa.getDoc())).toBe(serialize(forward.getDoc()));
    expect(isDeleted(forward.getDoc(), P)).toBe(false);
    expect(materialize(forward.getDoc())).toBe(" hello world");
  });
});

describe("store refuses a seq that is not a clock", () => {
  test.each([-1, 1.5, NaN, Infinity, 2 ** 53])("commit, undo and redo refuse seq %s before touching anything", (bad) => {
    const s = createStore(seed(), { agent: "julian" });
    s.commit(1, bang);
    const before = serialize(s.getDoc());
    let built = 0;
    const message = `store: seq ${bad} is not a non-negative safe integer`;
    expect(() => s.commit(bad, (d, alloc) => { built++; return bang(d, alloc); })).toThrow(message);
    expect(() => s.undo(bad)).toThrow(message);
    expect(() => s.redo(bad)).toThrow(message);
    expect(built).toBe(0);
    expect(s.logKeys()).toHaveLength(1);
    expect(serialize(s.getDoc())).toBe(before);
    expect(s.commit(2, bang).txn.meta.clock).toBe(2);
  });
});

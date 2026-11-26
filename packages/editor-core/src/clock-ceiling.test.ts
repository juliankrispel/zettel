// At the clock ceiling (`MAX_CLOCK`, the largest safe integer) the two engines differ. The txn-loop
// degrades to name order: a local write is stamped WITH the ceiling, ties on clock, and the
// writer's name decides, as before the clock existed, and every peer still converges. The replay
// Store REFUSES every local write: its log order would tie on seq and let the name replay a local
// write before the peer write it was built on (see the Store tests below).
import { describe, expect, test } from "vitest";
import {
  apply, doc, isDeleted, island, marker, MAX_CLOCK, pid, revive, serialize, spliceAt, text, tx,
  type Allocator, type Doc, type PositionId, type Transaction,
} from "@zettel/model";
import { createStore } from "./store.js";
import { createTxnLoop } from "./txn-loop.js";

const P0 = pid("m", 0); // the paragraph marker
const H = [pid("m", 1), pid("m", 2), pid("m", 3)] as const; // "hey"
const base = (): Doc => doc(marker(P0, "paragraph"), text(H[0], "hey"));
// A peer, "m", deletes "hey" at the ceiling.
const peerDelete: Transaction = {
  meta: { origin: "peer", agent: "m", clock: MAX_CLOCK },
  ops: [{ op: "splice", deleteIds: [...H], livenessId: pid("m", 10) }],
};
// A peer inserts an unregistered island whose props hold a stamp at the ceiling, clocklessly.
const peerCeilingIsland: Transaction = {
  meta: { origin: "peer", agent: "m" },
  ops: [{ op: "splice", deleteIds: [], insert: { after: H[2], content: [
    island(pid("m", 20), "clock-ceiling-unregistered", { by: { agent: "m", counter: 21, clock: MAX_CLOCK } }, {}),
  ] } }],
};
const ceilings: readonly (readonly [string, Transaction])[] = [
  ["a peer transaction at MAX_CLOCK", peerDelete],
  ["an unregistered island's props holding a MAX_CLOCK stamp", peerCeilingIsland],
];

const bang = (d: Doc, a: Allocator) => ({ txn: tx({ origin: "user", agent: "u" }, spliceAt(d, 1, 0, [text(a.alloc(1)[0]!, "!")])), extra: null });

describe("txn-loop at the ceiling", () => {
  for (const [name, t] of ceilings) {
    test(`after ${name}, nextClock is MAX_CLOCK and a local commit is stamped with it`, () => {
      const loop = createTxnLoop(base(), { agent: "u" });
      loop.applyExternal(t, {});
      expect(loop.nextClock()).toBe(MAX_CLOCK);
      loop.commit(tx({ origin: "user", agent: "u" }, spliceAt(loop.getDoc(), 1, 0, [text(loop.alloc.alloc(1)[0]!, "!")])), "edit");
      const log = loop.getHistory().log;
      expect(log[log.length - 1]!.tx.meta.clock).toBe(MAX_CLOCK);
    });
  }
  // Both revives tie with the peer's delete on clock, so the name decides: "z" sorts above "m"
  // and wins; "a" sorts below and loses. That is the name-order fallback, not a bug.
  for (const [agent, wins] of [["z", true], ["a", false]] as const) {
    test(`a local revive by "${agent}" ${wins ? "wins" : "loses"} against the peer's ceiling delete`, () => {
      const loop = createTxnLoop(base(), { agent });
      loop.applyExternal(peerDelete, {});
      expect(H.every((id) => isDeleted(loop.getDoc(), id))).toBe(true);
      loop.commit(tx({ origin: "user", agent }, revive(loop.getDoc(), [...H], loop.alloc.alloc(1)[0]!)), "edit");
      const log = loop.getHistory().log;
      expect(log[log.length - 1]!.tx.meta.clock).toBe(MAX_CLOCK);
      expect(H.every((id) => isDeleted(loop.getDoc(), id))).toBe(!wins);
    });
  }
});

// The replay Store does NOT degrade: its log is ordered by (seq, agent, counter), and a local write
// at seq === MAX_CLOCK ties a peer's ceiling write on seq, so the NAME would decide which replays
// first. A local agent sorting below the peer would be replayed BEFORE the peer write it was built
// on, and an edit anchored on the peer's atom would be accepted, logged, and silently not in the
// doc. A loud refusal beats a silent loss: at the ceiling the Store refuses every local write.
describe("Store at the ceiling", () => {
  test("a commit anchored on a ceiling peer's atom, by an agent sorting below it, is refused, not silently lost", () => {
    const M = pid("m", 30);
    const peerInsert: Transaction = {
      meta: { origin: "peer", agent: "m", clock: MAX_CLOCK },
      ops: [{ op: "splice", deleteIds: [], insert: { after: H[2], content: [text(M, "M")] } }],
    };
    const s = createStore(base(), { agent: "a" });
    s.applyExternal([{ txn: peerInsert, order: { seq: MAX_CLOCK, agent: "m", counter: 30 }, consumed: 1 }]);
    const logBefore = s.logKeys().length;
    const docBefore = serialize(s.getDoc());
    const afterM = (d: Doc, a: Allocator) =>
      ({ txn: tx({ origin: "user", agent: "a" }, { op: "splice", deleteIds: [], insert: { after: M, content: [text(a.alloc(1)[0]!, "!")] } }), extra: null });
    expect(() => s.commit(MAX_CLOCK, afterM)).toThrow("store: seq 9007199254740991 does not exceed the doc's clock 9007199254740991");
    expect(s.logKeys().length).toBe(logBefore);
    expect(serialize(s.getDoc())).toBe(docBefore);
  });
  for (const agent of ["a", "z"]) {
    for (const [name, t] of ceilings) {
      test(`local agent "${agent}", after ${name}: commit, undo and redo are all refused`, () => {
        const s = createStore(base(), { agent });
        const bangAs = (d: Doc, a: Allocator) => ({ txn: tx({ origin: "user", agent }, spliceAt(d, 1, 0, [text(a.alloc(1)[0]!, "!")])), extra: null });
        // something to undo and something to redo, both written below the ceiling
        s.commit(1, bangAs);
        s.commit(2, bangAs);
        expect(s.undo(3)).not.toBeNull();
        s.applyExternal([{ txn: t, order: { seq: t.meta.clock ?? 4, agent: "m", counter: 10 }, consumed: 1 }]);
        const logBefore = s.logKeys().length;
        const stale = "store: seq 9007199254740991 does not exceed the doc's clock 9007199254740991";
        expect(() => s.commit(MAX_CLOCK, bangAs)).toThrow(stale);
        expect(() => s.undo(MAX_CLOCK)).toThrow(stale);
        expect(() => s.redo(MAX_CLOCK)).toThrow(stale);
        expect(() => s.commit(5, bangAs)).toThrow("store: seq 5 does not exceed the doc's clock 9007199254740991");
        expect(() => s.commit(MAX_CLOCK + 1, bangAs)).toThrow("store: seq 9007199254740992 is not a non-negative safe integer");
        expect(s.logKeys().length).toBe(logBefore);
      });
    }
  }
});

// Three writers at the ceiling on ONE liveness register: clocks tie, names order them, and every
// delivery order gives the same bytes.
test("three transactions at MAX_CLOCK from three agents converge in all six orders", () => {
  const ids: PositionId[] = [...H];
  const at = (agent: string, del: boolean): Transaction => ({
    meta: { origin: agent, agent, clock: MAX_CLOCK },
    ops: [{ op: "splice", deleteIds: del ? ids : [], ...(del ? {} : { reviveIds: ids }), livenessId: pid(agent, 50) }],
  });
  const txns = [at("a", true), at("m", false), at("z", true)];
  const orders = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
  const outs = orders.map((o) => serialize(o.reduce((d, i) => apply(d, txns[i]!), base())));
  for (const out of outs) expect(out).toEqual(outs[0]);
  // "z" sorts highest: its delete stands
  expect(H.every((id) => isDeleted(orders[0]!.reduce((d, i) => apply(d, txns[i]!), base()), id))).toBe(true);
});

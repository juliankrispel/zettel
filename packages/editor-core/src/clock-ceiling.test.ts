// At the clock ceiling (`MAX_CLOCK`, the largest safe integer) the engines degrade to name order
// rather than lock anyone out: a local write is stamped WITH the ceiling, ties on clock, and the
// writer's name decides, as before the clock existed. Every peer still converges.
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

describe("Store at the ceiling", () => {
  for (const [name, t] of ceilings) {
    test(`after ${name}: a commit at MAX_CLOCK is accepted, below and above it are refused, undo and redo work`, () => {
      const s = createStore(base(), { agent: "u" });
      s.applyExternal([{ txn: t, order: { seq: t.meta.clock ?? 1, agent: "m", counter: 10 }, consumed: 1 }]);
      expect(() => s.commit(5, bang)).toThrow("store: seq 5 does not exceed the doc's clock 9007199254740991");
      expect(() => s.commit(MAX_CLOCK + 1, bang)).toThrow("store: seq 9007199254740992 is not a non-negative safe integer");
      const c = s.commit(MAX_CLOCK, bang);
      expect(c.txn.meta.clock).toBe(MAX_CLOCK);
      const logged = s.logTxnAt(s.logKeys().length - 1);
      expect(logged?.meta.clock).toBe(MAX_CLOCK);
      const u = s.undo(MAX_CLOCK);
      expect(u !== null && !("barrier" in u) && u.txn.meta.clock).toBe(MAX_CLOCK);
      const r = s.redo(MAX_CLOCK);
      expect(r?.txn.meta.clock).toBe(MAX_CLOCK);
    });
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

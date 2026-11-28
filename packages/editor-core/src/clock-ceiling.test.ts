// At the clock ceiling (`MAX_CLOCK`, the largest safe integer) the txn-loop degrades to name
// order: a local write is stamped WITH the ceiling, ties on clock, and the writer's name decides,
// as before the clock existed, and every peer still converges.
import { describe, expect, test } from "vitest";
import {
  apply, doc, isDeleted, island, marker, MAX_CLOCK, pid, revive, serialize, spliceAt, text, tx,
  type Doc, type PositionId, type Transaction,
} from "@zettel/model";
import { createTxnLoop } from "./txn-loop.js";

const P0 = pid("m", 0); // the paragraph marker
const H = [pid("m", 1), pid("m", 2), pid("m", 3)] as const; // "hey"
const base = (): Doc => doc(marker(P0, "paragraph"), text(H[0], "hey"));
// A peer, "m", deletes "hey" at the ceiling.
const peerDelete: Transaction = {
  meta: { origin: "peer", peer: "m", clock: MAX_CLOCK },
  ops: [{ op: "splice", deleteIds: [...H], livenessId: pid("m", 10) }],
};
// A peer inserts an unregistered island whose props hold a stamp at the ceiling, clocklessly.
const peerCeilingIsland: Transaction = {
  meta: { origin: "peer", peer: "m" },
  ops: [{ op: "splice", deleteIds: [], insert: { after: H[2], content: [
    island(pid("m", 20), "clock-ceiling-unregistered", { by: { peer: "m", counter: 21, clock: MAX_CLOCK } }, {}),
  ] } }],
};
const ceilings: readonly (readonly [string, Transaction])[] = [
  ["a peer transaction at MAX_CLOCK", peerDelete],
  ["an unregistered island's props holding a MAX_CLOCK stamp", peerCeilingIsland],
];

describe("txn-loop at the ceiling", () => {
  for (const [name, t] of ceilings) {
    test(`after ${name}, nextClock is MAX_CLOCK and a local commit is stamped with it`, () => {
      const loop = createTxnLoop(base(), { peer: "u" });
      loop.applyExternal(t, {});
      expect(loop.nextClock()).toBe(MAX_CLOCK);
      loop.commit(tx({ origin: "user", peer: "u" }, spliceAt(loop.getDoc(), 1, 0, [text(loop.alloc.alloc(1)[0]!, "!")])), "edit");
      const log = loop.getHistory().log;
      expect(log[log.length - 1]!.tx.meta.clock).toBe(MAX_CLOCK);
    });
  }
  // Both revives tie with the peer's delete on clock, so the name decides: "z" sorts above "m"
  // and wins; "a" sorts below and loses. That is the name-order fallback, not a bug.
  for (const [peer, wins] of [["z", true], ["a", false]] as const) {
    test(`a local revive by "${peer}" ${wins ? "wins" : "loses"} against the peer's ceiling delete`, () => {
      const loop = createTxnLoop(base(), { peer });
      loop.applyExternal(peerDelete, {});
      expect(H.every((id) => isDeleted(loop.getDoc(), id))).toBe(true);
      loop.commit(tx({ origin: "user", peer }, revive(loop.getDoc(), [...H], loop.alloc.alloc(1)[0]!)), "edit");
      const log = loop.getHistory().log;
      expect(log[log.length - 1]!.tx.meta.clock).toBe(MAX_CLOCK);
      expect(H.every((id) => isDeleted(loop.getDoc(), id))).toBe(!wins);
    });
  }
});

// Three writers at the ceiling on ONE liveness register: clocks tie, names order them, and every
// delivery order gives the same bytes.
test("three transactions at MAX_CLOCK from three peers converge in all six orders", () => {
  const ids: PositionId[] = [...H];
  const at = (peer: string, del: boolean): Transaction => ({
    meta: { origin: peer, peer, clock: MAX_CLOCK },
    ops: [{ op: "splice", deleteIds: del ? ids : [], ...(del ? {} : { reviveIds: ids }), livenessId: pid(peer, 50) }],
  });
  const txns = [at("a", true), at("m", false), at("z", true)];
  const orders = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
  const outs = orders.map((o) => serialize(o.reduce((d, i) => apply(d, txns[i]!), base())));
  for (const out of outs) expect(out).toEqual(outs[0]);
  // "z" sorts highest: its delete stands
  expect(H.every((id) => isDeleted(orders[0]!.reduce((d, i) => apply(d, txns[i]!), base()), id))).toBe(true);
});

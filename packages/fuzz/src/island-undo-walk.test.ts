// Delivery order for liveness writes in a table's `rows` slot, with writes minted by the REAL undo
// engine (`undo`, inverting a row-removing splice with a fresh, allocator-sourced livenessId)
// racing concurrent writes on the SAME row. `table-liveness-convergence.test.ts` covers
// directly-authored writes only. Every causal delivery order must agree on the projection and on
// the stored bytes.
import { test } from "vitest";
import fc from "fast-check";

import {
  doc, pid, tx, apply, emptyHistory, commit, undo, createAllocator, findIsland, liveBlockIds, serialize, pidEquals,
  type Doc, type PositionId, type Transaction,
} from "@zettel/model";
import { tableIsland, addRow, removeRow } from "@zettel/test-islands";
import { causalOrders, deliveryOrderFree, rawDeliver } from "./delivery-order.js";

const ISLAND: PositionId = pid("t", 0);
const ROWS = [pid("row", 0), pid("row", 1), pid("row", 2)] as const;

const baseDoc: Doc = doc(tableIsland(ISLAND, [...ROWS], []));

const reviveRow = (id: PositionId, livenessId: PositionId): Transaction["ops"][number] =>
  ({ op: "splice", deleteIds: [], reviveIds: [id], livenessId, path: [{ islandId: ISLAND, slotId: "rows" }] });

const isRowLive = (d: Doc, row: PositionId): boolean =>
  liveBlockIds(findIsland(d, ISLAND)!.island.slots["rows"]!).some((id) => pidEquals(id, row));

const converges = (txns: readonly Transaction[], label: string): void => {
  const divergence = deliveryOrderFree(baseDoc, txns);
  if (divergence) throw new Error(`${label}: delivery-order divergence ${JSON.stringify(divergence)}`);
  const stored = causalOrders(txns).map((o) => serialize(rawDeliver(baseDoc, o)));
  if (stored.some((s) => s !== stored[0])) throw new Error(`${label}: stored-state divergence across delivery orders`);
};

// peer A removes a row, then its REAL undo revives it.
const removeThenUndo = (row: PositionId): { t1: Transaction; t2: Transaction; alloc: ReturnType<typeof createAllocator> } => {
  const t1 = tx({ origin: "a", peer: "a" }, removeRow(ISLAND, row, pid("a", 1)));
  const h = commit(emptyHistory("a"), t1, baseDoc);
  const alloc = createAllocator("a", 1_000_000);
  const { history: h2 } = undo(h, apply(baseDoc, t1), alloc, 0);
  return { t1, t2: h2.log[h2.log.length - 1]!.tx, alloc };
};

// Control: one peer's own ids increase, so the last remove wins in all 6 arrival orders.
test("same-peer remove row -> undo (revive) -> remove row leaves the row removed in every arrival order", () => {
  fc.assert(
    fc.property(fc.constantFrom(...ROWS), (row) => {
      const { t1, t2, alloc } = removeThenUndo(row);
      const t3 = tx({ origin: "a", peer: "a" }, removeRow(ISLAND, row, alloc.alloc(1)[0]!));
      const stored = new Set<string>();
      for (const order of [[t1, t2, t3], [t1, t3, t2], [t2, t1, t3], [t2, t3, t1], [t3, t1, t2], [t3, t2, t1]]) {
        const d = rawDeliver(baseDoc, order);
        if (isRowLive(d, row)) throw new Error(`row ${row.peer}:${row.counter} live after ${order.map((t) => t.meta.origin).join(",")}`);
        stored.add(serialize(d));
      }
      if (stored.size !== 1) throw new Error(`row ${row.peer}:${row.counter}: ${stored.size} stored states across arrival orders`);
    }),
    { numRuns: 300 },
  );
});

// Peer B, never having seen A's revive, removes or revives the SAME row. `peerB` spans both
// sides of "a" in peer-name order.
test("peer A's undo-produced revive vs peer B's concurrent remove/revive of the SAME row converges in every delivery order", () => {
  fc.assert(
    fc.property(fc.constantFrom(...ROWS), fc.constantFrom("0", "b", "z"), fc.boolean(), (row, peerB, bRemoves) => {
      const { t1, t2 } = removeThenUndo(row);
      const id = createAllocator(peerB, 2_000_000).alloc(1)[0]!;
      const t3 = tx({ origin: peerB, peer: peerB }, bRemoves ? removeRow(ISLAND, row, id) : reviveRow(row, id));
      converges([t1, t2, t3], `row ${row.peer}:${row.counter} peerB=${peerB} bRemoves=${bRemoves}`);
    }),
    { numRuns: 500 },
  );
});

// General: peer A commits two units, the second sometimes the real undo of the first, racing
// peer B's remove, revive or add (at "start") on overlapping rows.
interface PlanA { readonly row1: PositionId; readonly secondKind: "undo" | "remove" | "revive"; readonly row2: PositionId }
const arbPlanA: fc.Arbitrary<PlanA> = fc.record({
  row1: fc.constantFrom(...ROWS),
  secondKind: fc.constantFrom("undo", "remove", "revive"),
  row2: fc.constantFrom(...ROWS),
});

const buildPeerATxns = (plan: PlanA): Transaction[] => {
  const { t1, t2, alloc } = removeThenUndo(plan.row1);
  if (plan.secondKind === "undo") return [t1, t2];
  const id = alloc.alloc(1)[0]!;
  return [t1, tx({ origin: "a", peer: "a" }, plan.secondKind === "remove" ? removeRow(ISLAND, plan.row2, id) : reviveRow(plan.row2, id))];
};

interface PlanB { readonly peer: string; readonly row: PositionId; readonly kind: "remove" | "revive" | "add" }
const arbPlanB: fc.Arbitrary<PlanB> = fc.record({
  peer: fc.constantFrom("0", "b", "z"),
  row: fc.constantFrom(...ROWS),
  kind: fc.constantFrom("remove", "revive", "add"),
});

const buildPeerBTxns = (plan: PlanB): Transaction[] => {
  const meta = { origin: plan.peer, peer: plan.peer };
  if (plan.kind === "add") return [tx(meta, addRow(ISLAND, pid(`${plan.peer}z`, 0), "start"))];
  const id = createAllocator(plan.peer, 2_000_000).alloc(1)[0]!;
  return [tx(meta, plan.kind === "remove" ? removeRow(ISLAND, plan.row, id) : reviveRow(plan.row, id))];
};

test("a real local undo walk (peer A) racing concurrent row writes (peer B) on overlapping rows converges in every causal delivery order", () => {
  fc.assert(
    fc.property(arbPlanA, arbPlanB, (planA, planB) =>
      converges([...buildPeerATxns(planA), ...buildPeerBTxns(planB)], `planA=${JSON.stringify(planA)} planB=${JSON.stringify(planB)}`)),
    { numRuns: 500 },
  );
});

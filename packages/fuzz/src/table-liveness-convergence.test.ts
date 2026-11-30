// Concurrent writes to a table's `rows` and `columns` slots (remove, revive, add) from two peers
// converge regardless of delivery order, including races where both peers write the SAME row or
// column (one removes, the other revives): the live rows and columns agree, and so do the stored bytes.
import { test } from "vitest";
import fc from "fast-check";

import { apply, pid, doc, tx, liveBlockIds, serialize, type Doc, type IslandRun, type PositionId, type Transaction } from "@zettel/model";
import { tableIsland, addRow, addColumn, removeRow, removeColumn } from "@zettel/test-islands";
import { stableStringify } from "./properties.js";

const ISLAND: PositionId = pid("base", 1);
const ROWS = [pid("row", 0), pid("row", 1), pid("row", 2)] as const;
const COLS = [pid("col", 0), pid("col", 1), pid("col", 2)] as const;

// A 3x3 table.
const baseDoc: Doc = doc(tableIsland(ISLAND, [...ROWS], [...COLS]));

const findTable = (d: Doc): IslandRun => {
  const isl = [...d.store.runs()].find((r): r is IslandRun => r.kind === "island" && r.islandType === "table");
  if (!isl) throw new Error("no table island found in doc");
  return isl;
};

const revive = (slotId: "rows" | "columns", id: PositionId, livenessId: PositionId): Transaction["ops"][number] =>
  ({ op: "splice", deleteIds: [], reviveIds: [id], livenessId, path: [{ islandId: ISLAND, slotId }] });

// One peer's liveness-touching op. Remove and revive draw from the SAME small id set (weighted up
// relative to add) so two peers racing on the SAME id is reliably reached.
const arbLivenessOp = (peer: string, counterBase: number): fc.Arbitrary<Transaction> => {
  const lid = (n: number): PositionId => pid(peer, counterBase + n);
  const meta = { origin: peer, peer };
  return fc.oneof(
    { weight: 3, arbitrary: fc.constantFrom(...ROWS).map((id) => tx(meta, removeRow(ISLAND, id, lid(0)))) },
    { weight: 3, arbitrary: fc.constantFrom(...ROWS).map((id) => tx(meta, revive("rows", id, lid(1)))) },
    { weight: 2, arbitrary: fc.constantFrom(...COLS).map((id) => tx(meta, removeColumn(ISLAND, id, lid(2)))) },
    { weight: 2, arbitrary: fc.constantFrom(...COLS).map((id) => tx(meta, revive("columns", id, lid(3)))) },
    { weight: 1, arbitrary: fc.constantFrom(ROWS[1], "start" as const).map((after) => tx(meta, addRow(ISLAND, pid(`${peer}z`, 0), after))) },
    { weight: 1, arbitrary: fc.constantFrom(COLS[1], "start" as const).map((after) => tx(meta, addColumn(ISLAND, pid(`${peer}z`, 1), after))) },
  );
};

const arbLivenessPair: fc.Arbitrary<[Transaction, Transaction]> =
  fc.tuple(arbLivenessOp("a", 100), arbLivenessOp("b", 200));

const bothOrders = (base: Doc, ta: Transaction, tb: Transaction): [Doc, Doc] => [
  apply(apply(base, ta), tb),
  apply(apply(base, tb), ta),
];

const reading = (island: IslandRun): string => stableStringify({
  liveRows: liveBlockIds(island.slots["rows"]!).map((p) => `${p.peer}:${p.counter}`),
  liveCols: liveBlockIds(island.slots["columns"]!).map((p) => `${p.peer}:${p.counter}`),
});

test("concurrent writes to a table's rows and columns (remove/revive/add) converge identically across both delivery orders", () => {
  fc.assert(
    fc.property(arbLivenessPair, ([ta, tb]) => {
      const [left, right] = bothOrders(baseDoc, ta, tb);
      const L = reading(findTable(left));
      const R = reading(findTable(right));
      if (L !== R) throw new Error(`live rows/columns diverged across delivery orders:\n L=${L}\n R=${R}`);
      if (serialize(left) !== serialize(right)) throw new Error(`stored state diverged across delivery orders:\n L=${serialize(left)}\n R=${serialize(right)}`);
    }),
    { numRuns: 2000 },
  );
});

test("the corpus adds rows and columns at start", () => {
  const sample = fc.sample(arbLivenessPair, { numRuns: 2000, seed: 1 }).flat();
  const atStart = sample.filter((t) => t.ops.some((op) => op.op === "splice" && op.insert?.after === "doc-start"));
  if (!atStart.some((t) => t.ops[0]!.path![0]!.slotId === "rows") || !atStart.some((t) => t.ops[0]!.path![0]!.slotId === "columns"))
    throw new Error("no add at start generated for rows and columns");
});

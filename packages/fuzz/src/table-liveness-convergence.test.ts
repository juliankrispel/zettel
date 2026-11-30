// The Task 1 convergence gate for the axis LWW liveness registers: concurrent
// register writes (remove/revive/add) from >=2 peers must converge on an IDENTICAL
// liveRowIds/liveColIds reading regardless of delivery order — including races
// where BOTH peers write the SAME row/col id (one removes, the other revives), which is
// the shape the register (as opposed to the old monotonic tombstone list) exists to resolve.
import { test } from "vitest";
import fc from "fast-check";

import { apply, pid, doc, tx, type Doc, type IslandRun, type PositionId, type Transaction } from "@zettel/model";
import {
  registerBuiltinIslandsForTest, tableIsland,
  addRow, addColumn, removeRow, reviveRow, removeColumn, reviveColumn,
  liveRowIds, liveColIds,
} from "@zettel/test-islands";
import { stableStringify } from "./properties.js";

registerBuiltinIslandsForTest();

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

// One peer's liveness-touching op. Row/col remove-vs-revive both draw from the SAME small id
// set (weighted up relative to add) so two peers concurrently racing on the SAME id is
// reliably reached across the corpus, not left to luck.
const arbLivenessOp = (peer: string, counterBase: number): fc.Arbitrary<Transaction> => {
  const lid = (n: number): PositionId => pid(peer, counterBase + n);
  return fc.oneof(
    { weight: 3, arbitrary: fc.constantFrom(...ROWS).map((id) => tx({ origin: peer, peer }, removeRow(ISLAND, id, lid(0)))) },
    { weight: 3, arbitrary: fc.constantFrom(...ROWS).map((id) => tx({ origin: peer, peer }, reviveRow(ISLAND, id, lid(1)))) },
    { weight: 2, arbitrary: fc.constantFrom(...COLS).map((id) => tx({ origin: peer, peer }, removeColumn(ISLAND, id, lid(2)))) },
    { weight: 2, arbitrary: fc.constantFrom(...COLS).map((id) => tx({ origin: peer, peer }, reviveColumn(ISLAND, id, lid(3)))) },
    { weight: 1, arbitrary: fc.constant(tx({ origin: peer, peer }, addRow(ISLAND, pid(`${peer}z`, 0), ROWS[1]))) },
    { weight: 1, arbitrary: fc.constant(tx({ origin: peer, peer }, addColumn(ISLAND, pid(`${peer}z`, 1), COLS[1]))) },
  );
};

const arbLivenessPair: fc.Arbitrary<[Transaction, Transaction]> =
  fc.tuple(arbLivenessOp("a", 100), arbLivenessOp("b", 200));

const bothOrders = (base: Doc, ta: Transaction, tb: Transaction): [Doc, Doc] => [
  apply(apply(base, ta), tb),
  apply(apply(base, tb), ta),
];

const reading = (island: IslandRun): string => stableStringify({
  liveRows: liveRowIds(island).map((p) => `${p.peer}:${p.counter}`),
  liveCols: liveColIds(island).map((p) => `${p.peer}:${p.counter}`),
});

test("concurrent liveness register writes (remove/revive/add) converge identically across both delivery orders", () => {
  fc.assert(
    fc.property(arbLivenessPair, ([ta, tb]) => {
      const [left, right] = bothOrders(baseDoc, ta, tb);
      const L = reading(findTable(left));
      const R = reading(findTable(right));
      if (L !== R) {
        throw new Error(`liveness register diverged across delivery orders:\n L=${L}\n R=${R}`);
      }
    }),
    { numRuns: 2000 },
  );
});

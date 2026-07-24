// The Task 1 convergence gate for the axis/merge LWW liveness registers (ADR 016): concurrent
// register writes (remove/revive/add/merge) from >=2 agents must converge on an IDENTICAL
// liveRowIds/liveColIds/resolveMerges reading regardless of delivery order — including races
// where BOTH agents write the SAME row/col/merge id (one removes, the other revives), which is
// the shape the register (as opposed to the old monotonic tombstone list) exists to resolve.
// Harness style mirrors table-spans-differential.test.ts (same registerBuiltinIslandsForTest +
// bothOrders + fast-check property shape); this gate is deliberately SEPARATE from that file
// because it targets the register's LWW race specifically, not merge-resolution degeneracies.
import { test, vi } from "vitest";
import fc from "fast-check";

vi.setConfig({ testTimeout: 30_000 });

import { apply, rebase, pid, doc, tx, type Doc, type IslandRun, type PositionId, type Transaction } from "@zettel/model";
import {
  registerBuiltinIslandsForTest, tableIsland, mergeCells,
  addRow, addColumn, removeRow, reviveRow, removeColumn, reviveColumn, unmergeCells, reviveMerge,
  liveRowIds, liveColIds, resolveMerges, type TableProps,
} from "@zettel/test-islands";
import { stableStringify } from "./properties.js";

registerBuiltinIslandsForTest();

const ISLAND: PositionId = pid("base", 1);
const ROWS = [pid("row", 0), pid("row", 1), pid("row", 2)] as const;
const COLS = [pid("col", 0), pid("col", 1), pid("col", 2)] as const;
const SEED_MERGE: PositionId = pid("seed", 1);

// A 3x3 table with one seeded 2x1 merge (rows 0-1 x col 0), via a REAL mergeCells transaction
// (so the base goes through the same apply() path the concurrent ops below do).
const baseDoc: Doc = apply(
  doc(tableIsland(ISLAND, [...ROWS], [...COLS])),
  tx({ origin: "seed", agent: "seed" }, mergeCells(ISLAND, SEED_MERGE, ROWS[0], COLS[0], [ROWS[0], ROWS[1]], [COLS[0]])),
);

const findTable = (d: Doc): IslandRun => {
  const isl = [...d.store.runs()].find((r): r is IslandRun => r.kind === "island" && r.islandType === "table");
  if (!isl) throw new Error("no table island found in doc");
  return isl;
};

// One agent's liveness-touching op. Row/col remove-vs-revive both draw from the SAME small id
// set (weighted up relative to add/merge) so two agents concurrently racing on the SAME id is
// reliably reached across the corpus, not left to luck; unmerge/revive always target the ONE
// seeded merge id for the same reason.
const arbLivenessOp = (agent: string, counterBase: number): fc.Arbitrary<Transaction> => {
  const lid = (n: number): PositionId => pid(agent, counterBase + n);
  return fc.oneof(
    { weight: 3, arbitrary: fc.constantFrom(...ROWS).map((id) => tx({ origin: agent, agent }, removeRow(ISLAND, id, lid(0)))) },
    { weight: 3, arbitrary: fc.constantFrom(...ROWS).map((id) => tx({ origin: agent, agent }, reviveRow(ISLAND, id, lid(1)))) },
    { weight: 2, arbitrary: fc.constantFrom(...COLS).map((id) => tx({ origin: agent, agent }, removeColumn(ISLAND, id, lid(2)))) },
    { weight: 2, arbitrary: fc.constantFrom(...COLS).map((id) => tx({ origin: agent, agent }, reviveColumn(ISLAND, id, lid(3)))) },
    { weight: 2, arbitrary: fc.constant(tx({ origin: agent, agent }, unmergeCells(ISLAND, SEED_MERGE, lid(4)))) },
    { weight: 2, arbitrary: fc.constant(tx({ origin: agent, agent }, reviveMerge(ISLAND, SEED_MERGE, lid(5)))) },
    { weight: 1, arbitrary: fc.constant(tx({ origin: agent, agent }, addRow(ISLAND, pid(`${agent}z`, 0), ROWS[1]))) },
    { weight: 1, arbitrary: fc.constant(tx({ origin: agent, agent }, addColumn(ISLAND, pid(`${agent}z`, 1), COLS[1]))) },
  );
};

const arbLivenessPair: fc.Arbitrary<[Transaction, Transaction]> =
  fc.tuple(arbLivenessOp("a", 100), arbLivenessOp("b", 200));

const bothOrders = (base: Doc, ta: Transaction, tb: Transaction): [Doc, Doc] => [
  apply(apply(base, ta), rebase(tb, ta)),
  apply(apply(base, tb), rebase(ta, tb)),
];

const reading = (island: IslandRun): string => {
  const props = island.props as unknown as TableProps;
  const { merges, covered, notes } = resolveMerges(props);
  return stableStringify({
    liveRows: liveRowIds(island).map((p) => `${p.agent}:${p.counter}`),
    liveCols: liveColIds(island).map((p) => `${p.agent}:${p.counter}`),
    merges,
    covered: [...covered].sort(),
    notes,
  });
};

test("concurrent liveness register writes (remove/revive/add/merge) converge identically across both delivery orders", () => {
  fc.assert(
    fc.property(arbLivenessPair, ([ta, tb]) => {
      const [left, right] = bothOrders(baseDoc, ta, tb);
      const L = reading(findTable(left));
      const R = reading(findTable(right));
      if (L !== R) {
        throw new Error(`liveness register diverged across rebase orders:\n L=${L}\n R=${R}`);
      }
    }),
    { numRuns: 2000 },
  );
});

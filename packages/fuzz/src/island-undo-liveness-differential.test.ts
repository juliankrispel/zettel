// The KILLER REGRESSION (ADR 016 pin 1) for the island-op undo-barrier lift: the axis-level
// port of the atom layer's `delete -> undo -> delete` counterexample (see
// packages/fuzz/src/splice-liveness-idclock.test.ts and
// packages/fuzz/src/delivery-order.test.ts's dup-regression, which this file mirrors at the
// row-liveness-register level). `removeRow -> undo -> removeRow` must converge on DEAD —
// every replica, every delivery order — because island ops carry NO structural dependency
// beyond their own island existing (ops.ts's `applyOp`/rebase.ts's "island ops rebase
// trivially"), so a remote replica can legitimately receive the three real engine-produced
// transactions in ANY interleaving, not just the order the local user produced them in.
// Without a required, freshly-allocated, dominating `livenessId` on every write (the register
// model ADR 016 decided on), the undo's revive and the second remove would have no way to be
// ordered, and replicas would diverge depending on delivery order — the exact failure this
// gate exists to close off, mirroring the run slice's own history.
import { test, expect } from "vitest";
import fc from "fast-check";
import {
  doc, pid, tx, apply, emptyHistory, commit, undo, createAllocator,
  type Doc, type Transaction, type IslandRun, type PositionId,
} from "@zettel/model";
import { registerBuiltinIslandsForTest, tableIsland, removeRow, isRowDead } from "@zettel/test-islands";

registerBuiltinIslandsForTest();

const findTable = (d: Doc): IslandRun => {
  const isl = [...d.store.runs()].find((r): r is IslandRun => r.kind === "island" && r.islandType === "table");
  if (!isl) throw new Error("no table island found in doc");
  return isl;
};

// Every ordering of 3 items — small enough (6) to enumerate exhaustively rather than sample,
// so "every delivery order" is a literal, not a probabilistic, claim for the 3-transaction case.
const permutations3 = <T,>([a, b, c]: readonly [T, T, T]): T[][] => [
  [a, b, c], [a, c, b], [b, a, c], [b, c, a], [c, a, b], [c, b, a],
];

test("killer regression: removeRow -> undo -> removeRow converges DEAD on every replica, every delivery order", () => {
  const ISLAND: PositionId = pid("t", 0);
  const ROW: PositionId = pid("row", 0);
  const base: Doc = doc(tableIsland(ISLAND, [ROW], []));

  let d = base;
  let h = emptyHistory("a");
  const alloc = createAllocator("a", 1_000_000); // History's unified id clock — seeded past any app-level id

  // Local sequence, via the REAL engine (commit + undo), exactly mirroring how a user's
  // remove -> ctrl-z -> remove would actually be produced.
  const b1 = d;
  const t1 = tx({ origin: "a", agent: "a" }, removeRow(ISLAND, ROW, alloc.alloc(1)[0]!));
  d = apply(d, t1); h = commit(h, t1, b1);
  expect(isRowDead(findTable(d), ROW)).toBe(true);

  ({ doc: d, history: h } = undo(h, d, alloc, 0)); // revive, via table's registered invertChange facet
  const t2: Transaction = h.log[h.log.length - 1]!.tx; // the real undo tx (a setRowLiveness revive, fresh id)
  expect(isRowDead(findTable(d), ROW)).toBe(false);

  const b3 = d;
  const t3 = tx({ origin: "a", agent: "a" }, removeRow(ISLAND, ROW, alloc.alloc(1)[0]!));
  d = apply(d, t3); h = commit(h, t3, b3);
  expect(isRowDead(findTable(d), ROW), "the local sequential replay must end DEAD").toBe(true);

  // The delivery-order half: a FRESH replica (starting from `base`, never having seen any of
  // this locally) receiving [t1, t2, t3] must land on the SAME (dead) reading regardless of
  // which of the 6 orderings it happens to receive them in. Island ops have no positional
  // dependency beyond their island existing (already true of `base`), so every ordering here
  // is a legitimate delivery — no buffering/rebase needed, `apply` alone suffices.
  for (const order of permutations3([t1, t2, t3] as const)) {
    const replica = order.reduce((acc, t) => apply(acc, t), base);
    expect(
      isRowDead(findTable(replica), ROW),
      `delivery order [${order.map((t) => t.meta.origin).join(",")}] must converge to DEAD`,
    ).toBe(true);
  }
});

// Property-based widening: the same shape (removeRow -> undo -> removeRow, real engine), but
// across many random row ids and both agents that could plausibly race the second remove
// against the undo (the local user's own agent, continuing their edit; or a different agent,
// unaware the row was just revived) — every delivery order must still converge to DEAD.
test("killer regression (property): removeRow -> undo -> removeRow converges DEAD across random rows/agents and every delivery order", () => {
  fc.assert(
    fc.property(
      fc.integer({ min: 0, max: 999 }), // row id counter (a fresh row each draw)
      fc.constantFrom("a", "b"), // the agent performing the SECOND removeRow
      (rowCounter, secondAgent) => {
        const ISLAND: PositionId = pid("t", 0);
        const ROW: PositionId = pid("row", rowCounter);
        const base: Doc = doc(tableIsland(ISLAND, [ROW], []));

        let d = base;
        let h = emptyHistory("a");
        const alloc = createAllocator("a", 1_000_000);

        const b1 = d;
        const t1 = tx({ origin: "a", agent: "a" }, removeRow(ISLAND, ROW, alloc.alloc(1)[0]!));
        d = apply(d, t1); h = commit(h, t1, b1);

        ({ doc: d, history: h } = undo(h, d, alloc, 0));
        const t2: Transaction = h.log[h.log.length - 1]!.tx;

        // The second remove: same alloc if the SAME agent continues locally (dominance via the
        // counter tie-break); agent "b" (which pidCompare's agent-first comparator ALWAYS ranks
        // above "a", any counter) if a different agent races it concurrently. Both are
        // guaranteed-dominance regimes by construction — this gate is about the register
        // correctly propagating a dominating write, NOT about the separate, already-documented
        // ADR-012 cross-agent agent-sort asymmetry (a causally-later write whose agent sorts
        // BELOW the incumbent's can lose) — that asymmetry lives in
        // model/src/liveness-register.test.ts and fuzz/src/delivery-order.test.ts and is
        // deliberately out of scope here.
        const secondAlloc = secondAgent === "a" ? alloc : createAllocator(secondAgent, 2_000_000);
        const t3 = tx({ origin: secondAgent, agent: secondAgent }, removeRow(ISLAND, ROW, secondAlloc.alloc(1)[0]!));

        for (const order of permutations3([t1, t2, t3] as const)) {
          const replica = order.reduce((acc, t) => apply(acc, t), base);
          if (!isRowDead(findTable(replica), ROW)) {
            throw new Error(
              `row ${rowCounter} (2nd remove by ${secondAgent}): delivery order [${order.map((t) => t.meta.origin).join(",")}] did not converge to DEAD`,
            );
          }
        }
      },
    ),
    { numRuns: 300 },
  );
});

// Task 4 (island-op-undo-barrier), pin 10: rebase / delivery-order for register writes,
// specifically threading UNDO-PRODUCED register writes through the delivery-order differential.
//
// `table-liveness-convergence.test.ts` (Task 1) already proves concurrent register writes
// converge under both rebase-delivery orders when EVERY write is directly authored (raw
// removeRow/reviveRow/addRow ops built straight from an arbitrary). What that file does NOT
// exercise: a write minted by the REAL undo engine (History's `undo`, via
// `getIslandModel("table").invertChange` — a FRESH, allocator-sourced livenessId, not a
// hand-authored one) racing a concurrent remote write on the SAME row. This file closes that
// gap, reusing the two-agent both-orders harness from `delivery-order.ts` (its
// `deliveryOrderFree`, which checks raw delivery agreement across EVERY causal order AND
// agreement with sequential rebase-delivery) — the exact harness style
// `delivery-order.test.ts`'s `arbUndoTriple`/`arbSameAgentDeleteReviveDelete`/
// `arbCrossAgentReviveThenDelete` already use for the atom-level analogue of this same gate.
//
// This is a CHARACTERIZATION gate on already-built machinery (Task 1's LWW liveness register +
// Task 2's general invertChange dispatch): `writeLiveness` (island-table/src/index.ts) folds
// concurrent writes to the SAME id via a pure per-id "keep the pidCompare-max" rule, which is
// order-independent by construction regardless of WHICH writer produced a given write (a
// hand-authored op or `invertChange`'s fresh-id correction) — so this is expected to be GREEN.
// A failure here would mean undo-produced register writes are somehow special-cased or
// mis-ordered relative to directly-authored ones — a real bug, not a test-authoring slip.
import { test, vi } from "vitest";
import fc from "fast-check";

vi.setConfig({ testTimeout: 30_000 });

import {
  doc, pid, tx, apply, emptyHistory, commit, undo, createAllocator,
  type Doc, type PositionId, type Transaction,
} from "@zettel/model";
import { registerBuiltinIslandsForTest, tableIsland, addRow, removeRow, reviveRow } from "@zettel/test-islands";
import { deliveryOrderFree } from "./delivery-order.js";

registerBuiltinIslandsForTest();

const ISLAND: PositionId = pid("t", 0);
const ROWS = [pid("row", 0), pid("row", 1), pid("row", 2)] as const;

const baseDoc: Doc = doc(tableIsland(ISLAND, [...ROWS], []));

// ── (a) Control: same-agent removeRow -> undo(revive, REAL engine) -> removeRow ────────────
// Mirrors delivery-order.test.ts's arbSameAgentDeleteReviveDelete at the axis-liveness-register
// level: one agent's own (agent, counter) ids are monotonically increasing, so pidCompare
// resolves the chain exactly regardless of delivery order — the control case, no cross-agent
// asymmetry possible. Also the exact killer-regression shape of
// island-undo-liveness-differential.test.ts, but run through deliveryOrderFree's fuller harness
// (every causal ORDER of raw delivery, AND agreement with rebase-delivery — not just the 6
// apply-only permutations that file checks by hand).
test("pin 10 (control): same-agent removeRow -> undo(revive) -> removeRow converges order-free — every causal delivery order, raw AND rebase agree", () => {
  fc.assert(
    fc.property(fc.constantFrom(...ROWS), (row) => {
      const t1 = tx({ origin: "a", agent: "a" }, removeRow(ISLAND, row, pid("a", 1)));
      const afterT1 = apply(baseDoc, t1);
      const h = commit(emptyHistory("a"), t1, baseDoc);
      const alloc = createAllocator("a", 1_000_000);
      const { history: h2 } = undo(h, afterT1, alloc);
      const t2: Transaction = h2.log[h2.log.length - 1]!.tx; // the REAL revive tx (fresh id from alloc)
      const t3 = tx({ origin: "a", agent: "a" }, removeRow(ISLAND, row, alloc.alloc(1)[0]!));

      const divergence = deliveryOrderFree(baseDoc, [t1, t2, t3]);
      if (divergence) {
        throw new Error(`row ${row.agent}:${row.counter}: delivery-order divergence ${JSON.stringify(divergence)}`);
      }
    }),
    { numRuns: 300 },
  );
});

// ── (b) Cross-agent race: agent A's undo-produced revive vs agent B's CONCURRENT write ─────
// Agent A locally removes then undoes (revives, real engine) a row. Concurrently — never
// having seen A's revive — agent B either removes or revives the SAME row. `agentB` spans both
// sides of "a" in pidCompare's agent-sort order ("0" < "a" < "b"/"z"), so this sweeps both
// directions of the ADR-012 cross-agent asymmetry the register inherits from the atom model.
// Unlike the atom-level anchor-resolution races (which CAN be order-dependent at raw,
// unrebased delivery — see delivery-order.test.ts's coincident-insert regression), a register
// write has no positional dependency: `writeLiveness` is a pure per-id max-fold over whichever
// writes land, independent of arrival order — so this is expected to be order-free
// unconditionally, not just under rebase.
test("pin 10 (cross-agent race): agent A's undo-produced revive vs agent B's concurrent removeRow/reviveRow on the SAME row converges order-free", () => {
  fc.assert(
    fc.property(
      fc.constantFrom(...ROWS),
      fc.constantFrom("0", "b", "z"), // spans both sides of "a" in agent-sort order
      fc.boolean(), // agent B removes (true) or revives (false)
      (row, agentB, bRemoves) => {
        const t1 = tx({ origin: "a", agent: "a" }, removeRow(ISLAND, row, pid("a", 1)));
        const afterT1 = apply(baseDoc, t1);
        const h = commit(emptyHistory("a"), t1, baseDoc);
        const alloc = createAllocator("a", 1_000_000);
        const { history: h2 } = undo(h, afterT1, alloc);
        const t2: Transaction = h2.log[h2.log.length - 1]!.tx; // agent A's real revive tx

        const bAlloc = createAllocator(agentB, 2_000_000);
        const t3 = tx(
          { origin: agentB, agent: agentB },
          bRemoves ? removeRow(ISLAND, row, bAlloc.alloc(1)[0]!) : reviveRow(ISLAND, row, bAlloc.alloc(1)[0]!),
        );

        const divergence = deliveryOrderFree(baseDoc, [t1, t2, t3]);
        if (divergence) {
          throw new Error(
            `row ${row.agent}:${row.counter} agentB=${agentB} bRemoves=${bRemoves}: delivery-order divergence ${JSON.stringify(divergence)}`,
          );
        }
      },
    ),
    { numRuns: 500 },
  );
});

// ── (c) General: a real local undo-walk (agent A, 2 committed units, the 2nd SOMETIMES an
// undo of the 1st) racing an independent concurrent stream (agent B, remove/revive/add) on
// OVERLAPPING rows — the general "remove/revive/add across agents" shape pin 10 names,
// with genuine undo-produced writes mixed into agent A's stream (not just the isolated
// remove->undo->remove control above).
interface PlanA { readonly row1: PositionId; readonly secondKind: "undo" | "remove" | "revive"; readonly row2: PositionId }
const arbPlanA: fc.Arbitrary<PlanA> = fc.record({
  row1: fc.constantFrom(...ROWS),
  secondKind: fc.constantFrom("undo", "remove", "revive"),
  row2: fc.constantFrom(...ROWS),
});

const buildAgentATxns = (plan: PlanA): Transaction[] => {
  const t1 = tx({ origin: "a", agent: "a" }, removeRow(ISLAND, plan.row1, pid("a", 1)));
  const afterT1 = apply(baseDoc, t1);
  const h = commit(emptyHistory("a"), t1, baseDoc);
  const alloc = createAllocator("a", 1_000_000);
  if (plan.secondKind === "undo") {
    const { history: h2 } = undo(h, afterT1, alloc);
    const t2: Transaction = h2.log[h2.log.length - 1]!.tx; // real undo-produced revive
    return [t1, t2];
  }
  const t2 = tx(
    { origin: "a", agent: "a" },
    plan.secondKind === "remove" ? removeRow(ISLAND, plan.row2, alloc.alloc(1)[0]!) : reviveRow(ISLAND, plan.row2, alloc.alloc(1)[0]!),
  );
  return [t1, t2];
};

interface PlanB { readonly agent: string; readonly row: PositionId; readonly kind: "remove" | "revive" | "add" }
const arbPlanB: fc.Arbitrary<PlanB> = fc.record({
  agent: fc.constantFrom("0", "b", "z"),
  row: fc.constantFrom(...ROWS),
  kind: fc.constantFrom("remove", "revive", "add"),
});

const buildAgentBTxns = (plan: PlanB): Transaction[] => {
  const alloc = createAllocator(plan.agent, 2_000_000);
  if (plan.kind === "add") {
    return [tx({ origin: plan.agent, agent: plan.agent }, addRow(ISLAND, pid(`${plan.agent}z`, 0), "start"))];
  }
  const change = plan.kind === "remove" ? removeRow(ISLAND, plan.row, alloc.alloc(1)[0]!) : reviveRow(ISLAND, plan.row, alloc.alloc(1)[0]!);
  return [tx({ origin: plan.agent, agent: plan.agent }, change)];
};

test("pin 10 (general): a real local undo-walk stream (agent A) racing a concurrent register-writing stream (agent B) on overlapping rows converges order-free — raw AND rebase agree", () => {
  fc.assert(
    fc.property(arbPlanA, arbPlanB, (planA, planB) => {
      const aTxns = buildAgentATxns(planA);
      const bTxns = buildAgentBTxns(planB);

      const divergence = deliveryOrderFree(baseDoc, [...aTxns, ...bTxns]);
      if (divergence) {
        throw new Error(
          `planA=${JSON.stringify(planA)} planB=${JSON.stringify(planB)}: delivery-order divergence ${JSON.stringify(divergence)}`,
        );
      }
    }),
    { numRuns: 500 },
  );
});

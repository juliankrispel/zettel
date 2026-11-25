import { pidCompare, pidEquals, type PositionId } from "./ids.js";
import { type Run } from "./runs.js";
import type { AnchorRef } from "./anchor.js";
import type { Op, Splice } from "./ops.js";
import type { Transaction } from "./transaction.js";
import type { Path } from "./islands.js";

const key = (p: PositionId) => `${p.agent}:${p.counter}`;

const samePath = (a?: Path, b?: Path): boolean => {
  const x = a ?? [];
  const y = b ?? [];
  return x.length === y.length && x.every((s, i) => pidEquals(s.islandId, y[i]!.islandId) && s.slotId === y[i]!.slotId);
};

const firstId = (content: readonly Run[]): PositionId => {
  const r = content[0]!;
  return r.kind === "text" ? r.startId : r.id;
};
const lastId = (content: readonly Run[]): PositionId => {
  const r = content[content.length - 1]!;
  return r.kind === "text" ? { agent: r.startId.agent, counter: r.startId.counter + r.text.length - 1 } : r.id;
};

const anchorEq = (a: AnchorRef, b: AnchorRef): boolean =>
  typeof a === "string" || typeof b === "string" ? a === b : pidEquals(a, b);

const rebaseSplice = (s: Splice, over: Splice): Splice => {
  // 1. Deletes are identity-based and idempotent, so historically we dropped any id
  //    `over` had already removed. That is WRONG now that liveness is a convergent LWW
  //    register (Task 6): filtering the deleteId here drops the op's `livenessId`
  //    register-write before applySplice ever sees it, so the surviving register value
  //    becomes the FIRST-applied delete's stamp rather than the stampCompare-MAX — which
  //    diverges once a later revive with an intermediate stamp competes. Re-deleting an
  //    already-tombstoned position is a no-op for `materialize` (dead stays dead
  //    either way) but MUST still reach applySplice so its livenessId re-competes for
  //    the register. So keep every deleteId; applySplice's LWW idempotency is the sole
  //    arbiter (a higher stamp — clock first, then name — updates the register, a lower
  //    one is a no-op). (The insert tiebreak below is a pure sort and stays `pidCompare`.)
  const deleteIds = s.deleteIds;

  // 2. Insert anchor: if `over` also inserted at the same anchor, tiebreak.
  let insert = s.insert;
  if (insert && over.insert && anchorEq(insert.after, over.insert.after)) {
    const mine = firstId(insert.content);
    const theirs = firstId(over.insert.content);
    if (pidCompare(mine, theirs) > 0) {
      // I lose the tiebreak: re-anchor after `over`'s inserted block.
      insert = { ...insert, after: lastId(over.insert.content) };
    }
  }
  // 3. If my anchor position was deleted by `over`, the apply's re-anchoring
  //    (via the collapse-point rule in applyOp) handles placement; the anchor id
  //    stays stable, so no rewrite is needed here.
  // Carry the LWW liveness fields (Task 6) through unchanged: a rebased delete/revive
  // keeps its op identity (`livenessId`) and any `reviveIds`, or it would lose its
  // register write / throw the required-livenessId contract on apply.
  const liveness = {
    ...(s.reviveIds && s.reviveIds.length ? { reviveIds: s.reviveIds } : {}),
    ...(s.livenessId ? { livenessId: s.livenessId } : {}),
  };
  const base = insert
    ? { op: "splice" as const, deleteIds, ...liveness, insert }
    : { op: "splice" as const, deleteIds, ...liveness };
  return s.path ? { ...base, path: s.path } : base;
};

// `rebase` IS a sibling-order rule -- two agents inserting at the same anchor converge
// order-independently under it, pinned by
// `packages/fuzz/src/regressions/001-coincident-insert-tiebreak.test.ts`.
//
// But its only production caller is `reconcileOverLive` in `packages/model/src/history.ts`,
// and that function's own comment records that the branch never fires today: for sequential
// undo/redo `afterLive` is provably always empty, so `rebase` sits dormant, pre-built for the
// deferred *selective* (non-contiguous) undo case. So this is the selective-undo reconciler's
// mechanism, not the live editing path's ordering rule -- nothing on the live path calls it.
export const rebase = (t: Transaction, over: Transaction): Transaction => {
  let ops: Op[] = [...t.ops];
  for (const o of over.ops) {
    ops = ops.map((op) => {
      if (op.op === "mark" || op.op === "island" || op.op === "island-file") return op; // mark/island/island-file ops rebase trivially
      if (o.op === "mark" || o.op === "island" || o.op === "island-file" || !samePath(op.path, o.path)) return op; // different sequence -> independent
      return rebaseSplice(op, o);
    });
  }
  return { ops, meta: { ...t.meta, origin: `rebase(${t.meta.origin})` } };
};

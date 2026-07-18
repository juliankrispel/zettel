import { pidCompare, pidEquals, type PositionId } from "./ids.js";
import { type Run } from "./runs.js";
import type { AnchorRef } from "./anchor.js";
import type { Op, Splice } from "./ops.js";
import type { Transaction } from "./transaction.js";

const key = (p: PositionId) => `${p.agent}:${p.counter}`;
const firstId = (content: readonly Run[]): PositionId => {
  const r = content[0]!;
  return r.kind === "marker" ? r.id : r.startId;
};
const lastId = (content: readonly Run[]): PositionId => {
  const r = content[content.length - 1]!;
  return r.kind === "marker" ? r.id : { agent: r.startId.agent, counter: r.startId.counter + r.text.length - 1 };
};

const anchorEq = (a: AnchorRef, b: AnchorRef): boolean =>
  typeof a === "string" || typeof b === "string" ? a === b : pidEquals(a, b);

const rebaseSplice = (s: Splice, over: Splice): Splice => {
  const removedByOver = new Set(over.deleteIds.map(key));

  // 1. Deletes are identity-based and idempotent: drop ids `over` already removed.
  const deleteIds = s.deleteIds.filter((p) => !removedByOver.has(key(p)));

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
  return insert ? { op: "splice", deleteIds, insert } : { op: "splice", deleteIds };
};

export const rebase = (t: Transaction, over: Transaction): Transaction => {
  let ops: Op[] = [...t.ops];
  for (const o of over.ops) {
    if (o.op === "mark") continue; // a concurrent mark op does not shift positions
    ops = ops.map((op) => (op.op === "mark" ? op : rebaseSplice(op, o as Splice)));
  }
  return { ops, meta: { ...t.meta, origin: `rebase(${t.meta.origin})` } };
};

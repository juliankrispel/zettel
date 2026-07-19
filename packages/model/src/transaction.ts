import type { AgentId, PositionId } from "./ids.js";
import { offsetOf, positionIdAt, type Doc } from "./doc.js";
import { runLength, type Run } from "./runs.js";
import { applyOp, type Op, type Splice } from "./ops.js";
import type { AnchorRef } from "./anchor.js";

export interface TxMeta { readonly origin: string; readonly agent: AgentId; readonly undoGroup?: string }
export interface Transaction { readonly ops: readonly Op[]; readonly meta: TxMeta }

export const tx = (meta: TxMeta, ...ops: Op[]): Transaction => ({ ops, meta });

export const apply = (doc: Doc, t: Transaction): Doc => t.ops.reduce(applyOp, doc);

// Invert a single splice against the doc state it was applied to.
const invertSplice = (s: Splice, before: Doc): Splice => {
  // Re-insert whatever was deleted, after the surviving left neighbour of the deleted range.
  const deleted: Run[] = [];
  let after: AnchorRef = "doc-start";
  if (s.deleteIds.length > 0) {
    const firstOff = offsetOf(before, s.deleteIds[0]!);
    after = firstOff && firstOff > 0 ? positionIdAt(before, firstOff - 1) : "doc-start";
    // gather deleted content as single-position runs (recompressed on apply)
    for (const id of s.deleteIds) {
      const off = offsetOf(before, id);
      if (off === null) continue;
      deleted.push(sliceOnePosition(before, off));
    }
  }
  // The inverse: delete the ids we inserted, and re-insert the ids we deleted.
  const insertedIds = s.insert ? idsOf(s.insert.content) : [];
  return {
    op: "splice",
    deleteIds: insertedIds,
    ...(deleted.length ? { insert: { after, content: deleted } } : {}),
  };
};

export const invert = (t: Transaction, before: Doc): Transaction => {
  // Walk forward capturing intermediate states, then invert each op in reverse.
  const states: Doc[] = [before];
  for (const op of t.ops) states.push(applyOp(states[states.length - 1]!, op));
  const inv: Op[] = [];
  for (let i = t.ops.length - 1; i >= 0; i--) {
    const op = t.ops[i]!;
    if (op.op === "mark") throw new Error("invert: mark ops are not invertible yet (Slice 2.5 / undo)");
    if (op.op === "island") throw new Error("invert: island ops are not invertible yet (Slice 3 / undo)");
    if (op.path?.length) throw new Error("invert: path-scoped ops are not invertible yet (Slice 3 / undo)");
    inv.push(invertSplice(op, states[i]!));
  }
  return { ops: inv, meta: { ...t.meta, origin: `invert(${t.meta.origin})` } };
};

export const compose = (a: Transaction, b: Transaction): Transaction => ({
  ops: [...a.ops, ...b.ops],
  meta: { ...a.meta, origin: `compose(${a.meta.origin},${b.meta.origin})` },
});

const idsOf = (runs: readonly Run[]): PositionId[] => {
  const out: PositionId[] = [];
  for (const r of runs)
    if (r.kind === "text")
      for (let i = 0; i < r.text.length; i++)
        out.push({ agent: r.startId.agent, counter: r.startId.counter + i });
    else
      out.push(r.id);
  return out;
};

const sliceOnePosition = (doc: Doc, offset: number): Run => {
  let acc = 0;
  for (const r of doc.store.runs()) {
    const len = runLength(r);
    if (offset < acc + len) {
      if (r.kind !== "text") return r;
      const i = offset - acc;
      return { kind: "text", startId: { agent: r.startId.agent, counter: r.startId.counter + i }, text: r.text[i]!, attrs: r.attrs };
    }
    acc += len;
  }
  throw new RangeError("offset out of range");
};

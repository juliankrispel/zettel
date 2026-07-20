import type { AgentId, PositionId, Allocator } from "./ids.js";
import { createAllocator } from "./ids.js";
import { offsetOf, positionIdAt, type Doc } from "./doc.js";
import { runLength, type Run } from "./runs.js";
import { applyOp, type Op, type Splice, type MarkChange } from "./ops.js";
import type { AnchorRef } from "./anchor.js";
import { invertMarkOp } from "./mark-invert.js";

export interface TxMeta { readonly origin: string; readonly agent: AgentId; readonly undoGroup?: string }
export interface Transaction { readonly ops: readonly Op[]; readonly meta: TxMeta }

export type Inverted =
  | { readonly barrier: false; readonly tx: Transaction }
  | { readonly barrier: true };

export const tx = (meta: TxMeta, ...ops: Op[]): Transaction => ({ ops, meta });

export const apply = (doc: Doc, t: Transaction): Doc => t.ops.reduce(applyOp, doc);

// Splice and mark ops (no path) are invertible; island and any path-scoped op are not.
export const opInvertible = (op: Op): boolean =>
  !(op.path && op.path.length) && (op.op === "splice" || op.op === "mark");

// Invert a single splice against the doc state it was applied to. When the original
// inserted content, its inverse DELETES those inserted ids — a delete now REQUIRES an
// LWW `livenessId`, so we allocate one from the acting agent's allocator (`alloc`).
const invertSplice = (s: Splice, before: Doc, alloc: Allocator): Splice => {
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
  const liveness = insertedIds.length > 0 ? { livenessId: alloc.alloc(1)[0]! } : {};
  return {
    op: "splice",
    deleteIds: insertedIds,
    ...liveness,
    ...(deleted.length ? { insert: { after, content: deleted } } : {}),
  };
};

export const invert = (t: Transaction, before: Doc, alloc?: Allocator): Inverted => {
  if (!t.ops.every(opInvertible)) return { barrier: true };
  // The inverse of an insert is a delete, which needs a fresh LWW livenessId — so a
  // splice inversion consumes allocator ids too (not only mark inversion). Mark
  // inversion keeps its own precisely-seeded per-op default when `alloc` is absent
  // (undoAllocator, for same-agent LWW dominance); only the splice path needs a
  // guaranteed allocator, so lazily mint an agent-scoped default (seeded high to
  // avoid clashes) for the no-`alloc` callers (e.g. commit's barrier-only probe,
  // which never applies the result).
  let spliceAlloc = alloc;
  const spliceAllocFor = (): Allocator => (spliceAlloc ??= createAllocator(t.meta.agent, 2_000_000));
  // Walk forward capturing intermediate states, then invert each op in reverse.
  const states: Doc[] = [before];
  for (const op of t.ops) states.push(applyOp(states[states.length - 1]!, op));
  const inv: Op[] = [];
  for (let i = t.ops.length - 1; i >= 0; i--) {
    const op = t.ops[i]!;
    if (op.op === "mark") inv.push(...invertMarkOp((op as MarkChange).markOp, states[i]!, alloc));
    else inv.push(invertSplice(op as Splice, states[i]!, spliceAllocFor()));
  }
  return { barrier: false, tx: { ops: inv, meta: { ...t.meta, origin: `invert(${t.meta.origin})` } } };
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

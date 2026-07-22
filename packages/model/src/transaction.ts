import type { AgentId, PositionId, Allocator } from "./ids.js";
import { createAllocator } from "./ids.js";
import type { Doc } from "./doc.js";
import type { Run } from "./runs.js";
import { applyOp, type Op, type Splice, type MarkChange } from "./ops.js";
import { invertMarkOp } from "./mark-invert.js";
import { docAtPath } from "./islands.js";

export interface TxMeta { readonly origin: string; readonly agent: AgentId; readonly undoGroup?: string }
export interface Transaction { readonly ops: readonly Op[]; readonly meta: TxMeta }

export type Inverted =
  | { readonly barrier: false; readonly tx: Transaction }
  | { readonly barrier: true };

export const tx = (meta: TxMeta, ...ops: Op[]): Transaction => ({ ops, meta });

export const apply = (doc: Doc, t: Transaction): Doc => t.ops.reduce(applyOp, doc);

// Splice and mark ops are invertible — INCLUDING path-scoped ones (a cell edit),
// whose inverse carries the same path (see invert). `island` (structural) ops are
// still non-invertible (a barrier) — structural table undo is a separate slice.
export const opInvertible = (op: Op): boolean => op.op === "splice" || op.op === "mark";

// Invert a single splice. The inverse of an INSERT is a delete of the inserted ids;
// the inverse of a DELETE is a REVIVE of the deleted ids — NOT a re-insertion of
// reconstructed content. Re-inserting would mint a fresh copy of the deleted text
// under the OLD ids (via a content-preserving slice), producing two atoms sharing an
// id (a dead tombstone at the old slot, a live one at the resurrected slot) — the
// id-uniqueness bug this revive-based inverse fixes. Reviving instead flips the
// existing tombstones back to live in place: same ids, same mark anchors, no
// duplication. Both the delete-of-inserted and revive-of-deleted actions are one
// splice op sharing ONE `livenessId` (the type only carries one), which is fine — the
// liveness register is per-atom, so the same op identity stamping two disjoint atom
// groups (one deleted, one revived) is exactly what a single LWW-register write means.
// A delete or revive now REQUIRES that livenessId, allocated from the acting agent's
// allocator (`alloc`) — the SAME allocator instance threaded through by `invert`.
//
// Totality over the THREE splice shapes a `Splice` can carry (insert, deleteIds,
// reviveIds), each independently:
//   · insert    → inverse DELETEs the inserted ids.
//   · reviveIds → inverse DELETEs those ids (a revive resurrected them; undoing it
//                 tombstones them again). Missing this made the inverse of a revive an
//                 empty splice, so REDO of an undone deletion (whose undo tx is a
//                 revive) was a silent no-op.
//   · deleteIds → inverse REVIVEs those ids.
// So the inverse deletes `insertedIds ∪ s.reviveIds` and revives `s.deleteIds`. The
// livenessId is drawn whenever the inverse writes the register — i.e. whenever EITHER
// its deleteIds or its reviveIds is non-empty.
const invertSplice = (s: Splice, alloc: Allocator): Splice => {
  const insertedIds = s.insert ? idsOf(s.insert.content) : [];
  const invDeleteIds = [...insertedIds, ...(s.reviveIds ?? [])];
  const writesRegister = invDeleteIds.length > 0 || s.deleteIds.length > 0;
  return {
    op: "splice",
    deleteIds: invDeleteIds,
    ...(s.deleteIds.length > 0 ? { reviveIds: s.deleteIds } : {}),
    ...(writesRegister ? { livenessId: alloc.alloc(1)[0]! } : {}),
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
    const path = op.path && op.path.length ? op.path : undefined;
    if (op.op === "mark") {
      // A path-scoped mark's anchors live in the SLOT doc's offset space, and
      // invertMarkOp reads prior mark state from `before` — so `before` must be
      // the slot doc reached by the path, not the outer doc. Resolve it, invert
      // there, then re-attach the path so each inverse op targets the same slot.
      const markBefore = path ? docAtPath(states[i]!, path) : states[i]!;
      const invs = invertMarkOp((op as MarkChange).markOp, markBefore, alloc);
      inv.push(...(path ? invs.map((m) => ({ ...m, path })) : invs));
    } else {
      const invS = invertSplice(op as Splice, spliceAllocFor());
      inv.push(path ? { ...invS, path } : invS);
    }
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

import type { AgentId, PositionId, Allocator } from "./ids.js";
import type { Doc } from "./doc.js";
import type { Run } from "./runs.js";
import { applyOp, type Op, type Splice } from "./ops.js";
import { diffMarks, fallbackAlloc } from "./mark-invert.js";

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

// Base-diff invert: rather than telescoping each op's inverse against its own per-op
// forward state (which can skip a forward-no-op mark that a later revive re-exposes —
// see invert-basediff.test.ts's regression), this walks the WHOLE transaction, computes
// `D` (the doc with only the splices undone, whose live-atom set equals `before`'s), and
// diffs `before` against `D` to emit dominating counter-ops per touched (path,type). That
// closes the multi-mark composition gap: every touched offset is compared directly
// against its `before` value, not against an intermediate forward state.
// `mode` threads through to `diffMarks`'s domain restriction: "full" walks the whole slot
// (the definition; also the equivalence oracle's reference implementation), "restricted"
// (what production `invert` uses) diffs only the union of this transaction's mark-op spans
// plus revived segments — see mark-invert.ts's diffDomainFor. Exposed as a seam so
// invert-domain-equivalence.test.ts can build both inverses from identical inputs.
export const invertWith = (t: Transaction, before: Doc, alloc: Allocator | undefined, mode: "full" | "restricted"): Inverted => {
  if (!t.ops.every(opInvertible)) return { barrier: true };
  const after = t.ops.reduce(applyOp, before);
  // One allocator for BOTH splice livenessIds and mark counter-op ids.
  // fallbackAlloc's dominance (2M seed) only holds if t's own mark-op ids share
  // t.meta.agent — true for local undo, but the real entry point (history.ts undo/redo)
  // threads a shared session allocator instead of hitting this fallback.
  const a = alloc ?? fallbackAlloc(t.meta.agent);

  // 1. Invert splices, reverse op order (marks contribute nothing here).
  const spliceInvs: Op[] = [];
  for (let i = t.ops.length - 1; i >= 0; i--) {
    const op = t.ops[i]!;
    if (op.op !== "splice") continue;
    const path = op.path && op.path.length ? op.path : undefined;
    const invS = invertSplice(op as Splice, a);
    spliceInvs.push(path ? { ...invS, path } : invS);
  }
  // 2. D = after with splice inverses applied → live-atom set equals `before`'s.
  const D = spliceInvs.reduce(applyOp, after);
  // 3. Base-diff marks (full-walk in Task 1; domain-restricted in Task 3).
  const markInvs = diffMarks(before, D, t.ops, a, mode);

  return { barrier: false, tx: { ops: [...spliceInvs, ...markInvs], meta: { ...t.meta, origin: `invert(${t.meta.origin})` } } };
};

export const invert = (t: Transaction, before: Doc, alloc?: Allocator): Inverted => invertWith(t, before, alloc, "restricted");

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

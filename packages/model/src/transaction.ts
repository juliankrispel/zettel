import type { PeerId, PositionId, Allocator } from "./ids.js";
import { validClock } from "./ids.js";
import type { Doc } from "./doc.js";
import { runLength, type Run } from "./runs.js";
import type { AnchorRef } from "./anchor.js";
import { carryHighClock } from "./high-clock.js";
import { applyOp, type MarkChange, type Op, type Splice } from "./ops.js";
import { txnStamp } from "./txn-stamp.js";
import { diffMarks, fallbackAlloc } from "./mark-invert.js";
import type { Schema } from "./schema.js";
import type { SkipSink } from "./skip.js";

// `clock` is the transaction's Lamport clock. It decides a last-writer-wins race before the
// writer's name does; absent reads as 0, so a clockless transaction behaves as it always has.
/** Who made a transaction, and how. */
export interface TxMeta {
  /** What made it, in a word (`"user"`, `"paste"`, a host's own). */
  readonly origin: string;
  /** The peer that made it. */
  readonly peer: PeerId;
  /** The undo step it belongs to: consecutive transactions of one group undo as one step. Absent,
   *  it is a step of its own. */
  readonly undoGroup?: string;
  /** Its Lamport clock; absent reads as 0. */
  readonly clock?: number;
}
/** One change an editor commits: its ops, applied together, and who made it. A host sends it to
 *  other editors (`encodeTransaction`), which apply it with `applyExternal`. */
export interface Transaction {
  /** The changes, in order. */
  readonly ops: readonly Op[];
  /** Who made it, and how. */
  readonly meta: TxMeta;
}

export const tx = (meta: TxMeta, ...ops: Op[]): Transaction => ({ ops, meta });

// The ops go through `applyAll`, never `t.ops.reduce(applyOp, doc)`: reduce calls its callback with
// (acc, value, index, array), so a bare `applyOp` would receive the op's INDEX as its `onSkip`
// (0 for the first op, so the sink silently vanishes; 1 for the second, which throws). Gated by
// ops.silence.test.ts's explicit-lambda test.
export const apply = (doc: Doc, t: Transaction, onSkip?: SkipSink): Doc => {
  // A clock that is not a non-negative safe integer reads as 0 (`validClock`): it is never stored
  // and never carried into the high-water mark.
  const clock = validClock(t.meta.clock);
  const out = applyAll(doc, t.ops, onSkip, clock);
  carryHighClock(doc, out, clock, t.ops);
  return out;
};

// `ops` applied in order, as `applyOp` applies each, except that a run of mark ops on the outer
// document copies its mark log once rather than once per op (a paste of k todos is k mark ops),
// refusing a repeated id as `applyOp` does. A mark op carries no reading index (index-carry.ts).
const applyAll = (doc: Doc, ops: readonly Op[], onSkip: SkipSink | undefined, clock: number): Doc => {
  const outer = (op: Op | undefined): op is MarkChange => op?.op === "mark" && !op.path?.length;
  let d = doc;
  for (let i = 0; i < ops.length;) {
    if (!outer(ops[i]) || !outer(ops[i + 1])) { d = applyOp(d, ops[i]!, onSkip, clock); i++; continue; }
    const markOps = d.markOps.slice();
    const held = new Set(markOps.map((m) => `${m.id.peer}@${m.id.counter}`));
    for (let op = ops[i]; outer(op); op = ops[++i]) {
      const key = `${op.markOp.id.peer}@${op.markOp.id.counter}`;
      if (held.has(key)) onSkip?.({ code: "already-applied", detail: `mark ${key} is in the doc's mark log` });
      else { held.add(key); markOps.push({ ...op.markOp, id: txnStamp(op.markOp.id, clock) }); }
    }
    if (markOps.length > d.markOps.length) d = { ...d, markOps };
  }
  return d;
};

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
// A delete or revive now REQUIRES that livenessId, allocated from the acting peer's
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
export const invertWith = (
  t: Transaction, before: Doc, alloc: Allocator | undefined, mode: "full" | "restricted",
  schema: Schema,
): Transaction => {
  // Every trial apply below runs at `t`'s OWN clock. The inverse is a diff of what `t` actually
  // won against `before`, and under clock-first last-writer-wins a trial at clock 0 would lose
  // races the real transaction won (a mark that beat a higher-named peer only by clock would
  // look like a no-op, and its undo would do nothing). The inverse's own splices (step 2) run at
  // the same clock, where the allocator's fresh counters settle the tie against `t`'s stamps;
  // undo/redo then restamp the inverse with a fresh clock before applying it.
  const clock = validClock(t.meta.clock);
  // One allocator for BOTH splice livenessIds and mark counter-op ids.
  // fallbackAlloc's dominance (2M seed) only holds if t's own mark-op ids share
  // t.meta.peer — true for local undo, but the real entry point (history.ts undo/redo)
  // threads a shared session allocator instead of hitting this fallback.
  const a = alloc ?? fallbackAlloc(t.meta.peer);

  // 1. Invert splices, reverse op order (marks contribute nothing here — they're base-diffed
  // against `before`/`D` in step 3 below; an op of an unknown kind is not a splice, so it has
  // nothing to invert).
  const spliceInvs: Op[] = [];
  for (let i = t.ops.length - 1; i >= 0; i--) {
    const op = t.ops[i]!;
    if (op.op !== "splice") continue;
    const path = op.path && op.path.length ? op.path : undefined;
    const invS = invertSplice(op, a);
    spliceInvs.push(path ? { ...invS, path } : invS);
  }
  const meta = { ...t.meta, origin: `invert(${t.meta.origin})` };
  // The trial applies below, two passes over the document, find nothing to diff when every mark
  // op lies inside what one of `t`'s own splices inserted (none at all, for a splice-only `t`).
  if (marksOnlyOwnInserts(t.ops)) return { ops: spliceInvs, meta };
  // `invert` computes a HYPOTHETICAL inverse; it does not apply to the document. A skip reported
  // from here would be a phantom event no user action caused, so no sink is threaded.
  const after = applyAll(before, t.ops, undefined, clock);
  // 2. D = after with splice inverses applied → live-atom set equals `before`'s. No sink, as for `after`.
  const D = applyAll(after, spliceInvs, undefined, clock);
  // 3. Base-diff marks (domain-restricted in production, full-walk as the oracle).
  const markInvs = diffMarks(before, D, t.ops, a, mode, schema);

  return { ops: [...spliceInvs, ...markInvs], meta };
};

export const invert = (t: Transaction, before: Doc, alloc: Allocator | undefined, schema: Schema): Transaction =>
  invertWith(t, before, alloc, "restricted", schema);

export const compose = (a: Transaction, b: Transaction): Transaction => ({
  ops: [...a.ops, ...b.ops],
  meta: { ...a.meta, origin: `compose(${a.meta.origin},${b.meta.origin})` },
});

// Whether every mark op of `ops` is on the top-level document, retires nothing by name, and has
// both anchors on ids ONE top-level splice of `ops` inserted. Its inverse deletes that content, so
// the mark then covers no live position, and every mark the document held before resolves as it
// did: there is no mark to restore (a pasted todo list's `checked` names each pasted marker).
// invert-own-marks.test.ts holds this to the trial-apply path it replaces.
const marksOnlyOwnInserts = (ops: readonly Op[]): boolean => {
  // Per peer, the counter ranges each top-level splice inserted, in order, found by binary search.
  const ranges = new Map<string, [lo: number, hi: number, splice: number][]>();
  ops.forEach((op, i) => {
    if (op.op !== "splice" || op.path?.length) return;
    for (const r of op.insert?.content ?? []) {
      const { peer, counter } = r.kind === "text" ? r.startId : r.id;
      const list = ranges.get(peer) ?? [];
      ranges.set(peer, list);
      list.push([counter, counter + runLength(r), i]);
    }
  });
  for (const list of ranges.values()) list.sort((a, b) => a[0] - b[0]);
  const splicedBy = (ref: AnchorRef): number | undefined => {
    if (typeof ref === "string") return undefined;
    const list = ranges.get(ref.peer) ?? [];
    let lo = 0;
    for (let hi = list.length; lo < hi;) {
      const mid = (lo + hi) >> 1;
      if (list[mid]![1] <= ref.counter) lo = mid + 1;
      else hi = mid;
    }
    const range = list[lo];
    return range !== undefined && range[0] <= ref.counter ? range[2] : undefined;
  };
  return ops.every((op) => {
    if (op.op !== "mark") return true;
    const { start, end, target } = op.markOp;
    const i = splicedBy(start.ref);
    return !op.path?.length && target === undefined && i !== undefined && splicedBy(end.ref) === i;
  });
};

const idsOf = (runs: readonly Run[]): PositionId[] => {
  const out: PositionId[] = [];
  for (const r of runs)
    if (r.kind === "text")
      for (let i = 0; i < r.text.length; i++)
        out.push({ peer: r.startId.peer, counter: r.startId.counter + i });
    else
      out.push(r.id);
  return out;
};

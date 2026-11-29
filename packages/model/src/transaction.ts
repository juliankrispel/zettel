import type { PeerId, PositionId, Allocator } from "./ids.js";
import { validClock } from "./ids.js";
import type { Doc } from "./doc.js";
import type { Run } from "./runs.js";
import { carryHighClock } from "./high-clock.js";
import { applyOp, type Op, type Splice } from "./ops.js";
import { diffMarks, fallbackAlloc } from "./mark-invert.js";
import type { Schema } from "./schema.js";
import { defaultSchema } from "./default-schema.js";
import type { Path } from "./islands.js";
import { getIslandModel } from "./island-registry.js";
import type { SkipSink } from "./skip.js";
import { findIslandAt } from "./resolve-island.js";

// `clock` is the transaction's Lamport clock. It decides a last-writer-wins race before the
// writer's name does; absent reads as 0, so a clockless transaction behaves as it always has.
export interface TxMeta { readonly origin: string; readonly peer: PeerId; readonly undoGroup?: string; readonly clock?: number }
export interface Transaction { readonly ops: readonly Op[]; readonly meta: TxMeta }

export type Inverted =
  | { readonly barrier: false; readonly tx: Transaction }
  | { readonly barrier: true };

export const tx = (meta: TxMeta, ...ops: Op[]): Transaction => ({ ops, meta });

// NOT `t.ops.reduce(applyOp, doc)`: reduce calls its callback with (acc, value, index, array), so
// a bare `applyOp` reference would receive the op's INDEX as its `onSkip` argument — 0 for the
// first op (falsy, so the sink silently vanishes) and 1 for the second (not callable, so it
// throws). An API whose misuse is indistinguishable from correct use is itself a member of the
// family this parameter exists to end. Gated by ops.silence.test.ts's explicit-lambda test.
export const apply = (doc: Doc, t: Transaction, onSkip?: SkipSink): Doc => {
  // A clock that is not a non-negative safe integer reads as 0 (`validClock`): it is never stored
  // and never carried into the high-water mark.
  const clock = validClock(t.meta.clock);
  const out = t.ops.reduce((d, op) => applyOp(d, op, onSkip, clock), doc);
  carryHighClock(doc, out, clock, t.ops);
  return out;
};

// Resolve the IslandRun `islandId` names, walking `path` first (mirrors how `applyOp`
// reaches a path-scoped island op in ops.ts) — read-only, used by `invert` to fetch the
// PRE-op island state each island op's inverse is computed against. Delegates to the
// resolution seam's non-throwing walk: `invert`'s named outcome for a vanished island
// (mid-flight delete, or a path step that no longer resolves) is the graceful barrier
// below, not a thrown IslandAbsentError — so this stays `findIslandAt(...)?.island`.
const findIslandRun = (doc: Doc, path: Path | undefined, islandId: PositionId) =>
  findIslandAt(doc, path, islandId)?.island;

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
  schema: Schema = defaultSchema,
): Inverted => {
  // `states[i]` = the doc immediately BEFORE `t.ops[i]` was applied (states[0] = before,
  // states[t.ops.length] = after) — the forward walk `applyOp` itself would have taken.
  // Needed (beyond just `after`) so each island op's inverse can be computed against its
  // OWN pre-op island state, mirroring how `applyOp` resolves it in ops.ts, rather than
  // against `before`'s or `after`'s (wrong for a transaction touching an island more than
  // once, or interleaving island ops with other kinds).
  //
  // Perf (M1): that per-op array is only READ for island ops (via `states[i]` below) —
  // pure splice/mark transactions (the common undo-of-typing path) only ever need `after`.
  // So build it lazily: skip materializing one `Doc` per op (each a forward `applyOp` clone)
  // when the transaction has no island op at all, and fold straight to `after` instead. The
  // splice/mark base-diff path below (`D`, `diffMarks`) is untouched either way — it only
  // ever consumed `after`, never `states`.
  //
  const needsStates = t.ops.some((op) => op.op === "island");
  // Every trial apply below runs at `t`'s OWN clock. The inverse is a diff of what `t` actually
  // won against `before`, and under clock-first last-writer-wins a trial at clock 0 would lose
  // races the real transaction won (a mark that beat a higher-named peer only by clock would
  // look like a no-op, and its undo would do nothing). The inverse's own splices and island
  // changes (step 2) run at the same clock, where the allocator's fresh counters settle the tie
  // against `t`'s stamps; undo/redo then restamp the inverse with a fresh clock before applying it.
  const clock = validClock(t.meta.clock);
  let after: Doc;
  let states: Doc[] | undefined;
  if (needsStates) {
    const s: Doc[] = [before];
    for (const op of t.ops) s.push(applyOp(s[s.length - 1]!, op, undefined, clock));
    states = s;
    after = s[s.length - 1]!;
  } else {
    // `invert` computes a HYPOTHETICAL inverse; it does not apply to the record. A skip reported
    // from here would be a phantom event no user action caused, so no sink is threaded. The
    // lambda is still required: see the reduce note on `apply` above.
    after = t.ops.reduce((d, op) => applyOp(d, op, undefined, clock), before);
  }
  // One allocator for BOTH splice livenessIds and mark counter-op ids.
  // fallbackAlloc's dominance (2M seed) only holds if t's own mark-op ids share
  // t.meta.peer — true for local undo, but the real entry point (history.ts undo/redo)
  // threads a shared session allocator instead of hitting this fallback.
  const a = alloc ?? fallbackAlloc(t.meta.peer);

  // 1. Invert splices AND island ops, reverse op order (marks contribute nothing here —
  // they're base-diffed against `before`/`D` in step 3 below).
  const spliceInvs: Op[] = [];
  for (let i = t.ops.length - 1; i >= 0; i--) {
    const op = t.ops[i]!;
    if (op.op === "island-file") {
      continue;
    }
    if (op.op === "splice") {
      const path = op.path && op.path.length ? op.path : undefined;
      const invS = invertSplice(op as Splice, a);
      spliceInvs.push(path ? { ...invS, path } : invS);
      continue;
    }
    if (op.op === "island") {
      // island op: invertible iff its model facet can invert the change against the
      // PRE-op island state (states[i]) — no per-island-type branch, dispatch is purely
      // getIslandModel(type).invertChange.
      const path = op.path && op.path.length ? op.path : undefined;
      // `states` is guaranteed defined here: reaching this branch means `op.op === "island"`,
      // which makes `needsStates` true above, which is what triggers building `states`.
      const islandBefore = findIslandRun(states![i]!, path, op.islandId);
      const facet = islandBefore && getIslandModel(islandBefore.islandType);
      const invChange = facet?.invertChange?.(islandBefore!, op.change, a) ?? null;
      if (invChange === null) return { barrier: true }; // unregistered / non-invertible / gone -> graceful barrier
      spliceInvs.push({ op: "island", islandId: op.islandId, ...(path ? { path } : {}), change: invChange });
      continue;
    }
    // mark: handled by diffMarks below, not here.
  }
  // 2. D = after with splice/island inverses applied → live-atom set + island state equal `before`'s.
  // Same reduce trap as `apply`'s (see the note above), and the same no-sink rationale as the
  // `after` fold above: this is still `invert`'s internal hypothetical, not an applied transaction.
  // GATED BY TYPECHECK, not by a unit test: reverting this to the bare `spliceInvs.reduce(applyOp,
  // after)` form does not fail any of the 245 packages/model tests (spliceInvs's ops are always
  // constructed against islands/positions the walk already confirmed exist, so `skip(...)` is
  // never reached here in current usage) — but it DOES fail `pnpm typecheck` (TS2769 at this line
  // plus a TS2345 at the next), because `reduce`'s 4-arg callback shape no longer matches
  // `applyOp`'s widened signature. The plan pins typecheck's baseline at exactly 3 pre-existing
  // lines, so a 4th is a hard, enforced failure — confirmed by reverting this line and running
  // `pnpm typecheck` (2026-07-31, task 1 fix round).
  const D = spliceInvs.reduce((d, op) => applyOp(d, op, undefined, clock), after);
  // 3. Base-diff marks (full-walk in Task 1; domain-restricted in Task 3).
  const markInvs = diffMarks(before, D, t.ops, a, mode, schema);

  return { barrier: false, tx: { ops: [...spliceInvs, ...markInvs], meta: { ...t.meta, origin: `invert(${t.meta.origin})` } } };
};

export const invert = (t: Transaction, before: Doc, alloc?: Allocator, schema: Schema = defaultSchema): Inverted =>
  invertWith(t, before, alloc, "restricted", schema);

export const compose = (a: Transaction, b: Transaction): Transaction => ({
  ops: [...a.ops, ...b.ops],
  meta: { ...a.meta, origin: `compose(${a.meta.origin},${b.meta.origin})` },
});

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

import type { AgentId, PositionId, Allocator } from "./ids.js";
import { serializePositionId, validClock } from "./ids.js";
import type { Doc } from "./doc.js";
import type { Run } from "./runs.js";
import { carryHighClock } from "./high-clock.js";
import { applyOp, type Op, type Splice } from "./ops.js";
import { diffMarks, fallbackAlloc } from "./mark-invert.js";
import type { Schema } from "./schema.js";
import { defaultSchema } from "./default-schema.js";
import type { Path } from "./islands.js";
import { getIslandModel } from "./island-registry.js";
import { retireIsland } from "./marks.js";
import type { SkipSink } from "./skip.js";
import { findIslandAt } from "./resolve-island.js";

// `clock` is the transaction's Lamport clock. It decides a last-writer-wins race before the
// writer's name does; absent reads as 0, so a clockless transaction behaves as it always has.
export interface TxMeta { readonly origin: string; readonly agent: AgentId; readonly undoGroup?: string; readonly clock?: number }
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

// Splice and mark ops are invertible — INCLUDING path-scoped ones (a cell edit), whose
// inverse carries the same path (see invert). `island` (structural) ops are ALSO
// invertible now — but only PER-OP, contingent on the target island's own
// model facet supplying `invertChange` (and the island itself still existing). That
// per-op decision needs the doc state `invert`'s reverse loop already walks (which
// island, which type), so it can't be answered from the op's shape alone; this
// predicate's job here is just to stop the WHOLE-KIND rejection islands used to get —
// every op of a kind `invert` knows how to attempt now passes, and `invert` itself
// resolves each island op's actual invertibility (falling back to a graceful barrier
// when the facet or the island is missing).
// `island-file` joins them (spec §5): undoing a filing is a RETIRE of the filed island by name,
// which needs nothing from the op but the island's own id — so unlike an `island` op it is
// unconditionally invertible and needs no facet. The RETIREMENT direction is the contingent one
// (it needs the type's `reMint`), and like `island` it is resolved inside `invert`, not here.
export const opInvertible = (op: Op): boolean =>
  op.op === "splice" || op.op === "mark" || op.op === "island" || op.op === "island-file";

// An id-form `remove`: a retirement, naming the op — or the ISLAND — it retires,
// rather than competing in the (type, start, end) register. `invert` needs the PRE-op doc for
// these (to resolve what the name points at), which is why they join `island` ops in the
// `states` precondition below.
const isIdFormRemove = (op: Op): boolean =>
  op.op === "mark" && op.markOp.action === "remove" && op.markOp.target !== undefined;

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
export const invertWith = (
  t: Transaction, before: Doc, alloc: Allocator | undefined, mode: "full" | "restricted",
  schema: Schema = defaultSchema,
): Inverted => {
  if (!t.ops.every(opInvertible)) return { barrier: true };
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
  // Task 9 EXTENDS that precondition: an id-form remove needs `states[i]` too, because the
  // retirement arm below must resolve the name against the doc as it stood BEFORE the
  // retirement landed (that is where the island is still un-retired and its anchor still a live
  // claim). Only these two op shapes read `states`; a pure splice/mark/key-form-remove
  // transaction still folds straight to `after`.
  const needsStates = t.ops.some((op) => op.op === "island" || isIdFormRemove(op));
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
  // t.meta.agent — true for local undo, but the real entry point (history.ts undo/redo)
  // threads a shared session allocator instead of hitting this fallback.
  const a = alloc ?? fallbackAlloc(t.meta.agent);

  // 1. Invert splices AND island ops, reverse op order (marks contribute nothing here —
  // they're base-diffed against `before`/`D` in step 3 below).
  const spliceInvs: Op[] = [];
  // Pin 2 (spec §13 ruling 2): the mark op ids a `reMint` has taken responsibility for — the
  // retirement's own id, plus every `claimedTargets` entry the facet named. The base-diff below
  // is scoped to exclude them, because only the facet knows the NEW handle: the sole value the
  // diff could restore is the OLD one, and that is the resurrection that is forbidden from arriving
  // through the diff layer. Serialized, because PositionId is structural and Set is by
  // reference.
  const claimed = new Set<string>();
  for (let i = t.ops.length - 1; i >= 0; i--) {
    const op = t.ops[i]!;
    if (op.op === "island-file") {
      // Undoing a filing is a RETRACT: retire the filed island by name. Nothing to un-file —
      // `doc.unplaced` is not a liveness register, and the retired set is how a filed island
      // stops being read (spec §1.3). The filing transaction's own anchor-mark add inverts
      // through the base-diff below, untouched.
      spliceInvs.push(retireIsland(op.island.id, a.alloc(1)[0]!));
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
    if (op.op === "mark" && isIdFormRemove(op)) {
      // A RETIREMENT. Two things wear this shape and they invert differently:
      //   · a remove naming a MARK op (retire-then-add, a retracted anchor) — the name
      //     resolves to no island, so it falls through to the base-diff, untouched.
      //   · a remove naming an ISLAND (`retireIsland`) — spec §5's re-mint.
      // The seam (spec §2) decides which, on the PRE-op doc. `findIslandAt` walks any path
      // first and returns undefined rather than throwing, which is `invert`'s named outcome for
      // a name that no longer resolves: fall through, then the graceful barrier if nothing
      // restores it.
      const path = op.path && op.path.length ? op.path : undefined;
      // `states` is guaranteed defined here for the same reason the island arm's is: this
      // branch's own predicate is one of the two `needsStates` tests.
      const hit = findIslandAt(states![i]!, path, op.markOp.target!);
      // A PLACED island REFUSES. Its retract is a splice (the liveness register), which inverts
      // above as a revive; a bare `island-retire` naming a placed island has no defined inverse
      // at all. Falling through used to hand back `barrier:false` with nothing in it — an undo
      // that reports success and does nothing, which is the one answer worse than refusing.
      if (hit?.placement === "placed") return { barrier: true };
      // Only the unplaced form re-mints. An unplaced hit is necessarily DOC-LEVEL whatever
      // `path` said: `island-file` carries no path and `applyOp` handles it before the path
      // walk, so nothing can ever put an entry in a slot doc's `unplaced` map.
      if (hit?.placement === "unplaced") {
        // THE DOC THE FACET RESOLVES IN IS `before`, NOT `states[i]` — and the island VALUE is
        // still `states[i]`'s. Those two are deliberately different sources. The island must be
        // the PRE-OP one so a same-transaction edit to the thread survives into its second life;
        // but the ANCHOR the facet looks up is a live claim only in the transaction's overall
        // pre-doc. `buildRetractThread` happens to emit [retireIsland, retireMark], which makes
        // them equal — swap those two ops (a peer's builder, a rebase, a hand-written txn) and
        // `states[i]` has the anchor already retired, so the facet found none, claimed nothing,
        // and left the base-diff to restore the OLD handle: a resurrection with no barrier and a
        // cardinality of exactly one. Order-independence is not an optimisation here, it is the
        // correctness condition. An anchor retired by an EARLIER transaction is absent from
        // `before` too, and the facet's no-anchor arm is then honest.
        const r = getIslandModel(hit.island.islandType)?.reMint?.(before, hit.island, a) ?? null;
        if (r === null) return { barrier: true }; // unregistered type / no reMint -> graceful barrier
        spliceInvs.push(...r.ops);
        claimed.add(serializePositionId(op.markOp.id));
        for (const target of r.claimedTargets) claimed.add(serializePositionId(target));
      }
    }
    // mark: otherwise handled by diffMarks below, not here.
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
  // 3. Base-diff marks (full-walk in Task 1; domain-restricted in Task 3), over the ops the
  // re-mint did NOT claim (Pin 2). The exclusion works BECAUSE `diffMarks` derives BOTH its type
  // set and its per-type diff domain from the ops list it is handed: drop the retract's own
  // removes and the comment type is never diffed over the retract's span at all, so the
  // base-diff emits nothing there and `reMint`'s anchor add is the only one that lands.
  // `claimed` is empty for every transaction that has no re-mint in it, which is every
  // transaction that existed before Task 9 — for those this predicate matches nothing and the
  // call is byte-for-byte what it was.
  const isClaimed = (o: Op): boolean =>
    o.op === "mark" && o.markOp.action === "remove" && o.markOp.target !== undefined &&
    (claimed.has(serializePositionId(o.markOp.id)) || claimed.has(serializePositionId(o.markOp.target)));
  // ...WHICH IS EXACTLY WHY A SHARED TYPE REFUSES. Removing the claimed ops only keeps a type
  // out of the diff if NOTHING ELSE in the transaction carries it. One stray unclaimed op of a
  // claimed type puts that type straight back into the set, and the base-diff then restores the
  // OLD handle's value over the retract's span — the resurrection that is forbidden from arriving
  // through the diff layer, arriving silently. No builder composes such a transaction today, so
  // this refuses nothing that exists; it refuses the composition rather than inverting it wrong.
  // A graceful barrier is a named outcome (spec §2's contract: absence refuses, it never
  // substitutes) — a silent resurrection is not.
  const claimedTypes = new Set<string>();
  for (const o of t.ops) if (o.op === "mark" && isClaimed(o)) claimedTypes.add(o.markOp.type);
  for (const o of t.ops) if (o.op === "mark" && !isClaimed(o) && claimedTypes.has(o.markOp.type)) return { barrier: true };
  const markInvs = diffMarks(before, D, t.ops.filter((o) => !isClaimed(o)), a, mode, schema);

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
        out.push({ agent: r.startId.agent, counter: r.startId.counter + i });
    else
      out.push(r.id);
  return out;
};

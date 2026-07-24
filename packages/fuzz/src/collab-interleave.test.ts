// Collaborative-undo convergence gates (ADR 017, mount-transaction-seam, Task 5, pin 2): the
// interleaving fuzz. `local edit -> remote applyExternal -> local undo -> both replicas
// converge`, and the redo cycle (`undo -> remote applyExternal -> redo`), including the
// coincident-insert-anchor family (Bucket-2, delivery-order.ts's own divergence class) --
// where "a remote edit doesn't invalidate local inverses" is earned or lost. Reuses the
// delivery-order harness (packages/fuzz/src/delivery-order.ts): `causalOrders` enumerates
// every causal-order-respecting delivery (per-agent order preserved, cross-agent free), and
// `deliveryOrderFree` checks raw delivery agrees with itself across every such order AND with
// rebase-delivery. See docs/decisions/017-mount-transaction-seam.md and
// docs/superpowers/specs/2026-07-24-mount-transaction-seam-design.md (Gates, pin 2).
import { test, expect, vi } from "vitest";
import fc from "fast-check";
import {
  doc, marker, apply, rebase, tx, spliceAt, text, pid, pidEquals, createAllocator, emptyHistory, commit, undo, redo,
  materialize, positionCount, type Doc, type Transaction, type Op, type Allocator, type PositionId,
} from "@zettel/model";
import { arbBaseDoc, arbEditFor } from "./arbitraries.js";
import { causalOrders, rawDeliver, deliveryOrderFree, type DeliveryDivergence } from "./delivery-order.js";

vi.setConfig({ testTimeout: 30_000 });

// Mirrors MountHandle.applyExternal's Pin 1 clock-advance (packages/view-dom/src/mount.ts's
// idsInOp), scoped to the splice/mark ops this corpus generates (no islands in this file).
const idsInOp = (op: Op): PositionId[] => {
  const ids: PositionId[] = [];
  if (op.op === "splice") {
    ids.push(...op.deleteIds);
    if (op.reviveIds) ids.push(...op.reviveIds);
    if (op.livenessId) ids.push(op.livenessId);
    if (op.insert) for (const r of op.insert.content) {
      if (r.kind === "text") for (let i = 0; i < r.text.length; i++) ids.push(pid(r.startId.agent, r.startId.counter + i));
      else ids.push(r.id);
    }
  } else if (op.op === "mark") {
    ids.push(op.markOp.id);
  }
  return ids;
};

// Model-level mirror of `MountHandle.applyExternal`: apply the txn's ops, then advance the
// allocator's own high-water past every id it carries.
const applyExternalSim = (d: Doc, alloc: Allocator, t: Transaction): Doc => {
  const d2 = apply(d, t);
  for (const op of t.ops) for (const id of idsInOp(op)) alloc.observe(id);
  return d2;
};

// Build [localEdit, remoteEdit, undoTx] the REAL way -- commit `localEdit` to a fresh
// History for agent "a", simulate the remote's arrival via applyExternalSim (apply +
// observe, exactly what applyExternal does) BEFORE computing the undo, so `undoTx` is what a
// real MountHandle session would actually produce after `local edit -> remote applyExternal
// -> local undo`. This is a REALISTIC (low-seed) allocator throughout -- unlike
// delivery-order.test.ts's `arbUndoTriple`, whose 1_000_000-seeded allocator makes the undo
// dominate BY CONSTRUCTION rather than by the clock-advance this gate exists to prove.
const buildInterleaveTriple = (
  base: Doc, localEdit: Transaction, remoteEdit: Transaction,
): [Transaction, Transaction, Transaction] => {
  const agent = localEdit.meta.agent;
  const afterLocal = apply(base, localEdit);
  const h = commit(emptyHistory(agent), localEdit, base);
  const alloc = createAllocator(agent, 1);
  const afterRemote = applyExternalSim(afterLocal, alloc, remoteEdit); // Pin 1: apply + observe
  const { history: h2 } = undo(h, afterRemote, alloc);
  const undoTx = h2.log[h2.log.length - 1]!.tx;
  return [localEdit, remoteEdit, undoTx];
};

// Build [localEdit, undoTx, remoteEdit, redoTx] -- the redo-cycle shape (`local edit -> local
// undo -> remote applyExternal -> local redo`). `redo` reads local History alone
// (`applyExternal` never touches it, per ADR 017's bypass-History policy), so the remote
// arrival landing BETWEEN the undo and the redo must not disturb redo eligibility.
const buildRedoQuad = (
  base: Doc, localEdit: Transaction, remoteEdit: Transaction,
): [Transaction, Transaction, Transaction, Transaction] => {
  const agent = localEdit.meta.agent;
  const afterLocal = apply(base, localEdit);
  const h = commit(emptyHistory(agent), localEdit, base);
  const alloc = createAllocator(agent, 1);
  const { doc: afterUndo, history: h2 } = undo(h, afterLocal, alloc);
  const undoTx = h2.log[h2.log.length - 1]!.tx;
  const afterRemote = applyExternalSim(afterUndo, alloc, remoteEdit); // remote arrives between undo and redo
  const { history: h3 } = redo(h2, afterRemote, alloc);
  const redoTx = h3.log[h3.log.length - 1]!.tx;
  return [localEdit, undoTx, remoteEdit, redoTx];
};

const explain = (label: string, d: DeliveryDivergence): string =>
  `${label} divergence (${d.kind}): a=${d.a} b=${d.b} across ${d.orders} causal orders`;

// A splice op's insert anchor(s) -- the id (or "doc-start") its content is inserted AFTER.
const insertAnchors = (t: Transaction): (PositionId | "doc-start")[] =>
  t.ops.flatMap((op) => (op.op === "splice" && op.insert ? [op.insert.after] : []));
const anchorEq = (a: PositionId | "doc-start", b: PositionId | "doc-start"): boolean =>
  a === "doc-start" || b === "doc-start" ? a === b : pidEquals(a, b);
// True iff `t1` and `t2` both insert AFTER the exact same anchor -- the coincident-insert-
// anchor shape (Bucket-2) that delivery-order.test.ts's own regression pins as RAW delivery's
// one non-order-free case (no tie-break rule without a rebase).
const sharesCoincidentInsertAnchor = (t1: Transaction, t2: Transaction): boolean => {
  const a = insertAnchors(t1), b = insertAnchors(t2);
  return a.some((x) => b.some((y) => anchorEq(x, y)));
};

test("PIN 2 (interleaving convergence): local edit -> remote applyExternal -> local undo converges across every causal delivery order", () => {
  fc.assert(
    fc.property(
      arbBaseDoc.chain((base) => fc.tuple(fc.constant(base), arbEditFor(base, "a"), arbEditFor(base, "b"))),
      ([base, localEdit, remoteEdit]) => {
        const triple = buildInterleaveTriple(base, localEdit, remoteEdit);
        const divergence = deliveryOrderFree(base, triple);
        if (divergence) throw new Error(explain("PIN 2 interleaving", divergence));
      },
    ),
    { numRuns: 800 },
  );
});

// Excludes the coincident-insert-anchor shape (see `sharesCoincidentInsertAnchor` above and
// the DEDICATED, NAMED characterization test right below this one): `redo` re-applies a
// splice via REVIVE-in-place (invertSplice's reviveIds path, not a fresh insert), so a
// revived atom lands wherever it CURRENTLY sits in the structure -- which, for a coincident
// anchor, was itself placed there by the pre-existing, already-documented raw-delivery
// tie-break gap (delivery-order.test.ts's "regression: raw delivery diverges on two
// concurrent same-anchor inserts"). That gap is inherited unchanged through undo/redo, not
// introduced by it -- excluding it here keeps this property honest about what it actually
// claims (general redo-cycle convergence), while the dedicated test below pins the excluded
// shape's real, order-dependent-under-raw-delivery / order-free-under-rebase behavior
// explicitly, rather than silently dropping it.
test("PIN 2 (redo cycle): local edit -> local undo -> remote applyExternal -> local redo converges across every causal delivery order", () => {
  fc.assert(
    fc.property(
      arbBaseDoc
        .chain((base) => fc.tuple(fc.constant(base), arbEditFor(base, "a"), arbEditFor(base, "b")))
        .filter(([, localEdit, remoteEdit]) => !sharesCoincidentInsertAnchor(localEdit, remoteEdit)),
      ([base, localEdit, remoteEdit]) => {
        const quad = buildRedoQuad(base, localEdit, remoteEdit);
        const divergence = deliveryOrderFree(base, quad);
        if (divergence) throw new Error(explain("PIN 2 redo-cycle", divergence));
      },
    ),
    { numRuns: 500 },
  );
});

// NAMED characterization (excluded from the general redo-cycle property above): local inserts
// "A", remote CONCURRENTLY inserts "B" at the exact SAME anchor (doc-start), local undoes then
// redoes. `redo`'s revive-in-place brings "A" back at whatever position raw delivery happened
// to place it relative to "B" -- and delivery-order.test.ts's own regression already pins that
// RAW delivery of two same-anchor inserts has NO tie-break (order [X,Y] -> "YX", order [Y,X]
// -> "XY"). This is that SAME pre-existing gap, surfacing through revive-in-place rather than
// a fresh insert -- undo/redo does not introduce it, and (proven directly below) does not
// widen it either: REBASE delivery -- the deterministic alternative this codebase already
// uses for tie-breaking (rebase.ts's insertOrdered) -- converges both orders identically.
test("PIN 2 redo-of-coincident-insert (NAMED, characterization): RAW delivery inherits the pre-existing coincident-anchor tie-break gap through revive-in-place; REBASE delivery resolves it", () => {
  const base: Doc = doc(marker(pid("base", 0), "paragraph"));
  const localEdit: Transaction = tx({ origin: "a", agent: "a" }, spliceAt(base, 0, 0, [text(pid("a", 0), "A")]));
  const remoteEdit: Transaction = tx({ origin: "b", agent: "b" }, spliceAt(base, 0, 0, [text(pid("b", 0), "B")]));
  expect(sharesCoincidentInsertAnchor(localEdit, remoteEdit), "sanity: both insert after doc-start").toBe(true);

  const quad = buildRedoQuad(base, localEdit, remoteEdit);
  const orders = causalOrders(quad); // per-agent ("a": local/undo/redo) order preserved; "b" (remote) free

  // RAW delivery (the applyExternal mechanism itself -- "the seam applies what it is given
  // in the order given", ADR 017): order-DEPENDENT, inheriting the pre-existing gap -- NOT
  // every causal order agrees on the same final reading.
  const rawFingerprints = new Set(orders.map((o) => materialize(rawDeliver(base, o))));
  expect(
    rawFingerprints.size,
    `raw delivery expected to DIVERGE across causal orders (inherited coincident-anchor gap); readings=${[...rawFingerprints].join("|")}`,
  ).toBeGreaterThan(1);
  // Every reading is still just "A" and "B" in SOME order -- content is never lost/duplicated,
  // only their relative order is undecided under raw delivery.
  for (const r of rawFingerprints) expect(r.replace(/\s+/g, "")).toMatch(/^(AB|BA)$/);

  // REBASE delivery (rebase.ts's own insertOrdered tie-break -- the deterministic
  // alternative delivery-order.test.ts's regression already established for exactly this
  // shape) converges every causal order on the IDENTICAL reading, proving undo/redo does not
  // widen the pre-existing gap: it is resolvable, just not by RAW delivery alone.
  const rebaseDeliverLocal = (order: readonly Transaction[]): Doc => {
    let acc = base;
    const applied: Transaction[] = [];
    for (const t of order) {
      let rt = t;
      for (const prev of applied) rt = rebase(rt, prev);
      acc = apply(acc, rt);
      applied.push(rt);
    }
    return acc;
  };
  const rebaseFingerprints = new Set(orders.map((o) => materialize(rebaseDeliverLocal(o))));
  expect(rebaseFingerprints.size, `rebase delivery expected to CONVERGE across causal orders; readings=${[...rebaseFingerprints].join("|")}`).toBe(1);
});

// Coincident-insert-anchor family (Bucket-2): local and remote BOTH insert (never delete) at
// the SAME offset -- delivery-order.test.ts's own regression pins that RAW delivery of just
// this pair, alone, diverges (no tie-break rule applies absent a rebase). Forced explicitly
// here (rather than left to arbEditFor's random offsets, which rarely land on an EXACT
// coincidence) so this gate actually exercises it: does composing a local UNDO on top still
// converge? (The undo deletes-again whatever the local insert put there, so by the time all
// three ops have landed, the transient tie-break the pair-alone regression exposes should
// never surface in the final materialized/projected reading -- this is the "earned" half of
// "a remote edit doesn't invalidate local inverses"; a genuine divergence here would be the
// "lost" half, and a real bug per this task's brief.)
const arbCoincidentInsertPair = (base: Doc): fc.Arbitrary<[Transaction, Transaction]> => {
  const n = positionCount(base);
  return fc.record({ at: fc.integer({ min: 0, max: n }) }).map(({ at }): [Transaction, Transaction] => [
    tx({ origin: "a", agent: "a" }, spliceAt(base, at, 0, [text(pid("a", 0), "LLL")])),
    tx({ origin: "b", agent: "b" }, spliceAt(base, at, 0, [text(pid("b", 0), "RRR")])),
  ]);
};

test("PIN 2 (coincident-insert-anchor family / Bucket-2): local+remote concurrent inserts at the SAME anchor still converge after local undo, across every causal delivery order", () => {
  fc.assert(
    fc.property(
      arbBaseDoc.chain((base) => fc.tuple(fc.constant(base), arbCoincidentInsertPair(base))),
      ([base, [localEdit, remoteEdit]]) => {
        const triple = buildInterleaveTriple(base, localEdit, remoteEdit);
        const divergence = deliveryOrderFree(base, triple);
        if (divergence) throw new Error(explain("PIN 2 coincident-insert-anchor", divergence));
      },
    ),
    { numRuns: 500 },
  );
});

// Non-vacuity check: rawDeliver must never THROW on any order this file's corpora produce
// (a non-causal order would be a real bug, not a divergence) -- a lightweight sanity pass
// mirroring delivery-order.test.ts's own survey totality assertion.
test("PIN 2 sanity: rawDeliver never throws (every generated triple/quad is a causal order) across the whole corpus", () => {
  fc.assert(
    fc.property(
      arbBaseDoc.chain((base) => fc.tuple(fc.constant(base), arbEditFor(base, "a"), arbEditFor(base, "b"))),
      ([base, localEdit, remoteEdit]) => {
        const triple = buildInterleaveTriple(base, localEdit, remoteEdit);
        for (const order of causalOrders(triple)) rawDeliver(base, order);
      },
    ),
    { numRuns: 300 },
  );
});

// Collaborative-undo convergence gates (mount-transaction-seam, Task 5, pin 2): the
// interleaving fuzz. `local edit -> remote applyExternal -> local undo -> both replicas
// converge`, and the redo cycle (`undo -> remote applyExternal -> redo`), including the
// coincident-insert-anchor family (Bucket-2) -- where "a remote edit doesn't invalidate local
// inverses" is earned or lost. Reuses the delivery-order harness
// (packages/fuzz/src/delivery-order.ts): `causalOrders` enumerates every causal-order-respecting
// delivery (per-peer order preserved, cross-peer free), and `deliveryOrderFree` checks raw
// delivery agrees with itself across every such order. See
// docs/superpowers/specs/2026-07-24-mount-transaction-seam-design.md (Gates, pin 2).
import { test, expect } from "vitest";
import fc from "fast-check";
import {
  doc, marker, apply, tx, spliceAt, text, pid, pidEquals, createAllocator, emptyHistory, commit,
  materialize, positionCount, type Doc, type Transaction, type Op, type Allocator, type PositionId,
} from "@zettel/model";
import { undo, redo } from "@zettel/test-islands/bound";
import { arbBaseDoc, arbEditFor, counterAbove } from "./arbitraries.js";
import { causalOrders, rawDeliver, deliveryOrderFree, type DeliveryDivergence } from "./delivery-order.js";

// Mirrors MountHandle.applyExternal's Pin 1 clock-advance (packages/view-dom/src/mount.ts's
// idsInOp), scoped to the splice/mark ops this corpus generates (no islands in this file).
const idsInOp = (op: Op): PositionId[] => {
  const ids: PositionId[] = [];
  if (op.op === "splice") {
    ids.push(...op.deleteIds);
    if (op.reviveIds) ids.push(...op.reviveIds);
    if (op.livenessId) ids.push(op.livenessId);
    if (op.insert) for (const r of op.insert.content) {
      if (r.kind === "text") for (let i = 0; i < r.text.length; i++) ids.push(pid(r.startId.peer, r.startId.counter + i));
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

// The local peer's allocator, already past the ids it minted for `localEdit`.
const ownAllocator = (localEdit: Transaction): Allocator => {
  const alloc = createAllocator(localEdit.meta.peer, 1);
  for (const op of localEdit.ops) for (const id of idsInOp(op)) alloc.observe(id);
  return alloc;
};

// Build [localEdit, remoteEdit, undoTx] the REAL way -- commit `localEdit` to a fresh
// History for peer "a", simulate the remote's arrival via applyExternalSim (apply +
// observe, exactly what applyExternal does) BEFORE computing the undo, so `undoTx` is what a
// real MountHandle session would actually produce after `local edit -> remote applyExternal
// -> local undo`. This is a REALISTIC (low-seed) allocator throughout -- unlike
// delivery-order.test.ts's `arbUndoTriple`, whose 1_000_000-seeded allocator makes the undo
// dominate BY CONSTRUCTION rather than by the clock-advance this gate exists to prove.
const buildInterleaveTriple = (
  base: Doc, localEdit: Transaction, remoteEdit: Transaction,
): [Transaction, Transaction, Transaction] => {
  const peer = localEdit.meta.peer;
  const afterLocal = apply(base, localEdit);
  const h = commit(emptyHistory(peer), localEdit, base);
  const alloc = ownAllocator(localEdit);
  const afterRemote = applyExternalSim(afterLocal, alloc, remoteEdit); // Pin 1: apply + observe
  const { history: h2 } = undo(h, afterRemote, alloc, 0);
  const undoTx = h2.log[h2.log.length - 1]!.tx;
  return [localEdit, remoteEdit, undoTx];
};

// Build [localEdit, undoTx, remoteEdit, redoTx] -- the redo-cycle shape (`local edit -> local
// undo -> remote applyExternal -> local redo`). `redo` reads local History alone
// (`applyExternal` never touches it -- the bypass-History policy), so the remote
// arrival landing BETWEEN the undo and the redo must not disturb redo eligibility.
const buildRedoQuad = (
  base: Doc, localEdit: Transaction, remoteEdit: Transaction,
): [Transaction, Transaction, Transaction, Transaction] => {
  const peer = localEdit.meta.peer;
  const afterLocal = apply(base, localEdit);
  const h = commit(emptyHistory(peer), localEdit, base);
  const alloc = ownAllocator(localEdit);
  const { doc: afterUndo, history: h2 } = undo(h, afterLocal, alloc, 0);
  const undoTx = h2.log[h2.log.length - 1]!.tx;
  const afterRemote = applyExternalSim(afterUndo, alloc, remoteEdit); // remote arrives between undo and redo
  const { history: h3 } = redo(h2, afterRemote, alloc, 0);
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
// anchor shape (Bucket-2), where `apply`'s ordering rule decides which sorts first.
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

test("PIN 2 (redo cycle): local edit -> local undo -> remote applyExternal -> local redo converges across every causal delivery order", () => {
  fc.assert(
    fc.property(
      arbBaseDoc.chain((base) => fc.tuple(fc.constant(base), arbEditFor(base, "a"), arbEditFor(base, "b"))),
      ([base, localEdit, remoteEdit]) => {
        const quad = buildRedoQuad(base, localEdit, remoteEdit);
        const divergence = deliveryOrderFree(base, quad);
        if (divergence) throw new Error(explain("PIN 2 redo-cycle", divergence));
      },
    ),
    { numRuns: 500 },
  );
});

// NAMED pin: local inserts "A", remote CONCURRENTLY inserts "B" at the exact SAME anchor
// (doc-start), local undoes then redoes. `redo` revives "A" in place, so the order the two
// inserts were placed in must survive every causal delivery order.
test("PIN 2 redo-of-coincident-insert: raw delivery converges across every causal order through revive-in-place", () => {
  const base: Doc = doc(marker(pid("base", 0), "paragraph"));
  const localEdit: Transaction = tx({ origin: "a", peer: "a" }, spliceAt(base, 0, 0, [text(pid("a", 1), "A")]));
  const remoteEdit: Transaction = tx({ origin: "b", peer: "b" }, spliceAt(base, 0, 0, [text(pid("b", 1), "B")]));
  expect(sharesCoincidentInsertAnchor(localEdit, remoteEdit), "sanity: both insert after doc-start").toBe(true);

  const quad = buildRedoQuad(base, localEdit, remoteEdit);
  const orders = causalOrders(quad); // per-peer ("a": local/undo/redo) order preserved; "b" (remote) free
  expect(orders.length).toBeGreaterThan(1);
  const readings = [...new Set(orders.map((o) => materialize(rawDeliver(base, o))))];
  expect(readings).toHaveLength(1);
  expect(readings[0]!.replace(/\s+/g, "")).toBe("BA"); // b@1 outranks a@1, so B sorts first
});

// Coincident-insert-anchor family (Bucket-2): local and remote BOTH insert (never delete) at
// the SAME offset. Forced explicitly here (rather than left to arbEditFor's random offsets,
// which rarely land on an EXACT coincidence) so this gate actually exercises it: does
// composing a local UNDO on top still converge? This is the "earned" half of "a remote edit
// doesn't invalidate local inverses"; a genuine divergence here would be the "lost" half.
const arbCoincidentInsertPair = (base: Doc): fc.Arbitrary<[Transaction, Transaction]> => {
  const n = positionCount(base);
  return fc.record({ at: fc.integer({ min: 0, max: n }) }).map(({ at }): [Transaction, Transaction] => [
    tx({ origin: "a", peer: "a" }, spliceAt(base, at, 0, [text(pid("a", counterAbove(base)), "LLL")])),
    tx({ origin: "b", peer: "b" }, spliceAt(base, at, 0, [text(pid("b", counterAbove(base)), "RRR")])),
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

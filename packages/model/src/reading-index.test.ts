// Unit gates for the marker index. The CORPUS-DRIVEN differential gate -- the fold equals the
// frozen oracle at every generation of every corpus shape -- lives in
// `packages/fuzz/src/reading-index-differential.test.ts`, because it needs `OP_CORPUS` and
// `@zettel/fuzz` is the package allowed to depend on this one.
//
// What is here is the shapes the corpus does not carry: marker births, deaths and revivals, LWW
// liveness contention, path-scoped ops, and the effective-vs-structural type distinction itself.
// Each one asserts fold === oracle, so every one of them is also a differential.
import { expect, test } from "vitest";
import { pid, serializePositionId } from "./ids.js";
import { doc, marker, text } from "./fixtures.js";
import { indent, retireMark, turnInto } from "./marks.js";
import { addMark } from "@zettel/test-islands/bound";
import { revive, spliceAt, type Op } from "./ops.js";
import { apply, tx } from "./transaction.js";
import { effectiveOf, foldTxn, recomputeIndex, type IndexState } from "./reading-index.js";
import type { Doc } from "./doc.js";
import type { PositionId } from "./ids.js";
import type { Transaction } from "./transaction.js";

const meta = { origin: "test", peer: "t" } as const;
const twoBlocks = (): Doc => doc(
  marker(pid("t", 1), "paragraph"), text(pid("t", 2), "abc"),
  marker(pid("t", 5), "heading"), text(pid("t", 6), "de"),
);

/**
 * Apply the transactions to the doc AND fold them into the index, asserting after EVERY one that
 * the incremental state equals a from-scratch recompute. Returns the final pair so a test can go
 * on to assert what the state MEANS -- equality alone would be satisfied by two implementations
 * that are wrong in the same way.
 */
const walk = (start: Doc, txns: readonly Transaction[]): { doc: Doc; state: IndexState } => {
  let d = start;
  let state = recomputeIndex(start);
  for (const [i, t] of txns.entries()) {
    d = apply(d, t);
    state = foldTxn(state, t);
    expect(state, `generation ${i + 1} diverged from the oracle`).toEqual(recomputeIndex(d));
  }
  return { doc: d, state };
};

const effective = (state: IndexState, id: PositionId) => {
  const e = state.byMarker.get(serializePositionId(id));
  return e === undefined ? null : effectiveOf(e);
};

test("with no mark, a marker's effective type is the run's own markerType", () => {
  const state = recomputeIndex(twoBlocks());
  expect(effective(state, pid("t", 1))?.type).toBe("paragraph");
  expect(effective(state, pid("t", 5))?.type).toBe("heading");
  expect(effective(state, pid("t", 1))?.parent).toBe("root");
});

// The distinction that caused this branch's reverted regression, stated as a test rather than as a
// comment: `turnInto` is a mark op BY DESIGN and never touches the marker run's structural type.
test("a blockType mark beats the marker run's own type, which is unchanged underneath it", () => {
  const start = twoBlocks();
  const { doc: d, state } = walk(start, [tx(meta, turnInto(start, pid("t", 1), "list-item", pid("t", 20)))]);
  expect(effective(state, pid("t", 1))?.type).toBe("list-item");
  for (const r of d.store.runs())
    if (r.kind === "marker" && r.id.counter === 1)
      expect(r.markerType, "the STRUCTURAL type must be untouched -- that is what makes the two names necessary").toBe("paragraph");
});

test("the highest-ranked blockType claim wins, whichever order the claims arrive in", () => {
  const start = twoBlocks();
  const low = tx(meta, turnInto(start, pid("t", 1), "list-item", pid("t", 20)));
  const high = tx(meta, turnInto(start, pid("t", 1), "heading", pid("t", 21)));
  expect(effective(walk(start, [low, high]).state, pid("t", 1))?.type).toBe("heading");
  expect(effective(walk(start, [high, low]).state, pid("t", 1))?.type).toBe("heading");
});

// THE MEMBER'S CLAIM, at unit scale. A winner-only state cannot answer the third line.
test("retiring the winning claim promotes the runner-up, not the run's own type", () => {
  const start = twoBlocks();
  const a = turnInto(start, pid("t", 1), "list-item", pid("t", 20));
  const b = turnInto(start, pid("t", 1), "heading", pid("t", 21));
  const one = walk(start, [tx(meta, a)]);
  expect(effective(one.state, pid("t", 1))?.type).toBe("list-item");
  const two = walk(start, [tx(meta, a), tx(meta, b)]);
  expect(effective(two.state, pid("t", 1))?.type).toBe("heading");
  const three = walk(start, [tx(meta, a), tx(meta, b), tx(meta, retireMark(b.markOp, pid("t", 22)))]);
  expect(effective(three.state, pid("t", 1))?.type).toBe("list-item");
});

// A KEY-FORM remove (no `target`) is a competitor within its type, not a retirement -- exactly how
// `attributesAt` treats it, and the shape `mark-invert.ts` emits when it undoes a `turnInto`.
test("a key-form remove outranking the add suppresses it, and the run's own type stands", () => {
  const start = twoBlocks();
  const a = tx(meta, turnInto(start, pid("t", 1), "list-item", pid("t", 20)));
  const d1 = apply(start, a);
  const off = d1.store.offsetOf(pid("t", 1))!;
  const undo = tx(meta, { op: "mark" as const, markOp: { id: pid("t", 30), type: "blockType", action: "remove" as const, start: { ref: pid("t", 1), bias: "before" as const }, end: { ref: pid("t", 1), bias: "after" as const } } });
  expect(off, "fixture check: the marker is at offset 0").toBe(0);
  const { state } = walk(start, [a, undo]);
  expect(effective(state, pid("t", 1))?.type).toBe("paragraph");
});

test("a parent mark reparents the marker and shows up in the child count", () => {
  const start = twoBlocks();
  const { state } = walk(start, [tx(meta, indent(start, pid("t", 5), pid("t", 1), pid("t", 23)))]);
  expect(effective(state, pid("t", 5))?.parent).toEqual(pid("t", 1));
  expect(state.children.get(serializePositionId(pid("t", 1)))).toBe(1);
});

// ── LIVENESS: the shapes OP_CORPUS does not carry ─────────────────────────────────────────────

test("a marker inserted by a splice enters the index with its own type and parent", () => {
  const start = twoBlocks();
  const { state } = walk(start, [
    tx(meta, spliceAt(start, 4, 0, [marker(pid("t", 40), "list", {}, pid("t", 1))])),
  ]);
  expect(effective(state, pid("t", 40))?.type).toBe("list");
  expect(effective(state, pid("t", 40))?.parent).toEqual(pid("t", 1));
});

test("deleting a marker removes it from the effective index, and reviving it brings it back", () => {
  const start = twoBlocks();
  const del = tx(meta, spliceAt(start, 4, 1, undefined, undefined, undefined, pid("t", 50)));
  const deleted = apply(start, del);
  const rev = tx(meta, revive(deleted, [pid("t", 5)], pid("t", 51)));
  const afterDelete = walk(start, [del]);
  expect(effective(afterDelete.state, pid("t", 5)), "a deleted marker has no block").toBe(null);
  const afterRevive = walk(start, [del, rev]);
  expect(effective(afterRevive.state, pid("t", 5))?.type).toBe("heading");
});

// The fold applies the SAME LWW rule `spliceRuns` does. A delete whose op identity does NOT
// outrank the identity already stamped on the marker loses -- and a fold that believed it would
// diverge from the store the oracle reads.
test("a delete that loses the liveness LWW race leaves the marker live", () => {
  const start = twoBlocks();
  const del = tx(meta, spliceAt(start, 4, 1, undefined, undefined, undefined, pid("t", 60)));
  const deleted = apply(start, del);
  const revHigh = tx(meta, revive(deleted, [pid("t", 5)], pid("t", 61)));
  const revived = apply(deleted, revHigh);
  // A STALE delete: same peer, LOWER counter than the revive that currently holds the register.
  const stale = tx(meta, { op: "splice" as const, deleteIds: [pid("t", 5)], livenessId: pid("t", 55) });
  const { doc: d, state } = walk(start, [del, revHigh, stale]);
  expect(d.store.isDeleted(pid("t", 5)), "fixture check: the store refused the stale delete").toBe(false);
  expect(effective(state, pid("t", 5))?.type, "the fold believed a delete the store rejected").toBe("heading");
  void revived;
});

// A path-scoped op edits a nested slot Doc. Neither this doc's runs nor its mark log move, so the
// index must not move either -- and the oracle, which reads only the top-level doc, proves it.
test("a path-scoped mark op does not touch the top-level index", () => {
  const start = twoBlocks();
  const state = recomputeIndex(start);
  const scoped = tx(meta, {
    op: "mark" as const,
    path: [{ islandId: pid("t", 99), slotId: "body" }],
    markOp: { id: pid("t", 70), type: "blockType", action: "add" as const, value: "heading", start: { ref: pid("t", 1), bias: "before" as const }, end: { ref: pid("t", 1), bias: "after" as const } },
  });
  expect(foldTxn(state, scoped)).toEqual(state);
});

// `apply` skips an op of a kind this version does not know, so the index must not read it either.
test("an op of a kind this version does not know does not touch the index", () => {
  const start = twoBlocks();
  const state = recomputeIndex(start);
  const unknown = { op: "future", payload: { anything: 1 } } as unknown as Op;
  expect(foldTxn(state, tx(meta, unknown))).toEqual(state);
});

// `apply` refuses an insert whose ids the doc already holds (`already-applied`), so the fold must
// too: a marker inserted, deleted, then inserted again by a re-sent transaction stays deleted.
test("a re-sent insert of a marker the doc holds, deleted since, leaves it deleted", () => {
  const start = twoBlocks();
  const birth = tx(meta, spliceAt(start, 3, 0, [marker(pid("t", 30), "heading"), text(pid("t", 31), "x")]));
  const born = apply(start, birth);
  const death = tx({ ...meta, clock: 2 }, spliceAt(born, 3, 1, undefined, undefined, undefined, pid("t", 40)));
  expect(effective(walk(start, [birth, death]).state, pid("t", 30)), "fixture: the delete takes the marker").toBe(null);
  const { state } = walk(start, [birth, death, birth]);
  expect(effective(state, pid("t", 30))).toBe(null);
});

// The same for a mark op: `apply` refuses one whose id is in the mark log, whatever its clock, so a
// re-sent claim at a higher clock must not join the claims beside the original.
test("a re-sent blockType claim at a higher clock is not a second claim", () => {
  const start = twoBlocks();
  const claim = turnInto(start, pid("t", 1), "list-item", pid("t", 20));
  const rival = turnInto(start, pid("t", 1), "quote", pid("u", 20));
  const { state } = walk(start, [tx({ ...meta, clock: 1 }, claim), tx({ ...meta, peer: "u", clock: 2 }, rival), tx({ ...meta, clock: 9 }, claim)]);
  expect(effective(state, pid("t", 1))?.type).toBe("quote");
});

// `apply` refuses a whole splice whose inserted ids do not ascend (`insert-ids-not-ascending`),
// its deletes included, so the fold must neither insert its markers nor apply its deletes.
test("a splice whose inserted ids do not ascend changes nothing in the index", () => {
  const start = twoBlocks();
  const unordered: Op = {
    op: "splice", deleteIds: [pid("t", 5)], livenessId: pid("t", 60),
    insert: { after: pid("t", 4), content: [marker(pid("t", 50), "heading"), marker(pid("t", 45), "quote")] },
  };
  const { state } = walk(start, [tx(meta, unordered)]);
  expect(effective(state, pid("t", 5))?.type).toBe("heading");
  expect(state.byMarker.has(serializePositionId(pid("t", 50)))).toBe(false);
});

// A claim anchored on a marker this doc has never held is indexed under a key with no run: it can
// neither name a block nor be counted as a child, and the oracle agrees because it builds the same
// shape from the mark log.
test("a claim on an unknown marker names no block", () => {
  const start = twoBlocks();
  const foreign = tx(meta, addMark(start, 0, 1, "blockType", pid("t", 80), "heading"));
  const stripped: Transaction = {
    meta: foreign.meta,
    ops: foreign.ops.map((op) => op.op === "mark"
      ? { ...op, markOp: { ...op.markOp, start: { ref: pid("zzz", 9), bias: "before" as const }, end: { ref: pid("zzz", 9), bias: "after" as const } } }
      : op),
  };
  const { state } = walk(start, [stripped]);
  const e = state.byMarker.get(serializePositionId(pid("zzz", 9)));
  expect(e?.run, "an unknown marker key holds claims but names no run").toBe(null);
  expect(effectiveOf(e!), "and so it has no effective block at all").toBe(null);
});

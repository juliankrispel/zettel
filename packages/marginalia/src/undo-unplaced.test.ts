// Task 9 (undo): `invert` of a filing, `invert` of a retirement (the RE-MINT), and Pin 2's
// scoped base-diff. Spec §5 / ADR 019 §5: a retirement inverts as a fresh re-add, never a
// resurrection.
//
// WHY THIS FILE LIVES IN marginalia, not packages/model (the brief allowed either and named
// this as the fallback): every clause G6 states is written in THREAD vocabulary — handle,
// replies, anchor span, resolved — which only `readThreads` can pronounce, and packages/model
// has no dependency on @zettel/marginalia (the arrow points the other way; adding one would
// invert the layering to host a test). The mechanism under test is still model-side.
//
// THE CARDINALITY UNIT, stated once because getting it wrong makes the gate decorative: an
// anchor is counted as a LIVE COMMENT-TYPE `add` MARK OP — live per `retiredSet`/`isLiveClaim`
// (ADR 019's name-based fold), not per `attributesAt`. That distinction IS the hazard: the
// naive both-layers inverse mints a second live add valued with the OLD handle, and
// `attributesAt` would hide it behind the pidCompare winner while `readThreads` still showed
// exactly one thread. Only the count sees it.
import { test, expect, beforeAll } from "vitest";
import {
  doc, marker, text, createAllocator, apply, tx, invert, serializePositionId,
  retiredSet, isLiveClaim, retireIsland, retireMark, addMark, attributesAt, defineIslandModel,
  type Doc, type MarkOp, type IslandRun, type Transaction, type Inverted,
} from "@zettel/model";
import { registerCommentIsland } from "@zettel/island-comment";
import {
  buildComment, buildReply, buildResolve, buildRetractThread, readThreads, COMMENT_MARK,
} from "./index.js";

beforeAll(() => registerCommentIsland());

// A tiny seeded doc: one paragraph block "hello world" (marker at position 0, text at
// positions 1..11) — the same seed unplaced-writers.test.ts uses.
const seed = (agent = "julian") => {
  const alloc = createAllocator(agent, 0);
  const ids = alloc.alloc(12); // 1 marker + 11 chars ("hello world")
  const base = doc(marker(ids[0]!, "paragraph"), text(ids[1]!, "hello world"));
  return { base, alloc };
};

// Assert the inverse is REAL before reading it: `Inverted` is a union, and reaching for `.tx`
// through a cast on a barrier would read `undefined` and pin nothing (mentions.test.ts's own
// note about this shape).
const inverseOf = (r: Inverted): Transaction => {
  expect(r.barrier).toBe(false);
  return (r as { barrier: false; tx: Transaction }).tx;
};

// EVERY live comment-type `add` claim in the doc — the cardinality unit named at the top.
const liveAnchors = (d: Doc): MarkOp[] => {
  const retired = retiredSet(d.markOps);
  return d.markOps.filter((op) => op.type === COMMENT_MARK && op.action === "add" && isLiveClaim(op, retired));
};
const liveAnchorsFor = (d: Doc, handle: string): MarkOp[] =>
  liveAnchors(d).filter((op) => String(op.value) === handle);

// A thread with two replies and a resolve, so the re-mint has a conversation AND a prop to carry.
const seedThread = () => {
  const { base, alloc } = seed();
  const { txn, handle } = buildComment(base, "julian", alloc, 1, 6);
  let d = apply(base, txn);
  d = apply(d, buildReply(d, "julian", alloc, handle, "first reply"));
  d = apply(d, buildReply(d, "julian", alloc, handle, "second reply"));
  d = apply(d, buildResolve(d, "julian", alloc, handle));
  return { d, handle, alloc };
};

test("invert(filing) is a retract: undo of a fresh unplaced filing leaves no live thread and a retired id", () => {
  const { base, alloc } = seed();
  const { txn, handle } = buildComment(base, "julian", alloc, 1, 6);
  const filed = apply(base, txn);
  expect(readThreads(filed).some((t) => t.handle === handle)).toBe(true);
  expect(attributesAt(filed, 1)[COMMENT_MARK]).toBe(handle);

  const inv = inverseOf(invert(txn, base, createAllocator("julian", 5000)));
  // POSITIVE control on the shape: undoing a filing is a RETIRE of that island by name, not a
  // splice and not an island op.
  const retires = inv.ops.filter((o) => o.op === "mark" && o.markOp.action === "remove" && o.markOp.target !== undefined);
  expect(retires).toHaveLength(1);
  expect(serializePositionId((retires[0] as { markOp: MarkOp }).markOp.target!)).toBe(handle);

  const undone = apply(filed, inv);
  expect(readThreads(undone).some((t) => t.handle === handle)).toBe(false);
  expect(retiredSet(undone.markOps).has(handle)).toBe(true);
  // The filing's anchor mark inverts through the base-diff, untouched by Task 9: the reading
  // over the commented range carries no comment value any more.
  expect(attributesAt(undone, 1)[COMMENT_MARK]).toBe(undefined);
});

test("G6: retract → undo → re-mint: NEW handle, SAME replies, SAME anchor span; EXACTLY ONE live comment mark, valued with the NEW handle", () => {
  const { d, handle, alloc } = seedThread();
  const before = readThreads(d).find((t) => t.handle === handle)!;
  expect(before.replies.map((r) => r.text)).toEqual(["first reply", "second reply"]);
  expect(before.resolved).toBe(true);
  expect(liveAnchors(d)).toHaveLength(1);

  const retract = buildRetractThread(d, "julian", alloc, handle);
  const retracted = apply(d, retract);
  expect(readThreads(retracted).some((t) => t.handle === handle)).toBe(false);
  expect(liveAnchors(retracted)).toHaveLength(0);

  const inv = inverseOf(invert(retract, d, createAllocator("julian", 6000)));
  const undone = apply(retracted, inv);

  const rows = readThreads(undone);
  expect(rows).toHaveLength(1); // one thread in the reading — the re-mint, not two lives
  const after = rows[0]!;
  expect(after.handle).not.toBe(handle);                                  // a SECOND LIFE: new handle
  expect(after.replies.map((r) => r.text)).toEqual(before.replies.map((r) => r.text));
  expect(after.anchor).toEqual(before.anchor);                            // same anchor span
  expect(after.anchorText).toBe(before.anchorText);
  expect(after.resolved).toBe(before.resolved);                           // props carried across

  // CARDINALITY (the §5 hazard) — COUNT, per handle, never first-match.
  expect(liveAnchors(undone)).toHaveLength(1);
  expect(liveAnchorsFor(undone, after.handle)).toHaveLength(1);
  expect(liveAnchorsFor(undone, handle)).toHaveLength(0);
  expect(attributesAt(undone, 1)[COMMENT_MARK]).toBe(after.handle);
});

test("G6: never a resurrection — the OLD handle stays out of the default reading and stays in retiredSet; redo retires the re-minted thread again", () => {
  const { d, handle, alloc } = seedThread();
  const retract = buildRetractThread(d, "julian", alloc, handle);
  const retracted = apply(d, retract);
  const undoTx = inverseOf(invert(retract, d, createAllocator("julian", 6000)));
  const undone = apply(retracted, undoTx);
  const newHandle = readThreads(undone)[0]!.handle;
  expect(newHandle).not.toBe(handle);

  // NEVER A RESURRECTION: the old id is retired forever (the grow-only set is never mutated),
  // absent from the default reading, and still visible under showDeleted.
  expect(retiredSet(undone.markOps).has(handle)).toBe(true);
  expect(readThreads(undone).some((t) => t.handle === handle)).toBe(false);
  expect(readThreads(undone, { showDeleted: true }).some((t) => t.handle === handle)).toBe(true);
  // The old island run itself is still in the doc's unplaced collection — retirement is a
  // READING, not a deletion — which is exactly why the reading, not the map, is the assertion.
  expect(undone.unplaced.has(handle)).toBe(true);

  // REDO: inverting the undo retires the RE-MINTED thread (the new id), leaving no live thread
  // and no live anchor — and it does NOT revive the old handle.
  const redo = inverseOf(invert(undoTx, retracted, createAllocator("julian", 7000)));
  const redone = apply(undone, redo);
  expect(retiredSet(redone.markOps).has(newHandle)).toBe(true);
  expect(readThreads(redone)).toHaveLength(0);
  // NAME THE UNIT. The re-minted ANCHOR goes the way every undone mark goes — the base-diff's
  // dominating KEY-form counter-op — which kills the value without retiring the add's name. So
  // the honest reading-level assertion is `attributesAt`, and the by-name count would be 1 for
  // a correct redo. What must still be zero by NAME is the old handle: no resurrection, ever.
  expect(attributesAt(redone, 1)[COMMENT_MARK]).toBe(undefined);
  expect(liveAnchorsFor(redone, handle)).toHaveLength(0);
});

test("a retire of an island whose type lacks reMint inverts as a graceful barrier (existing posture)", () => {
  const { base, alloc } = seed();
  // A type registered WITHOUT `reMint` (the whole point), plus a type never registered at all.
  defineIslandModel("no-remint-island", { applyChange: (island) => island, fieldTouches: {} });
  for (const islandType of ["no-remint-island", "never-registered-island"]) {
    const id = alloc.alloc(1)[0]!;
    const island: IslandRun = { kind: "island", id, islandType, props: {}, slots: {} };
    const filed = apply(base, tx({ origin: "test", agent: "julian" }, { op: "island-file", island }));
    expect(filed.unplaced.has(serializePositionId(id))).toBe(true);
    const retract = tx({ origin: "test", agent: "julian" }, retireIsland(id, alloc.alloc(1)[0]!));
    expect(invert(retract, filed, createAllocator("julian", 8000)).barrier).toBe(true);
  }
});

test("an id-form remove that names a MARK, not an island, still inverts through the base-diff untouched", () => {
  // The fall-through clause: `retireMark` (retire-then-add, questionMarkOps' shape) is an id-form
  // remove whose target is a mark op id, so the re-mint arm must not claim it — the ordinary
  // base-diff still restores the retired mark's value.
  const { base, alloc } = seed();
  const seeded = apply(base, tx({ origin: "test", agent: "julian" }, addMark(base, 1, 6, "status", alloc.alloc(1)[0]!, "open")));
  expect(attributesAt(seeded, 1)["status"]).toBe("open");

  const incumbent = seeded.markOps[0]!;
  const forward = tx(
    { origin: "test", agent: "julian" },
    retireMark(incumbent, alloc.alloc(1)[0]!),
    addMark(seeded, 1, 6, "status", alloc.alloc(1)[0]!, "answered"),
  );
  const applied = apply(seeded, forward);
  expect(attributesAt(applied, 1)["status"]).toBe("answered");

  const inv = inverseOf(invert(forward, seeded, createAllocator("julian", 9000)));
  expect(attributesAt(apply(applied, inv), 1)["status"]).toBe("open");
});

test("Pin 2's exclusion is scoped, not blanket: an unrelated mark in the SAME transaction still base-diffs back", () => {
  // The filter drops only ops the re-mint CLAIMED (the retire's own id, the anchor add it
  // re-adds). A retract transaction carrying an unrelated mark change must still have that
  // change inverted — otherwise "scoped" would be a word rather than a filter.
  const { d, handle, alloc } = seedThread();
  const retract = buildRetractThread(d, "julian", alloc, handle);
  const forward = tx(
    retract.meta,
    ...retract.ops,
    addMark(d, 1, 6, "bold", alloc.alloc(1)[0]!, true),
  );
  const applied = apply(d, forward);
  expect(attributesAt(applied, 1)["bold"]).toBe(true);

  const undone = apply(applied, inverseOf(invert(forward, d, createAllocator("julian", 9500))));
  expect(attributesAt(undone, 1)["bold"]).toBe(undefined);   // the unrelated mark WAS inverted
  const after = readThreads(undone);
  expect(after).toHaveLength(1);                              // ...and the re-mint still happened
  expect(liveAnchors(undone)).toHaveLength(1);
  expect(liveAnchorsFor(undone, after[0]!.handle)).toHaveLength(1);
});

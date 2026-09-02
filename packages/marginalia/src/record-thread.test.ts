import { test, expect, beforeAll } from "vitest";
import {
  doc, marker, text, createAllocator, apply, tx, anchorAt, serializePositionId, parsePositionId,
  retiredSet, isLiveClaim, positionCount, type Doc, type MarkOp, type Op,
} from "@zettel/model";
import { commentThreadIsland, registerCommentIsland } from "@zettel/island-comment";
import {
  buildComment, buildRecordThread, buildReply, buildRetractThread, readThreads, COMMENT_MARK,
} from "./index.js";

beforeAll(() => registerCommentIsland());

// One paragraph "hello world": marker at 0, text at 1..11 -- the seed unplaced-writers.test.ts uses.
const seed = (agent = "julian") => {
  const alloc = createAllocator(agent, 0);
  const ids = alloc.alloc(12);
  return { base: doc(marker(ids[0]!, "paragraph"), text(ids[1]!, "hello world")), alloc };
};

const liveAnchorsFor = (d: Doc, handle: string): MarkOp[] => {
  const retired = retiredSet(d.markOps);
  return d.markOps.filter((op) => op.type === COMMENT_MARK && op.action === "add" && String(op.value) === handle && isLiveClaim(op, retired));
};

test("G3: buildRecordThread files exactly one op, and buildComment on the same doc files two", () => {
  const { base, alloc } = seed();
  const rec = buildRecordThread(base, "julian", alloc);
  expect(rec.txn.ops.map((o) => o.op)).toEqual(["island-file"]);
  const filed = rec.txn.ops[0] as Extract<Op, { op: "island-file" }>;
  expect(filed.island.islandType).toBe("comment-thread");
  expect(filed.island.props).toEqual({ scope: "record" });
  expect(serializePositionId(filed.island.id)).toBe(rec.handle);
  expect(positionCount(filed.island.slots["body"]!)).toBe(0);
  // POSITIVE CONTROL in the same gate (unplaced §13 pin 4): the anchored filing still mints both.
  const anchored = buildComment(base, "julian", alloc, 1, 6);
  expect(anchored.txn.ops.map((o) => o.op)).toEqual(["island-file", "mark"]);
});

test("G4: scope is strict equality -- absent, record, and a hostile third value", () => {
  const { base, alloc } = seed();
  const plain = commentThreadIsland(alloc.alloc(1)[0]!, doc(), {});
  const record = commentThreadIsland(alloc.alloc(1)[0]!, doc(), { scope: "record" });
  const banana = commentThreadIsland(alloc.alloc(1)[0]!, doc(), { scope: "banana" as never });
  const d = apply(base, tx({ origin: "comment", agent: "julian" },
    { op: "island-file", island: plain }, { op: "island-file", island: record }, { op: "island-file", island: banana }));
  const rows = readThreads(d);
  const by = (id: typeof plain.id) => rows.find((t) => t.handle === serializePositionId(id))!;
  expect(by(plain.id).scope).toBe("anchored");
  expect(by(banana.id).scope).toBe("anchored");
  expect(by(record.id).scope).toBe("record");
  expect(by(record.id).anchor).toBeNull();
  expect(by(record.id).anchorText).toBe("");
  // property order: scope sits right after handle (the frozen-rows fixture depends on this)
  expect(Object.keys(by(record.id)).slice(0, 2)).toEqual(["handle", "scope"]);
});

test("G5: a forged anchor mark on a record-scoped handle is inert -- reading and retract alike", () => {
  const { base, alloc } = seed();
  const rec = buildRecordThread(base, "julian", alloc);
  let d = apply(base, rec.txn);
  const forged: MarkOp = {
    id: alloc.alloc(1)[0]!, type: COMMENT_MARK, action: "add",
    start: anchorAt(d, 1, "before"), end: anchorAt(d, 6, "after"), value: rec.handle,
  };
  d = apply(d, tx({ origin: "hostile", agent: "julian" }, { op: "mark", markOp: forged }));
  expect(liveAnchorsFor(d, rec.handle).length, "the forged claim is live in the log").toBe(1);
  const row = readThreads(d).find((t) => t.handle === rec.handle)!;
  expect(row.scope).toBe("record");
  expect(row.anchor).toBeNull();
  expect(row.anchorText).toBe("");
  const retract = buildRetractThread(d, "julian", alloc, rec.handle);
  expect(retract.ops.length, "one op: retireIsland; the forged mark is not the thread's to retire").toBe(1);
  expect((retract.ops[0] as Extract<Op, { op: "mark" }>).markOp.type).toBe("island-retire");
});

test("G6: retract is the unplaced no-anchor arm; a lower-sorting seat's retract lands", () => {
  const { base, alloc } = seed();
  const rec = buildRecordThread(base, "julian", alloc);
  let d = apply(base, rec.txn);
  d = apply(d, buildReply(d, "julian", alloc, rec.handle, "first"));
  const low = createAllocator("agent/low", 0); // "agent/low" < "julian"
  const retract = buildRetractThread(d, "agent/low", low, rec.handle);
  expect(retract.ops.length).toBe(1);
  const op = (retract.ops[0] as Extract<Op, { op: "mark" }>).markOp;
  expect(op.type).toBe("island-retire");
  expect(op.start.ref).toBe("doc-start");
  const after = apply(d, retract);
  expect(readThreads(after).some((t) => t.handle === rec.handle)).toBe(false);
  const shown = readThreads(after, { showDeleted: true }).find((t) => t.handle === rec.handle)!;
  expect(shown.deleted).toBe(true);
  expect(shown.deletedBy).toBe("agent/low");
  expect(shown.removedWithText).toBe(false);
  expect(shown.scope).toBe("record");
});

test("G7: record rows sort last, by handle, after anchored-unplaced rows sorted by anchor", () => {
  const { base, alloc } = seed();
  let d = base;
  const late = buildComment(d, "julian", alloc, 7, 11); d = apply(d, late.txn);   // "world"
  const recB = buildRecordThread(d, "julian", alloc); d = apply(d, recB.txn);
  const early = buildComment(d, "julian", alloc, 1, 6); d = apply(d, early.txn);  // "hello"
  const recA = buildRecordThread(d, "agent/a", createAllocator("agent/a", 0)); d = apply(d, recA.txn);
  const order = readThreads(d).map((t) => t.handle);
  // anchored by anchor.from, then record rows by pidCompare(handle): "agent/a" sorts before "julian"
  expect(order).toEqual([early.handle, late.handle, recA.handle, recB.handle]);
});

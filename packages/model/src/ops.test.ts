import { expect, test } from "vitest";
import { pid } from "./ids.js";
import { text, island, doc } from "./fixtures.js";
import { materialize, isDeleted } from "./doc.js";
import { applyOp, spliceAt } from "./ops.js";
import { anchorAt } from "./anchor.js";
import type { MarkChange } from "./ops.js";
import { addRow } from "./islands.js";
import type { Path } from "./islands.js";

test("insert splits a text run and preserves ids", () => {
  const d = doc(text(pid("a", 0), "ac"));
  const op = spliceAt(d, 1, 0, [text(pid("b", 0), "b")]);
  expect(materialize(applyOp(d, op))).toBe("abc");
});

test("delete removes exactly the targeted positions by id", () => {
  const d = doc(text(pid("a", 0), "abc"));
  const op = spliceAt(d, 1, 1); // delete 'b'
  expect(materialize(applyOp(d, op))).toBe("ac");
});

test("delete is idempotent for already-absent ids", () => {
  const d = doc(text(pid("a", 0), "ac"));
  const op: Parameters<typeof applyOp>[1] = { op: "splice", deleteIds: [pid("a", 9)] };
  expect(materialize(applyOp(d, op))).toBe("ac");
});

test("applyOp of a mark change appends to markOps and leaves runs untouched", () => {
  const d = doc(text(pid("a", 0), "abc"));
  const mark: MarkChange = {
    op: "mark",
    markOp: { id: pid("a", 3), type: "bold", action: "add", start: anchorAt(d, 0, "after"), end: anchorAt(d, 3, "before") },
  };
  const d2 = applyOp(d, mark);
  expect(d2.markOps).toHaveLength(1);
  expect(materialize(d2)).toBe("abc"); // runs unchanged
});

test("splice preserves existing markOps", () => {
  const base = doc(text(pid("a", 0), "abc"));
  const withMark = applyOp(base, {
    op: "mark",
    markOp: { id: pid("a", 3), type: "bold", action: "add", start: anchorAt(base, 0, "after"), end: anchorAt(base, 3, "before") },
  });
  const d2 = applyOp(withMark, spliceAt(withMark, 1, 0, [text(pid("b", 0), "X")]));
  expect(d2.markOps).toHaveLength(1);
  expect(materialize(d2)).toBe("aXbc");
});

test("delete marks positions dead (retained as tombstones), not removed", () => {
  const d = doc(text(pid("a", 0), "abc"));
  const d2 = applyOp(d, spliceAt(d, 1, 1)); // delete 'b'
  expect(materialize(d2)).toBe("ac");
  expect(isDeleted(d2, pid("a", 1))).toBe(true);  // 'b' retained as tombstone
});

test("insert after a deleted anchor lands exactly at the tombstone", () => {
  const base = doc(text(pid("b", 0), "B"), text(pid("a", 0), "A"));
  const deleted = applyOp(base, spliceAt(base, 0, 1)); // tombstone b:0
  const op = { op: "splice" as const, deleteIds: [], insert: { after: pid("b", 0), content: [text(pid("y", 0), "Y")] } };
  expect(materialize(applyOp(deleted, op))).toBe("YA"); // Y goes where B was, before A
});

// M2 pre-task: the island/path rebuild sites in applyOp reconstruct the outer store via
// arrayStore([...doc.store.runs()]), which (without an explicit version) defaults to 0. That
// resets a version that had already advanced past 0 via ordinary splices, so a later op could
// collide with a prior real version under M2's (chunkId, version) memo cache and serve a stale
// segment. Version must be strictly monotonic across every op kind, not just splices.
test("island op (no path) keeps store version monotonic (no reset to 0)", () => {
  const base = doc(text(pid("a", 0), "x"), island(pid("a", 1), "table", { rowIds: [pid("r", 0)], colIds: [pid("c", 0)] }), text(pid("a", 2), "y"));
  // advance the outer store's version past 0 via ordinary splices before touching the island
  const advanced = applyOp(applyOp(base, spliceAt(base, 0, 0, [text(pid("b", 0), "Z")])), spliceAt(base, 0, 0, [text(pid("b", 1), "W")]));
  const v0 = [...advanced.store.chunks()][0]!.version;
  expect(v0).toBeGreaterThan(0);
  const after = applyOp(advanced, addRow(pid("a", 1), pid("r", 1), pid("r", 0)));
  const v1 = [...after.store.chunks()][0]!.version;
  expect(v1).toBeGreaterThan(v0); // currently resets to 0 -> FAIL
});

test("path-scoped op keeps the OUTER store version monotonic (no reset to 0)", () => {
  const inner = doc(text(pid("s", 0), "abc"));
  const base = doc(text(pid("a", 0), "x"), island(pid("a", 1), "figure", {}, { body: inner }));
  const advanced = applyOp(applyOp(base, spliceAt(base, 0, 0, [text(pid("b", 0), "Z")])), spliceAt(base, 0, 0, [text(pid("b", 1), "W")]));
  const v0 = [...advanced.store.chunks()][0]!.version;
  expect(v0).toBeGreaterThan(0);
  const path: Path = [{ islandId: pid("a", 1), slotId: "body" }];
  const op = { ...spliceAt(inner, 1, 0, [text(pid("c", 0), "Q")]), path };
  const after = applyOp(advanced, op);
  const v1 = [...after.store.chunks()][0]!.version;
  expect(v1).toBeGreaterThan(v0); // currently resets to 0 -> FAIL
});

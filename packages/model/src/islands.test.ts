import { expect, test } from "vitest";
import { pid } from "./ids.js";
import { text, island, doc } from "./fixtures.js";
import { materialize } from "./doc.js";
import { applyOp, spliceAt } from "./ops.js";
import type { Path } from "./islands.js";
import type { Doc } from "./doc.js";
import type { IslandRun } from "./runs.js";
import { allRuns, liveBlockIds } from "./whole-record.js";
import { serialize } from "./serialize.js";
import { tableIsland, addRow, removeRow, removeColumn, cellKey } from "@zettel/test-islands";
import { tx, apply } from "./transaction.js";

test("splice inserts around an island without disturbing it", () => {
  const d = doc(text(pid("a", 0), "x"), island(pid("a", 1), "figure"), text(pid("a", 2), "y"));
  const d2 = applyOp(d, spliceAt(d, 1, 0, [text(pid("b", 3), "Z")])); // insert before island
  expect(materialize(d2)).toBe("xZ￼y");
  expect([...d2.store.runs()].some((r) => r.kind === "island")).toBe(true);
});

const withSlot = () => {
  const inner = doc(text(pid("s", 0), "abc"));
  return doc(text(pid("a", 0), "x"), island(pid("a", 1), "figure", {}, { body: inner }));
};

test("a path-scoped splice edits inside a slot, not the parent", () => {
  const d = withSlot();
  const path: Path = [{ islandId: pid("a", 1), slotId: "body" }];
  const op = { ...spliceAt(([...d.store.runs()][1] as any).slots.body, 1, 0, [text(pid("b", 3), "Z")]), path };
  const d2 = applyOp(d, op);
  const body = ([...d2.store.runs()][1] as any).slots.body;
  expect(materialize(body)).toBe("aZbc");
  expect(materialize(d2)).toBe("x￼"); // parent unchanged
});

test("an op whose island was deleted is a no-op", () => {
  const d = withSlot();
  const path: Path = [{ islandId: pid("z", 9), slotId: "body" }]; // no such island
  const op = { ...spliceAt(doc(text(pid("s", 0), "abc")), 0, 0, [text(pid("b", 0), "Z")]), path };
  expect(applyOp(d, op)).toEqual(d); // dropped
});

const meta = (a: string) => ({ origin: a, peer: a });
const bodyOf = (d: any) => materialize(([...d.store.runs()].find((r: any) => r.kind === "island")).slots.body);

test("concurrent edits in the SAME slot converge", () => {
  const base = doc(island(pid("a", 0), "figure", {}, { body: doc(text(pid("s", 0), "abcd")) }));
  const p = [{ islandId: pid("a", 0), slotId: "body" }];
  const slot = ([...base.store.runs()][0] as any).slots.body;
  const t1 = tx(meta("a"), { ...spliceAt(slot, 0, 0, [text(pid("a", 1), "X")]), path: p });
  const t2 = tx(meta("b"), { ...spliceAt(slot, 4, 0, [text(pid("b", 1), "Y")]), path: p });
  const left = apply(apply(base, t1), t2);
  const right = apply(apply(base, t2), t1);
  expect(bodyOf(left)).toBe(bodyOf(right));
  expect(bodyOf(left)).toBe("XabcdY");
});

test("edits in DIFFERENT slots converge and don't interfere", () => {
  const base = doc(island(pid("a", 0), "cols", {}, { l: doc(text(pid("l", 0), "L")), r: doc(text(pid("r", 0), "R")) }));
  const t1 = tx(meta("a"), { ...spliceAt(doc(text(pid("l", 0), "L")), 1, 0, [text(pid("a", 1), "1")]), path: [{ islandId: pid("a", 0), slotId: "l" }] });
  const t2 = tx(meta("b"), { ...spliceAt(doc(text(pid("r", 0), "R")), 1, 0, [text(pid("b", 1), "2")]), path: [{ islandId: pid("a", 0), slotId: "r" }] });
  const left = apply(apply(base, t1), t2);
  const right = apply(apply(base, t2), t1);
  const slots = (d: any) => { const s = ([...d.store.runs()][0] as any).slots; return [materialize(s.l), materialize(s.r)]; };
  expect(slots(left)).toEqual(slots(right));
  expect(slots(left)).toEqual(["L1", "R2"]);
});

const axisOf = (d: Doc, slotId: string): string[] =>
  liveBlockIds((allRuns(d)[0] as IslandRun).slots[slotId]!).map((p) => `${p.peer}${p.counter}`);

test("concurrent add-row + delete-column converge (acid test)", () => {
  const base = doc(tableIsland(pid("t", 0), [pid("r", 0)], [pid("c", 0), pid("c", 1)], {
    [cellKey(pid("r", 0), pid("c", 0))]: doc(text(pid("x", 0), "A")),
    [cellKey(pid("r", 0), pid("c", 1))]: doc(text(pid("x", 1), "B")),
  }));
  const t1 = tx(meta("a"), addRow(pid("t", 0), pid("r", 1), pid("r", 0)));           // add row r1 after r0
  const t2 = tx(meta("b"), removeColumn(pid("t", 0), pid("c", 1), pid("b", 1)));     // delete col c1
  const left = apply(apply(base, t1), t2);
  const right = apply(apply(base, t2), t1);
  const grid = (d: Doc) => ({ rows: axisOf(d, "rows"), cols: axisOf(d, "columns") });
  expect(grid(left)).toEqual(grid(right));
  expect(grid(left)).toEqual({ rows: ["r0", "r1"], cols: ["c0"] }); // 2 rows x 1 col
});

// Slice 5 regression: removeRow(middle) concurrent with addRow-after-that-middle diverged before
// the removed row was kept as a tombstone the insert could still anchor to.
test("regression: concurrent remove-row(middle) + add-row-after-it converge", () => {
  const base = doc(tableIsland(pid("t", 0), [pid("a", 0), pid("m", 0), pid("n", 0)], [pid("c", 0)], {}));
  const t1 = tx(meta("x"), removeRow(pid("t", 0), pid("m", 0), pid("x", 1)));
  const t2 = tx(meta("y"), addRow(pid("t", 0), pid("z", 0), pid("m", 0)));
  const L = apply(apply(base, t1), t2), R = apply(apply(base, t2), t1);
  expect(serialize(L)).toBe(serialize(R));
  expect(axisOf(L, "rows")).toEqual(["a0", "z0", "n0"]); // m tombstoned, z inserted after m's retained slot (z<n)
});

test("regression: concurrent remove of different rows converges", () => {
  const base = doc(tableIsland(pid("t", 0), [pid("a", 0), pid("m", 0), pid("n", 0)], [pid("c", 0)], {}));
  const t1 = tx(meta("x"), removeRow(pid("t", 0), pid("a", 0), pid("x", 1)));
  const t2 = tx(meta("y"), removeRow(pid("t", 0), pid("n", 0), pid("y", 1)));
  const L = apply(apply(base, t1), t2), R = apply(apply(base, t2), t1);
  expect(serialize(L)).toBe(serialize(R));
  expect(axisOf(L, "rows")).toEqual(["m0"]); // a:0,n:0 removed -> only m:0 live
});

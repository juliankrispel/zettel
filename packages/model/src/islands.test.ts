import { expect, test } from "vitest";
import { pid } from "./ids.js";
import { text, island, doc } from "./fixtures.js";
import { materialize } from "./doc.js";
import { applyOp, spliceAt } from "./ops.js";
import type { Path } from "./islands.js";
import { tableIsland, addRow, removeRow, removeColumn, registerBuiltinIslandsForTest, cellAt, cellKey, tableCells, liveRowIds, liveColIds } from "@zettel/test-islands";

registerBuiltinIslandsForTest();
import { tx, apply } from "./transaction.js";
import { rebase } from "./rebase.js";

test("splice inserts around an island without disturbing it", () => {
  const d = doc(text(pid("a", 0), "x"), island(pid("a", 1), "figure"), text(pid("a", 2), "y"));
  const d2 = applyOp(d, spliceAt(d, 1, 0, [text(pid("b", 0), "Z")])); // insert before island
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
  const op = { ...spliceAt(([...d.store.runs()][1] as any).slots.body, 1, 0, [text(pid("b", 0), "Z")]), path };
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

const meta = (a: string) => ({ origin: a, agent: a });
const bodyOf = (d: any) => materialize(([...d.store.runs()].find((r: any) => r.kind === "island")).slots.body);

test("concurrent edits in the SAME slot converge", () => {
  const base = doc(island(pid("a", 0), "figure", {}, { body: doc(text(pid("s", 0), "abcd")) }));
  const p = [{ islandId: pid("a", 0), slotId: "body" }];
  const slot = ([...base.store.runs()][0] as any).slots.body;
  const t1 = tx(meta("a"), { ...spliceAt(slot, 0, 0, [text(pid("a", 1), "X")]), path: p });
  const t2 = tx(meta("b"), { ...spliceAt(slot, 4, 0, [text(pid("b", 1), "Y")]), path: p });
  const left = apply(apply(base, t1), rebase(t2, t1));
  const right = apply(apply(base, t2), rebase(t1, t2));
  expect(bodyOf(left)).toBe(bodyOf(right));
  expect(bodyOf(left)).toBe("XabcdY");
});

test("edits in DIFFERENT slots converge and don't interfere", () => {
  const base = doc(island(pid("a", 0), "cols", {}, { l: doc(text(pid("l", 0), "L")), r: doc(text(pid("r", 0), "R")) }));
  const t1 = tx(meta("a"), { ...spliceAt(doc(text(pid("l", 0), "L")), 1, 0, [text(pid("a", 1), "1")]), path: [{ islandId: pid("a", 0), slotId: "l" }] });
  const t2 = tx(meta("b"), { ...spliceAt(doc(text(pid("r", 0), "R")), 1, 0, [text(pid("b", 1), "2")]), path: [{ islandId: pid("a", 0), slotId: "r" }] });
  const left = apply(apply(base, t1), rebase(t2, t1));
  const right = apply(apply(base, t2), rebase(t1, t2));
  const slots = (d: any) => { const s = ([...d.store.runs()][0] as any).slots; return [materialize(s.l), materialize(s.r)]; };
  expect(slots(left)).toEqual(slots(right));
  expect(slots(left)).toEqual(["L1", "R2"]);
});

test("table island exposes reachable cells over rowIds x colIds", () => {
  const t = tableIsland(pid("t", 0), [pid("r", 0)], [pid("c", 0), pid("c", 1)], {
    [cellKey(pid("r", 0), pid("c", 0))]: doc(text(pid("x", 0), "A")),
  });
  expect(materialize(cellAt(t, pid("r", 0), pid("c", 0)))).toBe("A");
  expect(materialize(cellAt(t, pid("r", 0), pid("c", 1)))).toBe(""); // absent -> empty
  expect(tableCells(t)).toHaveLength(2); // 1 row x 2 cols
});

test("concurrent add-row + delete-column converge (acid test)", () => {
  const base = doc(tableIsland(pid("t", 0), [pid("r", 0)], [pid("c", 0), pid("c", 1)], {
    [cellKey(pid("r", 0), pid("c", 0))]: doc(text(pid("x", 0), "A")),
    [cellKey(pid("r", 0), pid("c", 1))]: doc(text(pid("x", 1), "B")),
  }));
  const t1 = tx(meta("a"), addRow(pid("t", 0), pid("r", 1), pid("r", 0)));           // add row r1 after r0
  const t2 = tx(meta("b"), removeColumn(pid("t", 0), pid("c", 1), pid("b", 1)));     // delete col c1
  const left = apply(apply(base, t1), rebase(t2, t1));
  const right = apply(apply(base, t2), rebase(t1, t2));
  const grid = (d: any) => {
    const isl = [...d.store.runs()][0];
    return { rows: liveRowIds(isl).map((p) => p.counter), cols: liveColIds(isl).map((p) => p.counter), cells: tableCells(isl).length };
  };
  expect(grid(left)).toEqual(grid(right));
  expect(grid(left)).toEqual({ rows: [0, 1], cols: [0], cells: 2 }); // 2 rows x 1 col
});

// Slice 5 regression: id-list cross-agent re-anchoring (mirror of the sequence tombstone fix).
// removeRow(middle) concurrent with addRow-after-that-middle diverged before id-list tombstones.
test("regression: concurrent remove-row(middle) + add-row-after-it converge", () => {
  const base = doc(tableIsland(pid("t", 0), [pid("a", 0), pid("m", 0), pid("n", 0)], [pid("c", 0)], {}));
  const t1 = tx(meta("x"), removeRow(pid("t", 0), pid("m", 0), pid("x", 1)));
  const t2 = tx(meta("y"), addRow(pid("t", 0), pid("z", 0), pid("m", 0)));
  const full = (d: any) => ([...d.store.runs()][0].props.rowIds as any[]).map((p) => `${p.agent}${p.counter}`).join(",");
  const live = (d: any) => liveRowIds([...d.store.runs()][0]).map((p) => `${p.agent}${p.counter}`).join(",");
  const L = apply(apply(base, t1), rebase(t2, t1)), R = apply(apply(base, t2), rebase(t1, t2));
  expect(full(L)).toBe(full(R));
  expect(live(L)).toBe(live(R));
  expect(live(L)).toBe("a0,z0,n0"); // m tombstoned, z inserted after m's retained slot (z<n)
});

// Slice 5 regression (ADR 016 update): two agents removing DIFFERENT rows write DIFFERENT keys
// into the rowLiveness register, so both entries survive regardless of delivery order (object
// key order carries no meaning — canonicalJson sorts keys on serialize, and equality here is
// structural) -- the axis-register analogue of the old "dead-set converges" regression.
test("regression: concurrent remove of different rows converges the liveness register", () => {
  const base = doc(tableIsland(pid("t", 0), [pid("a", 0), pid("m", 0), pid("n", 0)], [pid("c", 0)], {}));
  const t1 = tx(meta("x"), removeRow(pid("t", 0), pid("a", 0), pid("x", 1)));
  const t2 = tx(meta("y"), removeRow(pid("t", 0), pid("n", 0), pid("y", 1)));
  const reg = (d: any) => [...d.store.runs()][0].props.rowLiveness;
  const L = apply(apply(base, t1), rebase(t2, t1)), R = apply(apply(base, t2), rebase(t1, t2));
  expect(reg(L)).toEqual(reg(R)); // structural equality -> object key insertion order doesn't matter
  expect(liveRowIds([...L.store.runs()][0] as any).map((p) => `${p.agent}${p.counter}`)).toEqual(["m0"]); // a:0,n:0 removed -> only m:0 live
});

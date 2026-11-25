import { test, expect } from "vitest";
import { pid, createAllocator } from "./ids.js";
import { doc, text } from "./fixtures.js";
import { tx, apply, invert, type Transaction } from "./transaction.js";
import { attributesAt, addMark } from "./marks.js";
import { spliceAt } from "./ops.js";
import { type Doc, positionCount } from "./doc.js";
import { docAtPath, type Path } from "./islands.js";
import type { IslandRun } from "./runs.js";
import { emptyHistory, commit, undo, redo } from "./history.js";
import { tableIsland, cellKey } from "@zettel/test-islands";

// Effective-marks + live-atoms dump (live-only: undo-of-insert leaves an in-place tombstone,
// so `restored` legitimately carries more dead atoms than `before`).
const dump = (d: Doc): string => {
  const atoms: string[] = [];
  for (const r of d.store.runs()) {
    if (r.deleted || r.kind !== "text") continue;
    for (let i = 0; i < r.text.length; i++) atoms.push(`${r.startId.agent}:${r.startId.counter + i}:${r.text[i]}`);
  }
  const n = positionCount(d);
  const attrs: string[] = [];
  for (let o = 0; o < n; o++) attrs.push(JSON.stringify(attributesAt(d, o)));
  return `[${atoms.join(",")}][${attrs.join(",")}]`;
};

// Build the reproduced burst: mark bold@[1,2), insert 'B'@0, delete@3, mark bold@[2,3) (redundant).
const buildBurst = (before: Doc): Transaction => {
  let p = before;
  const ops = [] as Parameters<typeof tx>[1][];
  const step = (op: Parameters<typeof tx>[1]) => { ops.push(op); p = apply(p, tx({ origin: "op", agent: "z" }, op)); };
  step(addMark(p, 1, 2, "bold", pid("z", 0), true));
  step(spliceAt(p, 0, 0, [text(pid("z", 1), "B")], undefined, undefined));
  step(spliceAt(p, 3, 1, undefined, undefined, undefined, pid("z", 2)));
  step(addMark(p, 2, 3, "bold", pid("z", 3), true));
  return tx({ origin: "burst", agent: "z" }, ...ops);
};

const roundTrips = (before: Doc, alloc?: ReturnType<typeof createAllocator>): boolean => {
  const t = buildBurst(before);
  const after = apply(before, t);
  const inv = invert(t, before, alloc);
  if (inv.barrier !== false) throw new Error("burst reported as barrier");
  return dump(apply(after, inv.tx)) === dump(before);
};

test("REGRESSION: multi-mark + delete + revive round-trips (shared session allocator)", () => {
  const before = doc(text(pid("b", 0), "world"));
  expect(roundTrips(before, createAllocator("z", 1000))).toBe(true);
});

test("REGRESSION: multi-mark + delete + revive round-trips (allocator-less fallback)", () => {
  const before = doc(text(pid("b", 0), "world"));
  expect(roundTrips(before, undefined)).toBe(true);
});

// ---------------------------------------------------------------------------------------
// PIN 2: island-cell per-slot base-diff seam. A PATH-SCOPED multi-mark burst inside a table
// cell must round-trip, with invert()'s base-diff computed against the SLOT's own base doc
// (not the outer table doc). This is the fixed, deterministic pin of the general claim proven
// by packages/fuzz/src/path-invert-differential.test.ts's property — same seed/CELL_PATHS
// shape, one concrete repro, fast and readable. It is also the SEAM the next slice (lifting
// the island-op undo barrier) builds directly on top of.
// ---------------------------------------------------------------------------------------

const ROW = pid("r", 0), COL0 = pid("c", 0), COL1 = pid("c", 1), TABLE = pid("t", 0);
const CELL0_PATH: Path = [{ islandId: TABLE, slotId: cellKey(ROW, COL0) }];

// 1-row x 2-col table; each cell pre-seeded with text under its own agent (ids never clash
// across cells). Only cell (ROW, COL0) is touched by the burst below — cell (ROW, COL1) is
// carried along purely so the multi-slot dump can catch a mis-targeted op leaking sideways.
const seedTable = (): Doc =>
  doc(tableIsland(TABLE, [ROW], [COL0, COL1], {
    [cellKey(ROW, COL0)]: doc(text(pid("a", 0), "hello")),
    [cellKey(ROW, COL1)]: doc(text(pid("b", 0), "world")),
  }));

// Multi-slot dump: reads EVERY cell's live atoms + effective marks (via the top-level `dump`
// above, reused per-slot doc), not just the cell the burst targets.
const dumpTable = (d: Doc): string => {
  const island = [...d.store.runs()].find((r): r is IslandRun => r.kind === "island");
  if (!island) throw new Error("dumpTable: no island run found in doc");
  return Object.entries(island.slots)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([slotId, slot]) => `${slotId}[${dump(slot)}]`)
    .join("|");
};

// Fixed deterministic burst, entirely PATH-SCOPED to cell (ROW, COL0): mark bold@[1,2), then
// delete@2, then a REDUNDANT re-assertion of mark bold@[1,2) — same interleaving as the
// top-level buildBurst above, but every op carries CELL0_PATH so invert()'s diff is computed
// against the cell's own slot doc.
const buildCellBurst = (before: Doc): Transaction => {
  let p = before;
  const ops = [] as Parameters<typeof tx>[1][];
  const step = (op: Parameters<typeof tx>[1]) => { ops.push(op); p = apply(p, tx({ origin: "op", agent: "z" }, op)); };
  const cell = () => docAtPath(p, CELL0_PATH);
  step(addMark(cell(), 1, 2, "bold", pid("z", 0), true, CELL0_PATH));
  step(spliceAt(cell(), 2, 1, undefined, undefined, CELL0_PATH, pid("z", 1)));
  step(addMark(cell(), 1, 2, "bold", pid("z", 2), true, CELL0_PATH));
  return tx({ origin: "burst", agent: "z" }, ...ops);
};

test("REGRESSION: path-scoped multi-mark burst inside a table cell round-trips (per-slot base-diff)", () => {
  const before = seedTable();
  const t = buildCellBurst(before);
  const after = apply(before, t);
  const inv = invert(t, before, createAllocator("z", 1000));
  if (inv.barrier !== false) throw new Error("cell-scoped burst reported as barrier");
  expect(dumpTable(apply(after, inv.tx))).toBe(dumpTable(before));
});

// ---------------------------------------------------------------------------------------
// PIN 3: undo -> redo -> undo exactness, driven through the real History API. `redo` inverts
// the undo entry against ITS OWN stored base one level up, so the doc must come back byte-for-
// byte identical on both passes through the cycle, and `redo` must exactly reproduce
// apply(d0, t) rather than some merely-equivalent reading.
// ---------------------------------------------------------------------------------------

test("PIN 3: undo -> redo -> undo is exact across the cycle (multi-mark burst via History)", () => {
  const d0 = doc(text(pid("b", 0), "world"));
  const t = buildBurst(d0);
  const afterEdit = apply(d0, t);
  const h = commit(emptyHistory("z"), t, d0);

  const u1 = undo(h, afterEdit, createAllocator("z", 5000), 0);
  const r1 = redo(u1.history, u1.doc, createAllocator("z", 6000), 0);
  const u2 = undo(r1.history, r1.doc, createAllocator("z", 7000), 0);

  expect(dump(u1.doc)).toBe(dump(d0));
  expect(dump(r1.doc)).toBe(dump(afterEdit));
  expect(dump(u2.doc)).toBe(dump(u1.doc));
});

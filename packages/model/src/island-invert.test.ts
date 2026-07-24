import { expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { pid } from "./ids.js";
import { doc } from "./fixtures.js";
import { tx, apply, invert } from "./transaction.js";
import { registerBuiltinIslandsForTest, tableIsland, removeRow, isRowDead } from "@zettel/test-islands";
import type { IslandRun } from "./runs.js";

registerBuiltinIslandsForTest();

const findTable = (d: ReturnType<typeof doc>): IslandRun => {
  const isl = [...d.store.runs()].find((r): r is IslandRun => r.kind === "island" && r.islandType === "table");
  if (!isl) throw new Error("no table island found");
  return isl;
};

const ISLAND = pid("t", 0);
const ROW = pid("row", 0);

// ADR 016 / island-op-undo-barrier: a transaction touching a registered island type whose
// facet supplies `invertChange` is no longer an unconditional barrier.

test("a transaction with a single removeRow is no longer a barrier", () => {
  const d = doc(tableIsland(ISLAND, [ROW], []));
  const t = tx({ origin: "test", agent: "a" }, removeRow(ISLAND, ROW, pid("a", 1)));
  const inv = invert(t, d);
  expect(inv.barrier).toBe(false);
});

test("removeRow -> invert -> apply restores the island's liveness to before", () => {
  const before = doc(tableIsland(ISLAND, [ROW], []));
  expect(isRowDead(findTable(before), ROW)).toBe(false);

  const t = tx({ origin: "test", agent: "a" }, removeRow(ISLAND, ROW, pid("a", 1)));
  const after = apply(before, t);
  expect(isRowDead(findTable(after), ROW)).toBe(true);

  const inv = invert(t, before);
  if (inv.barrier) throw new Error("unexpected barrier");
  const restored = apply(after, inv.tx);
  expect(isRowDead(findTable(restored), ROW)).toBe(false); // liveness restored to before's verdict
});

// A redundant remove (the row is ALREADY dead when the op is applied) must invert to a
// no-visible-change restore: base-diff reads `island`'s (the pre-op) OWN verdict for the
// row, which is already `deleted: true`, so the inverse re-asserts dead — not a spurious
// revive. Exercises invertTableChange's base-diff behavior (as opposed to a naive
// "remove always inverts to revive" telescoping rule, which would get this wrong).
test("a redundant remove (already dead) inverts to a no-visible-change restore", () => {
  const base = doc(tableIsland(ISLAND, [ROW], []));
  const firstRemove = tx({ origin: "test", agent: "a" }, removeRow(ISLAND, ROW, pid("a", 1)));
  const before = apply(base, firstRemove); // row already dead going into the redundant remove
  expect(isRowDead(findTable(before), ROW)).toBe(true);

  const redundant = tx({ origin: "test", agent: "a" }, removeRow(ISLAND, ROW, pid("a", 2)));
  const after = apply(before, redundant);
  expect(isRowDead(findTable(after), ROW)).toBe(true);

  const inv = invert(redundant, before);
  if (inv.barrier) throw new Error("unexpected barrier");
  const restored = apply(after, inv.tx);
  expect(isRowDead(findTable(restored), ROW)).toBe(true); // still dead — before's own verdict, not flipped live
});

// Grep-gate (pin 7): transaction.ts's island-op dispatch is purely
// `getIslandModel(type).invertChange` — no per-island-type branch, so its source must
// name NO island TYPE string literal (table/comment-thread/figure are the three built-in
// types in this tree; any future type must not appear here either).
test("grep-gate: transaction.ts contains no island TYPE literal — dispatch stays type-agnostic", () => {
  const src = readFileSync(new URL("./transaction.ts", import.meta.url), "utf8");
  for (const islandType of ["table", "comment-thread", "figure"]) {
    expect(src.includes(`"${islandType}"`), `transaction.ts must not name island type "${islandType}"`).toBe(false);
  }
});

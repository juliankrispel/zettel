import { expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { pid } from "./ids.js";
import { doc } from "./fixtures.js";
import { offsetOf, type Doc } from "./doc.js";
import { attributesAt } from "./marks.js";
import { tx, apply, invert } from "./transaction.js";
import { tableIsland, probeIsland, setFlag, cellKey, testSchema } from "@zettel/test-islands";
import type { IslandRun } from "./runs.js";
import type { Path } from "./islands.js";
import type { PositionId } from "./ids.js";

// The probe's flag as the model reads it: the winning `flag` mark on the probe's position.
const flagIn = (d: Doc, probe: PositionId): unknown => attributesAt(d, offsetOf(d, probe)!)["flag"];

const ISLAND = pid("t", 0);

// A redundant write (the flag is ALREADY set when the op is applied) must invert to a
// no-visible-change restore: base-diff reads the pre-op value, which is already `true`, so the
// inverse re-asserts it — not a flip to false or a removal.
test("a redundant write inverts to a no-visible-change restore", () => {
  const base = doc(probeIsland(ISLAND, doc()));
  const before = apply(base, tx({ origin: "test", peer: "a" }, setFlag(ISLAND, pid("a", 1), true)));
  expect(flagIn(before, ISLAND)).toBe(true);

  const redundant = tx({ origin: "test", peer: "a" }, setFlag(ISLAND, pid("a", 2), true));
  const after = apply(before, redundant);
  expect(flagIn(after, ISLAND)).toBe(true);

  const inv = invert(redundant, before, undefined, testSchema);
  expect(flagIn(apply(after, inv), ISLAND)).toBe(true); // still set — before's own value, not flipped
});

// An attribute of a nested island — one living inside another island's cell slot — inverts along
// its path: the inverse is scoped to the cell, and the nested island's flag round-trips.
test("an attribute of a nested island inside a cell slot inverts along its path and round-trips", () => {
  const OUTER = pid("outer", 0);
  const OUTER_ROW = pid("orow", 0);
  const OUTER_COL = pid("ocol", 0);
  const NESTED = pid("nested", 0);
  const slotId = cellKey(OUTER_ROW, OUTER_COL);
  const path: Path = [{ islandId: OUTER, slotId }];

  const nestedFlag = (d: Doc): unknown => {
    const outer = [...d.store.runs()].find((r): r is IslandRun => r.kind === "island" && r.islandType === "table");
    if (!outer) throw new Error("no outer table island found");
    const cell = outer.slots[slotId];
    if (!cell) throw new Error("no cell slot found");
    return flagIn(cell, NESTED);
  };

  const before = doc(tableIsland(OUTER, [OUTER_ROW], [OUTER_COL], { [slotId]: doc(probeIsland(NESTED, doc())) }));
  expect(nestedFlag(before)).toBeUndefined();

  const t = tx({ origin: "test", peer: "a" }, { ...setFlag(NESTED, pid("a", 1), true), path });
  const after = apply(before, t);
  expect(nestedFlag(after)).toBe(true);

  const inv = invert(t, before, undefined, testSchema);
  expect(inv.ops.length).toBeGreaterThan(0);
  for (const op of inv.ops) expect(op.path).toEqual(path); // inverse stays scoped to the nested island's path

  expect(nestedFlag(apply(after, inv))).toBeUndefined(); // nested island's flag round-trips to before
});

// Grep-gate (pin 7): `invert` knows no island type, so transaction.ts's source must name NO island
// TYPE string literal (table/figure/file and the test probe are the island types in this tree;
// any future type must not appear here either).
test("grep-gate: transaction.ts contains no island TYPE literal — dispatch stays type-agnostic", () => {
  const src = readFileSync(new URL("./transaction.ts", import.meta.url), "utf8");
  for (const islandType of ["table", "figure", "file", "test-probe"]) {
    expect(src.includes(`"${islandType}"`), `transaction.ts must not name island type "${islandType}"`).toBe(false);
  }
});

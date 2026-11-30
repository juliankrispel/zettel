import { expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { pid } from "./ids.js";
import { doc } from "./fixtures.js";
import { tx, apply, invert } from "./transaction.js";
import { registerBuiltinIslandsForTest, tableIsland, probeIsland, setFlag, cellKey, PROBE_TYPE, type ProbeProps } from "@zettel/test-islands";
import type { IslandRun } from "./runs.js";
import type { Doc } from "./doc.js";
import type { Path } from "./islands.js";

registerBuiltinIslandsForTest();

const flagIn = (d: Doc): boolean | undefined => {
  const isl = [...d.store.runs()].find((r): r is IslandRun => r.kind === "island" && r.islandType === PROBE_TYPE);
  if (!isl) throw new Error("no probe island found");
  return (isl.props as ProbeProps).flag;
};

const ISLAND = pid("t", 0);

// island-op-undo-barrier: a transaction touching a registered island type whose
// facet supplies `invertChange` is no longer an unconditional barrier.

test("a transaction with a single setFlag is no longer a barrier", () => {
  const d = doc(probeIsland(ISLAND, doc()));
  const t = tx({ origin: "test", peer: "a" }, setFlag(ISLAND, pid("a", 1), true));
  const inv = invert(t, d);
  expect(inv.barrier).toBe(false);
});

test("setFlag -> invert -> apply restores the island's flag to before", () => {
  const before = doc(probeIsland(ISLAND, doc()));
  expect(flagIn(before)).toBeUndefined();

  const t = tx({ origin: "test", peer: "a" }, setFlag(ISLAND, pid("a", 1), true));
  const after = apply(before, t);
  expect(flagIn(after)).toBe(true);

  const inv = invert(t, before);
  if (inv.barrier) throw new Error("unexpected barrier");
  const restored = apply(after, inv.tx);
  expect(flagIn(restored)).toBe(false); // restored to before's verdict
});

// A redundant write (the flag is ALREADY set when the op is applied) must invert to a
// no-visible-change restore: base-diff reads the pre-op island's OWN value, which is already
// `true`, so the inverse re-asserts it — not a flip to false.
test("a redundant write inverts to a no-visible-change restore", () => {
  const base = doc(probeIsland(ISLAND, doc()));
  const before = apply(base, tx({ origin: "test", peer: "a" }, setFlag(ISLAND, pid("a", 1), true)));
  expect(flagIn(before)).toBe(true);

  const redundant = tx({ origin: "test", peer: "a" }, setFlag(ISLAND, pid("a", 2), true));
  const after = apply(before, redundant);
  expect(flagIn(after)).toBe(true);

  const inv = invert(redundant, before);
  if (inv.barrier) throw new Error("unexpected barrier");
  expect(flagIn(apply(after, inv.tx))).toBe(true); // still set — before's own value, not flipped
});

// M3: a PATH-SCOPED island op — a nested island living inside another island's cell slot —
// must invert too. This pins `findIslandRun`'s path resolution (transaction.ts): it walks
// `path` via `docAtPath` BEFORE searching for the target island run, so a nested island's
// PRE-op state is read from the right slot doc, not the outer doc. Distinct from
// path-invert.test.ts (which path-scopes splice/mark ops into a plain-text cell) — here the
// path-scoped op's own target is itself an island run.
test("a path-scoped island op (nested island inside a cell slot) inverts and round-trips", () => {
  const OUTER = pid("outer", 0);
  const OUTER_ROW = pid("orow", 0);
  const OUTER_COL = pid("ocol", 0);
  const NESTED = pid("nested", 0);
  const slotId = cellKey(OUTER_ROW, OUTER_COL);
  const path: Path = [{ islandId: OUTER, slotId }];

  const nestedFlag = (d: Doc): boolean | undefined => {
    const outer = [...d.store.runs()].find((r): r is IslandRun => r.kind === "island" && r.islandType === "table");
    if (!outer) throw new Error("no outer table island found");
    const cell = outer.slots[slotId];
    if (!cell) throw new Error("no cell slot found");
    return flagIn(cell);
  };

  const before = doc(tableIsland(OUTER, [OUTER_ROW], [OUTER_COL], { [slotId]: doc(probeIsland(NESTED, doc())) }));
  expect(nestedFlag(before)).toBeUndefined();

  const t = tx({ origin: "test", peer: "a" }, { ...setFlag(NESTED, pid("a", 1), true), path });
  const after = apply(before, t);
  expect(nestedFlag(after)).toBe(true);

  const inv = invert(t, before);
  expect(inv.barrier).toBe(false);
  if (inv.barrier) throw new Error("unexpected barrier");
  for (const op of inv.tx.ops) expect((op as { path?: unknown }).path).toEqual(path); // inverse stays scoped to the nested island's path

  expect(nestedFlag(apply(after, inv.tx))).toBe(false); // nested island's flag round-trips to before
});

// Grep-gate (pin 7): transaction.ts's island-op dispatch is purely
// `getIslandModel(type).invertChange` — no per-island-type branch, so its source must
// name NO island TYPE string literal (table/figure/file and the test probe are the
// island types in this tree; any future type must not appear here either).
test("grep-gate: transaction.ts contains no island TYPE literal — dispatch stays type-agnostic", () => {
  const src = readFileSync(new URL("./transaction.ts", import.meta.url), "utf8");
  for (const islandType of ["table", "figure", "file", "test-probe"]) {
    expect(src.includes(`"${islandType}"`), `transaction.ts must not name island type "${islandType}"`).toBe(false);
  }
});

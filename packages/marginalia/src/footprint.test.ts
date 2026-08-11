import { test, expect } from "vitest";
import { footprintOf, FADE_THRESHOLD } from "./footprint.js";
import { doc, marker, text, pid, tx, spliceAt, type Doc } from "@zettel/model";

// Two paragraphs, so a one-block change is distinguishable from a two-block one.
const twoBlocks = (): Doc => doc(
  marker(pid("seed", 0), "paragraph"), text(pid("seed", 1), "first"),
  marker(pid("seed", 10), "paragraph"), text(pid("seed", 11), "second"),
);

test("a transaction touching one block yields exactly that block's key", () => {
  const d = twoBlocks();
  const t = tx({ origin: "insert", agent: "peer" }, spliceAt(d, 2, 0, [text(pid("peer", 1), "X")]));
  expect(footprintOf(d, [t])).toEqual(["seed:0"]);
});

test("a transaction touching two blocks yields both keys, without duplicates", () => {
  const d = twoBlocks();
  // spliceAt returns a single Splice op, not an array -- the brief's test snippet spread it
  // (`...spliceAt(...)`), which is a TypeError (Splice has no Symbol.iterator). tx already takes
  // `...ops`, so passing the two op values directly is both correct and simpler.
  const t = tx({ origin: "insert", agent: "peer" },
    spliceAt(d, 2, 0, [text(pid("peer", 1), "X")]),
    spliceAt(d, 9, 0, [text(pid("peer", 2), "Y")]));
  const keys = footprintOf(d, [t]);
  expect(new Set(keys).size).toBe(keys.length);
  expect(keys.length).toBe(2);
});

test("the union across several transactions is deduplicated", () => {
  const d = twoBlocks();
  const t1 = tx({ origin: "insert", agent: "peer" }, spliceAt(d, 2, 0, [text(pid("peer", 1), "X")]));
  const t2 = tx({ origin: "insert", agent: "peer" }, spliceAt(d, 3, 0, [text(pid("peer", 2), "Y")]));
  expect(footprintOf(d, [t1, t2])).toEqual(["seed:0"]);
});

test("an empty transaction list has an empty footprint", () => {
  expect(footprintOf(twoBlocks(), [])).toEqual([]);
});

test("FADE_THRESHOLD is a fraction of the visible blocks, not a magic count", () => {
  expect(FADE_THRESHOLD).toBeGreaterThan(0);
  expect(FADE_THRESHOLD).toBeLessThanOrEqual(1);
});

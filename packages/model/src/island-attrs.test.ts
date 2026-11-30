// An island's attributes are marks on its one position. `setIslandAttr` builds the mark from the
// island's id alone, so the fixed edge rule holds whether or not the schema knows the island.
import { describe, expect, test } from "vitest";
import { createAllocator, pid, withClock } from "./ids.js";
import { doc, island, marker, text } from "./fixtures.js";
import { offsetOf, type Doc } from "./doc.js";
import { revive, spliceAt } from "./ops.js";
import { apply, invert, tx, type Transaction } from "./transaction.js";
import { addMark, attributesAt, removeMark, setIslandAttr, type MarkOpId } from "./marks.js";
import { createSchema, defineBlock, defineIsland, defineMark } from "./schema.js";

const use = [defineBlock("paragraph"), defineMark("bold", { expands: true })];
const base = { name: "t", version: 1, textBlock: "paragraph" };
const withDef = createSchema({ ...base, use: [...use, defineIsland("figure", { attrs: { width: "number" } })] });
const withoutDef = createSchema({ ...base, use });

const ISLAND = pid("i", 0);
const seed: Doc = doc(
  marker(pid("m", 0), "paragraph"), text(pid("t", 0), "a"),
  island(ISLAND, "figure", {}, { caption: doc(marker(pid("c", 0), "paragraph")) }),
  text(pid("u", 0), "b"),
);
const off = offsetOf(seed, ISLAND)!;
const meta = { peer: "a", origin: "test" };
const stamp = (peer: string, counter: number, clock?: number): MarkOpId => withClock(pid(peer, counter), clock);
const run = (d: Doc, ...ops: Parameters<typeof tx>[1][]): Doc => apply(d, tx(meta, ...ops));
const typeAround = (d: Doc): Doc => {
  const before = run(d, spliceAt(d, off, 0, [text(pid("n", 0), "x")]));
  return run(before, spliceAt(before, off + 2, 0, [text(pid("n", 1), "y")]));
};
// After `typeAround` the island sits at off + 1, with `x` at off and `y` at off + 2.

describe("setIslandAttr", () => {
  test("builds the op addMark and removeMark build over the island's one position, reading no document", () => {
    expect(setIslandAttr(ISLAND, "width", 200, stamp("a", 1))).toEqual(addMark(seed, off, off + 1, "width", stamp("a", 1), 200, undefined, withDef));
    expect(setIslandAttr(ISLAND, "width", undefined, stamp("a", 2))).toEqual(removeMark(seed, off, off + 1, "width", stamp("a", 2), undefined, withDef));
    const path = [{ islandId: pid("p", 0), slotId: "caption" }];
    expect(setIslandAttr(ISLAND, "width", 200, stamp("a", 1), path)).toEqual(addMark(seed, off, off + 1, "width", stamp("a", 1), 200, path, withDef));
    expect(setIslandAttr(ISLAND, "width", undefined, stamp("a", 2), path)).toEqual(removeMark(seed, off, off + 1, "width", stamp("a", 2), path, withDef));
  });

  test("the width reads on the island's position and on no neighbour", () => {
    const d = run(seed, setIslandAttr(ISLAND, "width", 200, stamp("a", 1)));
    expect(attributesAt(d, off)["width"]).toBe(200);
    expect(attributesAt(d, off - 1)["width"]).toBeUndefined();
    expect(attributesAt(d, off + 1)["width"]).toBeUndefined();
  });

  test("text typed directly before and after the island carries no width", () => {
    const d = typeAround(run(seed, setIslandAttr(ISLAND, "width", 200, stamp("a", 1))));
    expect(attributesAt(d, off)["width"]).toBeUndefined();
    expect(attributesAt(d, off + 1)["width"]).toBe(200);
    expect(attributesAt(d, off + 2)["width"]).toBeUndefined();
  });

  test("addMark under a schema without the definition expands: the typed text carries the width", () => {
    const d = typeAround(run(seed, addMark(seed, off, off + 1, "width", stamp("a", 1), 200, undefined, withoutDef)));
    expect(attributesAt(d, off)["width"]).toBe(200);
    expect(attributesAt(d, off + 2)["width"]).toBe(200);
  });

  test("a later undefined clears it, and typed text still has none", () => {
    const set = run(seed, setIslandAttr(ISLAND, "width", 200, stamp("a", 1)));
    const cleared = run(set, setIslandAttr(ISLAND, "width", undefined, stamp("a", 2)));
    expect(attributesAt(cleared, off)["width"]).toBeUndefined();
    const typed = typeAround(cleared);
    for (const o of [off, off + 1, off + 2]) expect(attributesAt(typed, o)["width"]).toBeUndefined();
  });

  test("on a deleted island it builds the same op; the width reads again once the island is revived", () => {
    const deleted = run(seed, spliceAt(seed, off, 1, undefined, undefined, undefined, pid("x", 1)));
    const op = setIslandAttr(ISLAND, "width", 200, stamp("a", 1));
    const set = run(deleted, op);
    for (const o of [off - 1, off]) expect(attributesAt(set, o)["width"]).toBeUndefined();
    const back = run(set, revive(set, [ISLAND], pid("x", 2)));
    expect(attributesAt(back, off)["width"]).toBe(200);
  });

  test("delete then revive after a width was set: the width reads again", () => {
    const set = run(seed, setIslandAttr(ISLAND, "width", 200, stamp("a", 1)));
    const gone = run(set, spliceAt(set, off, 1, undefined, undefined, undefined, pid("x", 1)));
    const back = run(gone, revive(gone, [ISLAND], pid("x", 2)));
    expect(attributesAt(back, off)["width"]).toBe(200);
  });

  test("two writers at one clock: the higher name wins in either order; a later clock wins over the name", () => {
    const write = (peer: string, clock: number, width: number): Transaction =>
      tx({ peer, origin: "test", clock }, setIslandAttr(ISLAND, "width", width, stamp(peer, 1, clock)));
    const both = (a: Transaction, b: Transaction) => [apply(apply(seed, a), b), apply(apply(seed, b), a)];
    for (const d of both(write("a", 5, 100), write("b", 5, 300))) expect(attributesAt(d, off)["width"]).toBe(300);
    for (const d of both(write("a", 6, 100), write("b", 5, 300))) expect(attributesAt(d, off)["width"]).toBe(100);
  });

  test("one peer sets while another clears: the higher name wins at one clock, a later clock wins over the name, in either order", () => {
    const set = (peer: string, clock: number): Transaction => tx({ peer, origin: "test", clock }, setIslandAttr(ISLAND, "width", 100, stamp(peer, 1, clock)));
    const clear = (peer: string, clock: number): Transaction => tx({ peer, origin: "test", clock }, setIslandAttr(ISLAND, "width", undefined, stamp(peer, 1, clock)));
    const both = (a: Transaction, b: Transaction) => [apply(apply(seed, a), b), apply(apply(seed, b), a)];
    for (const d of both(set("a", 5), clear("b", 5))) expect(attributesAt(d, off)["width"]).toBeUndefined();
    for (const d of both(set("b", 5), clear("a", 5))) expect(attributesAt(d, off)["width"]).toBe(100);
    for (const d of both(set("a", 6), clear("b", 5))) expect(attributesAt(d, off)["width"]).toBe(100);
    for (const d of both(set("b", 5), clear("a", 6))) expect(attributesAt(d, off)["width"]).toBeUndefined();
  });

  test("the inverse of the first width leaves none, and typed text beside the island has none", () => {
    const t = tx(meta, setIslandAttr(ISLAND, "width", 200, stamp("a", 1)));
    const inv = invert(t, seed, createAllocator("a", 1000), withDef);
    if (inv.barrier) throw new Error("unreachable");
    const undone = apply(apply(seed, t), inv.tx);
    expect(attributesAt(undone, off)["width"]).toBeUndefined();
    const typed = typeAround(undone);
    for (const o of [off, off + 1, off + 2]) expect(attributesAt(typed, o)["width"]).toBeUndefined();
  });
});

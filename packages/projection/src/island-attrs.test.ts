// An island's declared attributes are marks on its position; both readings put them on its node.
import { describe, expect, test } from "vitest";
import {
  addMark, apply, createSchema, defineBlock, defineIsland, defineMark, doc, island, marker, offsetOf, pid, revive, setIslandAttr, spliceAt, sumTree, text, tx, withClock,
  type Doc, type MarkOpId, type Props, type Schema,
} from "@zettel/model";
import { project } from "./project.js";
import { projector } from "./projector.js";
import type { BlockNode, IslandNode, ProjTree } from "./tree.js";

const use = [defineBlock("paragraph"), defineMark("bold", { expands: true }), defineMark("colour", { expands: false })];
const base = { name: "t", version: 1, textBlock: "paragraph" };
const withDef = createSchema({ ...base, use: [...use, defineIsland("figure", { attrs: { width: "number" } })] });
const withoutDef = createSchema({ ...base, use });

const ISLAND = pid("i", 0);
const meta = { peer: "a", origin: "test" };
const stamp = (counter: number): MarkOpId => withClock(pid("a", counter), undefined);
const slots = (): Record<string, Doc> => ({ caption: doc(marker(pid("c", 0), "paragraph")) });
const seed = (props: Props = {}): Doc => doc(
  marker(pid("m", 0), "paragraph"), text(pid("t", 0), "a"), island(ISLAND, "figure", props, slots()), text(pid("u", 0), "b"),
  marker(pid("m", 1), "paragraph"), text(pid("v", 0), "other"),
);
const off = offsetOf(seed(), ISLAND)!;
const run = (d: Doc, ...ops: Parameters<typeof tx>[1][]): Doc => apply(d, tx(meta, ...ops));
const setWidth = (d: Doc, width: unknown, counter: number): Doc => run(d, setIslandAttr(ISLAND, "width", width, stamp(counter)));

const islandOf = (t: ProjTree): IslandNode => {
  const n = (t.children[0] as BlockNode).inline.find((i): i is IslandNode => i.kind === "island");
  if (n === undefined) throw new Error("no island");
  return n;
};
const textsOf = (t: ProjTree) => (t.children[0] as BlockNode).inline.filter((n) => n.kind === "text");

// Each test makes ONE reader and feeds it the successive docs, so the incremental reader is warm
// from the second doc on: it must notice a mark change through its caches, not rebuild cold.
const readers: [string, (schema: Schema) => (d: Doc) => ProjTree][] = [
  ["project", (schema) => (d) => project(d, undefined, { schema })],
  ["projector", (schema) => { const p = projector(schema); return (d) => p.project(d); }],
];

describe.each(readers)("island attrs through %s", (_name, make) => {
  const attrsOf = (read: (d: Doc) => ProjTree) => (d: Doc) => islandOf(read(d)).attrs;

  test("no mark and no birth value: attrs is empty", () => {
    expect(attrsOf(make(withDef))(seed())).toEqual({});
  });

  test("a width mark of 200 reads as { width: 200 }, set and then cleared on one reader, and the text beside the island carries no width", () => {
    const read = make(withDef);
    const attrs = attrsOf(read);
    const base = seed();
    expect(attrs(base)).toEqual({});
    const set = setWidth(base, 200, 1);
    expect(attrs(set)).toEqual({ width: 200 });
    const texts = textsOf(read(set));
    expect(texts.length).toBe(2);
    for (const n of texts) expect(n.kind === "text" && "width" in n.attrs).toBe(false);
    expect(attrs(setWidth(set, undefined, 2))).toEqual({});
  });

  test("a birth width is read, a mark overrides it, and removing the mark restores it, on one reader", () => {
    const attrs = attrsOf(make(withDef));
    const born = seed({ width: 150 });
    expect(attrs(born)).toEqual({ width: 150 });
    const marked = setWidth(born, 200, 1);
    expect(attrs(marked)).toEqual({ width: 200 });
    expect(attrs(setWidth(marked, undefined, 2))).toEqual({ width: 150 });
  });

  test.each([["Infinity", Infinity], ["NaN", NaN], ["a string", "240"], ["a boolean", true]])(
    "a width mark of %s does not fit the declared number and is absent", (_label, value) => {
      expect(attrsOf(make(withDef))(setWidth(seed({ width: 150 }), value, 1))).toEqual({});
    });

  test("a birth width that does not fit the declared type is absent", () => {
    expect(attrsOf(make(withDef))(seed({ width: "wide" }))).toEqual({});
  });

  test("a set width survives the island's deletion and revival, on one warm reader", () => {
    const read = make(withDef);
    const attrs = attrsOf(read);
    const set = setWidth(seed(), 200, 1);
    expect(attrs(set)).toEqual({ width: 200 });
    const gone = run(set, spliceAt(set, off, 1, undefined, undefined, undefined, pid("x", 1)));
    expect(() => islandOf(read(gone))).toThrow("no island");
    expect(attrs(run(gone, revive(gone, [ISLAND], pid("x", 2))))).toEqual({ width: 200 });
  });

  test("a null birth value is absent", () => {
    expect(attrsOf(make(withDef))(seed({ width: null }))).toEqual({});
  });

  test("a bold mark over the whole paragraph is not an island attribute, and still bolds the text beside it", () => {
    const read = make(withDef);
    const d = seed();
    read(d);
    const bold = run(d, addMark(d, 0, off + 2, "bold", stamp(1), true, undefined, withDef));
    const t = read(bold);
    expect(islandOf(t).attrs).toEqual({});
    const inline = (t.children[0] as BlockNode).inline;
    const texts = inline.filter((n) => n.kind === "text");
    expect(texts.length).toBe(2);
    for (const n of texts) expect(n.kind === "text" && n.attrs["bold"]).toBeTruthy();
  });

  test("an undeclared mark over the island's position is absent from attrs", () => {
    const attrs = attrsOf(make(withDef));
    const d = seed();
    expect(attrs(d)).toEqual({});
    expect(attrs(run(d, addMark(d, off, off + 1, "colour", stamp(1), "red", undefined, withDef)))).toEqual({});
  });

  test("a schema without the figure's definition gives empty attrs and does not throw", () => {
    const attrs = attrsOf(make(withoutDef));
    expect(attrs(seed({ width: 150 }))).toEqual({});
    expect(attrs(setWidth(seed({ width: 150 }), 200, 1))).toEqual({});
  });

  test("an island nested in a slot reads its path-addressed width, set and cleared on one reader", () => {
    const read = make(withDef);
    const nested = island(pid("n", 0), "figure", {}, slots());
    const host = doc(marker(pid("m", 0), "paragraph"), island(ISLAND, "figure", {}, {
      caption: doc(marker(pid("c", 0), "paragraph"), nested),
    }));
    const path = [{ islandId: ISLAND, slotId: "caption" }];
    const innerAttrs = (d: Doc) => {
      const outer = islandOf(read(d));
      expect(outer.attrs).toEqual({});
      return ((outer.slots["caption"] as ProjTree).children[0] as BlockNode).inline.find((n): n is IslandNode => n.kind === "island")?.attrs;
    };
    expect(innerAttrs(host)).toEqual({});
    const set = run(host, setIslandAttr(pid("n", 0), "width", 300, stamp(1), path));
    expect(innerAttrs(set)).toEqual({ width: 300 });
    expect(innerAttrs(run(set, setIslandAttr(pid("n", 0), "width", undefined, stamp(2), path)))).toEqual({});
  });
});

test("the incremental projector returns a new island node after a width mark and reuses an unrelated paragraph", () => {
  // A chunked store with long text puts the second paragraph in a chunk of its own.
  const chunked: Doc = {
    store: sumTree([
      marker(pid("m", 0), "paragraph"), text(pid("t", 0), "a"), island(ISLAND, "figure", {}, slots()), text(pid("u", 0), "b".repeat(300)),
      marker(pid("m", 1), "paragraph"), text(pid("v", 0), "o".repeat(300)),
    ]),
    markOps: [],
  };
  const p = projector(withDef);
  const before = p.project(chunked);
  const after = p.project(setWidth(chunked, 200, 1));
  expect(islandOf(after)).not.toBe(islandOf(before));
  expect(islandOf(after).attrs).toEqual({ width: 200 });
  expect(after.children[1]).toBe(before.children[1]);
});

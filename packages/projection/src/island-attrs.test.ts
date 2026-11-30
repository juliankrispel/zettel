// An island's declared attributes are marks on its position; both readings put them on its node.
import { describe, expect, test } from "vitest";
import {
  addMark, apply, createSchema, defineBlock, defineIsland, defineMark, doc, island, marker, offsetOf, pid, setIslandAttr, sumTree, text, tx, withClock,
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
const readers: [string, (d: Doc, schema: Schema) => ProjTree][] = [
  ["project", (d, schema) => project(d, undefined, { schema })],
  ["projector", (d, schema) => projector(schema).project(d)],
];

describe.each(readers)("island attrs through %s", (_name, read) => {
  const attrs = (d: Doc, schema = withDef) => islandOf(read(d, schema)).attrs;

  test("no mark and no birth value: attrs is empty", () => {
    expect(attrs(seed())).toEqual({});
  });

  test("a width mark of 200 reads as { width: 200 }", () => {
    expect(attrs(setWidth(seed(), 200, 1))).toEqual({ width: 200 });
  });

  test("a birth width is read, a mark overrides it, and removing the mark restores it", () => {
    const born = seed({ width: 150 });
    expect(attrs(born)).toEqual({ width: 150 });
    const marked = setWidth(born, 200, 1);
    expect(attrs(marked)).toEqual({ width: 200 });
    expect(attrs(setWidth(marked, undefined, 2))).toEqual({ width: 150 });
  });

  test("a null birth value is absent", () => {
    expect(attrs(seed({ width: null }))).toEqual({});
  });

  test("a bold mark over the whole paragraph is not an island attribute, and still bolds the text beside it", () => {
    const d = seed();
    const bold = run(d, addMark(d, 0, off + 2, "bold", stamp(1), true, undefined, withDef));
    const t = read(bold, withDef);
    expect(islandOf(t).attrs).toEqual({});
    const inline = (t.children[0] as BlockNode).inline;
    const texts = inline.filter((n) => n.kind === "text");
    expect(texts.length).toBe(2);
    for (const n of texts) expect(n.kind === "text" && n.attrs["bold"]).toBeTruthy();
  });

  test("an undeclared mark over the island's position is absent from attrs", () => {
    const d = seed();
    expect(attrs(run(d, addMark(d, off, off + 1, "colour", stamp(1), "red", undefined, withDef)))).toEqual({});
  });

  test("a schema without the figure's definition gives empty attrs and does not throw", () => {
    expect(attrs(setWidth(seed({ width: 150 }), 200, 1), withoutDef)).toEqual({});
  });

  test("an island nested in a slot reads its path-addressed width", () => {
    const nested = island(pid("n", 0), "figure", {}, slots());
    const host = doc(marker(pid("m", 0), "paragraph"), island(ISLAND, "figure", {}, {
      caption: doc(marker(pid("c", 0), "paragraph"), nested),
    }));
    const d = run(host, setIslandAttr(pid("n", 0), "width", 300, stamp(1), [{ islandId: ISLAND, slotId: "caption" }]));
    const outer = islandOf(read(d, withDef));
    expect(outer.attrs).toEqual({});
    const inner = ((outer.slots["caption"] as ProjTree).children[0] as BlockNode).inline.find((n): n is IslandNode => n.kind === "island");
    expect(inner?.attrs).toEqual({ width: 300 });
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

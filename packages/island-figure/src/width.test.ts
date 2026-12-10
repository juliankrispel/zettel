import { describe, expect, test } from "vitest";
import {
  apply, commit, createAllocator, createSchema, defineIsland, doc, emptyHistory, island, marker,
  pid, redo, serialize, setIslandAttr, tx, undo, type Doc,
} from "@zettel/model";
import { project, type BlockNode, type IslandNode } from "@zettel/projection";
import { kitDefinitions } from "@zettel/test-islands";
import { figure } from "./index.js";

const schema = createSchema({ name: "t", version: 1, textBlock: "paragraph", use: [kitDefinitions, figure.definition] });
const ID = pid("image", 1);
const seed: Doc = doc(marker(pid("image", 0), "paragraph"), island(ID, "figure", {}, {}));
const attrs = (d: Doc) => {
  const node = (project(d, undefined, { schema }).children[0] as BlockNode).inline.find((i): i is IslandNode => i.kind === "island");
  return node!.attrs;
};
const write = (peer: string, counter: number, width: number | undefined, clock?: number) =>
  tx({ peer, origin: "test", ...(clock === undefined ? {} : { clock }) }, setIslandAttr(ID, "width", width, pid(peer, counter)));

describe("the figure's width", () => {
  test("the figure's definition declares one numeric attribute, width, and two string props, src and alt", () => {
    expect(figure.definition).toEqual(defineIsland("figure", { attrs: { width: "number" }, props: { src: "string", alt: "string" } }));
  });

  test("a width of 240 reads on the node, and a later clear leaves none", () => {
    const set = apply(seed, write("a", 5, 240, 1));
    expect(attrs(set)["width"]).toBe(240);
    expect("width" in attrs(apply(set, write("a", 6, undefined, 2)))).toBe(false);
  });

  test("two peers' widths converge in either order, and re-applying one changes nothing", () => {
    const a = write("a", 5, 320, 1);
    const b = write("b", 5, 240, 1);
    const ab = apply(apply(seed, a), b);
    expect(serialize(ab)).toEqual(serialize(apply(apply(seed, b), a)));
    expect(attrs(ab)["width"]).toBe(240);
    expect(attrs(apply(apply(seed, b), b))["width"]).toBe(240);
  });

  test("undo restores automatic sizing and redo restores the width", () => {
    const alloc = createAllocator("a", 1000);
    const t = write("a", 5, 320);
    let d = apply(seed, t);
    let h = commit(emptyHistory("a"), t, seed);
    expect(attrs(d)["width"]).toBe(320);
    ({ doc: d, history: h } = undo(h, d, alloc, 0, schema));
    expect("width" in attrs(d)).toBe(false);
    ({ doc: d, history: h } = redo(h, d, alloc, 0, schema));
    expect(attrs(d)["width"]).toBe(320);
  });
});

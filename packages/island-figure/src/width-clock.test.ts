import { expect, test } from "vitest";
import { apply, createSchema, defaultDefinitions, doc, island, marker, pid, serialize, setIslandAttr, tx, type Doc } from "@zettel/model";
import { project, type BlockNode, type IslandNode } from "@zettel/projection";
import { figureDefinition } from "./index.js";

// The width mark is decided by clock, then name: `z` writes 320 at clock 1, `a` writes 240 at
// clock 2, and 240 stands in either arrival order.
test("width: the later clock wins over the higher name, in both orders", () => {
  const schema = createSchema({ name: "t", version: 1, textBlock: "paragraph", use: [defaultDefinitions, figureDefinition] });
  const id = pid("image", 1);
  const seed = doc(marker(pid("image", 0), "paragraph"), island(id, "figure", {}, {}));
  const write = (peer: string, clock: number, width: number) =>
    tx({ peer, origin: "test", clock }, setIslandAttr(id, "width", width, { ...pid(peer, 5), clock }));
  const z = write("z", 1, 320);
  const a = write("a", 2, 240);
  const width = (d: Doc) =>
    (project(d, undefined, { schema }).children[0] as BlockNode).inline.find((i): i is IslandNode => i.kind === "island")!.attrs["width"];
  const zThenA = apply(apply(seed, z), a);
  const aThenZ = apply(apply(seed, a), z);
  expect(width(zThenA)).toBe(240);
  expect(width(aThenZ)).toBe(240);
  expect(serialize(zThenA)).toEqual(serialize(aThenZ));
});

import { expect, test } from "vitest";
import { apply, createSchema, defineBlock, doc, marker, pid, spliceAt, text, turnInto, tx, type Doc } from "@zettel/model";
import { project } from "./project.js";
import { projector } from "./projector.js";
import type { ChildNode, ProjTree } from "./tree.js";

// A schema that gives no `root`: root is then every block without a default container, so a
// stray `item` at root is out of place and reads wrapped in the `box` it names.
const boxed = createSchema({ name: "boxed", version: 1, textBlock: "line", use: [
  defineBlock("line"),
  defineBlock("item", { defaultContainer: "box" }),
  defineBlock("box", { text: false, contains: ["item"] }),
] });

type Shape = [kind: string, type: string, children: Shape[]];
const shapeOf = (c: ChildNode): Shape => [c.kind, c.blockType, c.children.map(shapeOf)];
const shape = (t: ProjTree): Shape[] => t.children.map(shapeOf);

const L = pid("l", 0), I = pid("i", 0);
// line "a", then an item with no parent: "x"
const stray = (): Doc => doc(marker(L, "line"), text(pid("l", 1), "a"), marker(I, "item"), text(pid("i", 1), "x"));

const wrapped: Shape[] = [["block", "line", []], ["shadow", "box", [["block", "item", []]]]];

test("with no root given, a stray block whose type names a default container reads inside a shadow of it", () => {
  expect(shape(project(stray(), undefined, { schema: boxed }))).toEqual(wrapped);
  expect(shape(projector(boxed).project(stray()))).toEqual(wrapped);
});

test("one projector, across edits: the stray block stays wrapped, and a block turned into one is wrapped", () => {
  const meta = { origin: "t", agent: "t" } as const;
  const p = projector(boxed);
  const d0 = stray();
  const d1 = apply(d0, tx(meta, spliceAt(d0, 4, 0, [text(pid("e", 0), "y")]))); // type in the item
  const d2 = apply(d1, tx(meta, turnInto(d1, L, "item", pid("e", 1)))); // the line becomes an item too
  expect(shape(p.project(d0))).toEqual(wrapped);
  expect(shape(p.project(d1))).toEqual(wrapped);
  const last = p.project(d2);
  expect(shape(last)).toEqual([["shadow", "box", [["block", "item", []], ["block", "item", []]]]]);
  expect(JSON.stringify(last)).toBe(JSON.stringify(project(d2, undefined, { schema: boxed })));
});

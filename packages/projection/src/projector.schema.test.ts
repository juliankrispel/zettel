import { expect, test } from "vitest";
import { apply, createSchema, defineBlock, marker, pid, spliceAt, sumTree, text, turnInto, tx, type Doc, type PositionId } from "@zettel/model";
import { project } from "./project.js";
import { projector } from "./projector.js";
import type { BlockNode, ChildNode, ProjTree } from "./tree.js";

// A projector built with a schema reads every edit by that schema's nesting, and its reused
// tree stays equal to a cold reading with the same schema.

const sameId = (a: PositionId, b: PositionId): boolean => a.agent === b.agent && a.counter === b.counter;
const findBlock = (t: ProjTree, id: PositionId): BlockNode => {
  const walk = (c: ChildNode): BlockNode | undefined => {
    if (c.kind === "block" && sameId(c.id, id)) return c;
    for (const k of c.children) { const hit = walk(k); if (hit) return hit; }
    return undefined;
  };
  for (const c of t.children) { const hit = walk(c); if (hit) return hit; }
  throw new Error(`no block ${id.agent}:${id.counter} in the reading`);
};
type Shape = [string, Shape[]];
const shapeOf = (c: ChildNode): Shape => [c.blockType, c.children.map(shapeOf)];
const shape = (t: ProjTree): Shape[] => t.children.map(shapeOf);

// Under the default schema a blockquote holds a paragraph; here it holds only headings.
const headingsOnly = createSchema({
  name: "headings-only", version: 1, textBlock: "paragraph",
  use: [defineBlock("paragraph"), defineBlock("heading"), defineBlock("blockquote", { contains: ["heading"] })],
});

test("one projector under a custom schema, across edits, equals the cold reading with that schema", () => {
  // blockquote > [paragraph P, heading H, heading K]. A chunked store with long text puts the
  // blocks in different chunks, so an edit in one leaves the others' nodes reusable.
  const meta = { origin: "t", agent: "t" } as const;
  const A = pid("a", 0), P = pid("p", 0), H = pid("h", 0), K = pid("k", 0);
  const d0: Doc = {
    store: sumTree([
      marker(A, "blockquote"),
      marker(P, "paragraph", {}, A), text(pid("p", 1), "p".repeat(300)),
      marker(H, "heading", {}, A), text(pid("h", 1), "h".repeat(300)),
      marker(K, "heading", {}, A), text(pid("k", 1), "k".repeat(300)),
    ]),
    markOps: [], unplaced: new Map(),
  };
  const cold = (d: Doc): ProjTree => project(d, undefined, { schema: headingsOnly });
  const p = projector(headingsOnly);

  const t0 = p.project(d0);
  expect(JSON.stringify(t0)).toBe(JSON.stringify(cold(d0)));
  expect(shape(t0)).toEqual([["blockquote", [["heading", []], ["heading", []]]], ["paragraph", []]]);
  expect(shape(project(d0))).toEqual([["blockquote", [["paragraph", []], ["heading", []], ["heading", []]]]]); // the default differs

  // A text edit at the end of K: a fast-path read under the custom schema.
  const end = 1 + 301 + 301 + 301;
  const d1 = apply(d0, tx(meta, spliceAt(d0, end, 0, [text(pid("e", 0), "!")])));
  const t1 = p.project(d1);
  expect(JSON.stringify(t1)).toBe(JSON.stringify(cold(d1)));
  expect(findBlock(t1, P)).toBe(findBlock(t0, P)); // an untouched block's node is reused

  // P becomes a heading, which the blockquote may hold: it moves back inside.
  const d2 = apply(d1, tx(meta, turnInto(d1, P, "heading", pid("m", 0))));
  const t2 = p.project(d2);
  expect(JSON.stringify(t2)).toBe(JSON.stringify(cold(d2)));
  expect(shape(t2)).toEqual([["blockquote", [["heading", []], ["heading", []], ["heading", []]]]]);
  expect(findBlock(t2, K)).toBe(findBlock(t1, K));
});

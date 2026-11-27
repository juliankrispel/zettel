import { expect, test } from "vitest";
import { addMark, applyOp, attributesAt, spliceAt, createSchema, defineBlock, doc, marker, offsetOf, pid, sumTree, text, turnInto, type Doc, type PositionId } from "@zettel/model";
import { project } from "./project.js";
import { projector } from "./projector.js";
import { readBlockProjection } from "./block-reading.js";
import type { BlockNode, ChildNode, ProjTree } from "./tree.js";

// A block's declared attributes are read from marks over its marker and land on the node as
// `attrs`. Only names the block's type declares are surfaced; values are passed through as stored.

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

// Set mark `name` = `value` over the marker of block `id`.
let markCounter = 0;
const setAttr = (d: Doc, id: PositionId, name: string, value: unknown): Doc => {
  const off = offsetOf(d, id);
  if (off === null) throw new Error("no such marker");
  return applyOp(d, addMark(d, off, off + 1, name, pid("mark", markCounter++), value));
};

const L = pid("l", 0), I = pid("i", 0), O = pid("o", 0), C = pid("c", 0), P = pid("p", 0);

// list > list-item "task" (checked) ; ordered-list (start 4) > list-item ; code (lang ts) ; paragraph
const fixture = (): Doc => {
  let d = doc(
    marker(L, "list"), marker(I, "list-item", {}, L), text(pid("i", 1), "task"),
    marker(O, "ordered-list"), marker(pid("oi", 0), "list-item", {}, O), text(pid("oi", 1), "one"),
    marker(C, "code"), text(pid("c", 1), "x"),
    marker(P, "paragraph"), text(pid("p", 1), "plain"),
  );
  d = setAttr(d, I, "checked", true);
  d = setAttr(d, O, "start", 4);
  d = setAttr(d, C, "lang", "ts");
  return d;
};

test("declared attributes reach the node", () => {
  const t = project(fixture());
  expect(findBlock(t, I).attrs).toEqual({ checked: true });
  expect(findBlock(t, O).attrs).toEqual({ start: 4 });
  expect(findBlock(t, C).attrs).toEqual({ lang: "ts" });
});

test("a block with no attribute set has no attrs key", () => {
  const t = project(fixture());
  const paragraph = findBlock(t, P);
  expect("attrs" in paragraph).toBe(false);
  expect("checked" in paragraph).toBe(false);
  expect("attrs" in findBlock(t, pid("oi", 0))).toBe(false); // a list-item with no checked mark
});

test("an inline mark spanning a marker does not leak into attrs", () => {
  // "aa" | marker B | "bb": bold over the end of block 1, block 2's marker, and the start of block 2
  const A = pid("a", 0), B = pid("b", 0);
  let d = doc(marker(A, "paragraph"), text(pid("a", 1), "aa"), marker(B, "list-item"), text(pid("b", 1), "bb"));
  d = applyOp(d, addMark(d, 2, 5, "bold", pid("mark", 900), true));
  const t = project(d);
  const block2 = findBlock(t, B);
  expect(block2.inline.some((n) => n.kind === "text" && n.attrs["bold"] === true)).toBe(true); // the mark landed
  expect("attrs" in block2).toBe(false);
});

test("an attribute the block's type does not declare is not surfaced", () => {
  const d = setAttr(doc(marker(P, "paragraph"), text(pid("p", 1), "x")), P, "checked", true);
  const paragraph = findBlock(project(d), P);
  expect("attrs" in paragraph).toBe(false);
});

test("a stored value outside the declared type is passed through", () => {
  const d = setAttr(doc(marker(L, "list"), marker(I, "list-item", {}, L), text(pid("i", 1), "x")), I, "checked", "yes");
  expect(findBlock(project(d), I).attrs).toEqual({ checked: "yes" });
});

test("a custom schema's attribute is surfaced", () => {
  const schema = createSchema({
    name: "callouts", version: 1, textBlock: "paragraph", root: ["paragraph", "callout"],
    use: [defineBlock("paragraph"), defineBlock("callout", { attrs: { tone: ["info", "warning"] } })],
  });
  const K = pid("k", 0);
  const d = setAttr(doc(marker(K, "callout"), text(pid("k", 1), "careful")), K, "tone", "warning");
  expect((project(d, undefined, { schema }).children[0] as BlockNode).attrs).toEqual({ tone: "warning" });
  expect((projector(schema).project(d).children[0] as BlockNode).attrs).toEqual({ tone: "warning" });
  expect("attrs" in (project(d).children[0] as BlockNode)).toBe(false); // the default schema does not know callout
});

test("the incremental projector builds the same attrs", () => {
  const d = fixture();
  expect(JSON.stringify(projector().project(d))).toBe(JSON.stringify(project(d)));
});

test("a decorated reading keeps attrs, on both kinds of decoration", () => {
  const d = fixture();
  const absolute = [{ from: 0, to: 30, className: "kw" }];
  const relative = [{ block: I, from: 0, to: 2, className: "kw" }, { block: C, from: 0, to: 1, className: "kw" }];
  for (const decos of [absolute, relative]) {
    const warm = projector().project(d, decos);
    expect(JSON.stringify(warm)).toBe(JSON.stringify(project(d, decos)));
    expect(findBlock(warm, I).attrs).toEqual({ checked: true });
    expect(findBlock(warm, C).attrs).toEqual({ lang: "ts" });
  }
});

test("a block read alone carries its attrs", () => {
  const d = fixture();
  expect(readBlockProjection(d, O)!.block.attrs).toEqual({ start: 4 });
  expect("attrs" in readBlockProjection(d, P)!.block).toBe(false);
});

test("one projector, across an edit: a changed attribute reaches the reused tree", () => {
  // list > list-item > [ordered-list (start 4) > two list-items, code (lang "ts")]. A chunked
  // store with long text puts the blocks in different chunks, so a mark over one marker leaves
  // the other chunks clean and their nodes can be reused.
  const item = pid("item", 0), o1 = pid("o1", 0), o2 = pid("o2", 0);
  let d0: Doc = {
    store: sumTree([
      marker(L, "list"),
      marker(item, "list-item", {}, L), text(pid("item", 1), "i".repeat(300)),
      marker(O, "ordered-list", {}, item),
      marker(o1, "list-item", {}, O), text(pid("o1", 1), "f".repeat(300)),
      marker(o2, "list-item", {}, O), text(pid("o2", 1), "s".repeat(300)),
      marker(C, "code", {}, item), text(pid("c", 1), "c".repeat(300)),
    ]),
    markOps: [], unplaced: new Map(),
  };
  d0 = setAttr(d0, O, "start", 4);
  d0 = setAttr(d0, C, "lang", "ts");
  const p = projector();
  const t0 = p.project(d0);
  expect(JSON.stringify(t0)).toBe(JSON.stringify(project(d0)));
  expect(findBlock(t0, O).attrs).toEqual({ start: 4 });

  const d1 = setAttr(d0, O, "start", 9);
  const t1 = p.project(d1);
  expect(JSON.stringify(t1)).toBe(JSON.stringify(project(d1)));
  expect(findBlock(t1, O).attrs).toEqual({ start: 9 });
  expect(findBlock(t1, o2)).toBe(findBlock(t0, o2)); // an untouched block's node is reused

  const d2 = setAttr(d1, C, "lang", "rust");
  const t2 = p.project(d2);
  expect(JSON.stringify(t2)).toBe(JSON.stringify(project(d2)));
  expect(findBlock(t2, C).attrs).toEqual({ lang: "rust" });
  expect(findBlock(t2, O).attrs).toEqual({ start: 9 });
  // o2's text ends in the code marker's chunk, so o2 is rebuilt here; o1 sits wholly outside it.
  expect(findBlock(t2, o1)).toBe(findBlock(t1, o1));
});

test("one projector, across an edit: a type change changes which attributes are declared", () => {
  // list > list-item I (checked) ; ordered-list O (start 4) > list-item ; paragraph P. A chunked
  // store with long text keeps P in a chunk of its own, so its node can be reused.
  const oi = pid("oi", 0);
  let d0: Doc = {
    store: sumTree([
      marker(L, "list"),
      marker(I, "list-item", {}, L), text(pid("i", 1), "i".repeat(300)),
      marker(O, "ordered-list"),
      marker(oi, "list-item", {}, O), text(pid("oi", 1), "o".repeat(300)),
      marker(P, "paragraph"), text(pid("p", 1), "p".repeat(300)),
    ]),
    markOps: [], unplaced: new Map(),
  };
  d0 = setAttr(d0, I, "checked", true);
  d0 = setAttr(d0, O, "start", 4);
  const p = projector();
  const steps: [string, (d: Doc) => Doc, PositionId, Record<string, unknown> | undefined][] = [
    ["the checked item becomes a paragraph", (d) => applyOp(d, turnInto(d, I, "paragraph", pid("t", 0))), I, undefined],
    ["the ordered list becomes a list", (d) => applyOp(d, turnInto(d, O, "list", pid("t", 1))), O, undefined],
    ["the paragraph becomes a list-item again", (d) => applyOp(d, turnInto(d, I, "list-item", pid("t", 2))), I, { checked: true }],
    ["the list becomes an ordered list again", (d) => applyOp(d, turnInto(d, O, "ordered-list", pid("t", 3))), O, { start: 4 }],
  ];
  let d = d0;
  let prev = p.project(d0);
  expect(JSON.stringify(prev)).toBe(JSON.stringify(project(d0)));
  for (const [what, edit, id, attrs] of steps) {
    d = edit(d);
    const t = p.project(d);
    expect(JSON.stringify(t), what).toBe(JSON.stringify(project(d)));
    expect(findBlock(t, id).attrs, what).toEqual(attrs);
    expect(findBlock(t, P), what).toBe(findBlock(prev, P)); // the untouched paragraph's node is reused
    prev = t;
  }
});

test("lang written on a code block's marker stays on that marker", () => {
  // lang is a block attribute, so typing at the start of the block does not pull the typed text
  // under the mark: the block keeps its attribute and the text carries none.
  const base = doc(marker(C, "code"), text(pid("c", 1), "x"));
  const d = setAttr(base, C, "lang", "ts");
  const firstTextOffset = 1;
  const after = applyOp(d, spliceAt(d, firstTextOffset, 0, [text(pid("typed", 0), "Y")]));
  expect(findBlock(project(after), C).attrs).toEqual({ lang: "ts" });
  expect(attributesAt(after, firstTextOffset)["lang"]).toBeUndefined();
});

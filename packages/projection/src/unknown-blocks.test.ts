import { expect, test } from "vitest";
import { apply, createSchema, defineBlock, doc, marker, pid, spliceAt, sumTree, text, turnInto, tx, type Doc, type PositionId } from "@zettel/model";
import { project } from "./project.js";
import { projector } from "./projector.js";
import { readBlockProjection } from "./block-reading.js";
import type { Decoration } from "./segment.js";
import type { BlockNode, ChildNode, ProjTree } from "./tree.js";

// A block whose type the schema does not know keeps its place and its children: nesting
// correction applies only when the schema knows both the parent's type and the child's.
// `aside` and `widget` are deliberately absent from the default schema.

type Shape = [string, Shape[]];
const shapeOf = (c: ChildNode): Shape => [c.blockType, c.children.map(shapeOf)];
const shape = (t: ProjTree): Shape[] => t.children.map(shapeOf);
const flatTypes = (t: ProjTree): string[] => {
  const out: string[] = [];
  const walk = (c: ChildNode): void => { out.push(c.blockType); c.children.forEach(walk); };
  t.children.forEach(walk);
  return out;
};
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

const A = pid("a", 0), B = pid("b", 0), C = pid("c", 0), D = pid("d", 0);

const fixtures: Record<string, Doc> = {
  // aside > paragraph
  knownInUnknown: doc(marker(A, "aside"), marker(B, "paragraph", {}, A), text(pid("b", 1), "x")),
  // blockquote > aside
  unknownInKnown: doc(marker(A, "blockquote"), marker(B, "aside", {}, A), text(pid("b", 1), "x")),
  // aside > blockquote > widget > paragraph
  threeLevels: doc(
    marker(A, "aside"), marker(B, "blockquote", {}, A), marker(C, "widget", {}, B),
    marker(D, "paragraph", {}, C), text(pid("d", 1), "x"),
  ),
  // aside > list-item
  listItemInUnknown: doc(marker(A, "aside"), marker(B, "list-item", {}, A), text(pid("b", 1), "x")),
  // list > paragraph
  knownInKnownInvalid: doc(marker(A, "list"), marker(B, "paragraph", {}, A), text(pid("b", 1), "x")),
  // aside A parented to widget B, widget B parented to aside A
  unknownCycle: doc(marker(A, "aside", {}, B), text(pid("a", 1), "x"), marker(B, "widget", {}, A), text(pid("b", 1), "y")),
  // aside parented to an id that names no marker
  unknownOrphan: doc(marker(A, "aside", {}, pid("ghost", 9)), text(pid("a", 1), "x")),
};

test("a known block inside an unknown block stays there", () => {
  expect(shape(project(fixtures.knownInUnknown!))).toEqual([["aside", [["paragraph", []]]]]);
});

test("an unknown block inside a known block stays there", () => {
  expect(shape(project(fixtures.unknownInKnown!))).toEqual([["blockquote", [["aside", []]]]]);
});

test("unknown inside known inside unknown keeps every level", () => {
  expect(shape(project(fixtures.threeLevels!))).toEqual([["aside", [["blockquote", [["widget", [["paragraph", []]]]]]]]]);
});

test("a list-item under an unknown parent is not wrapped in a shadow list", () => {
  const tree = project(fixtures.listItemInUnknown!);
  expect(tree.children.every((c) => c.kind === "block")).toBe(true);
  expect(shape(tree)).toEqual([["aside", [["list-item", []]]]]);
});

test("known-in-known nesting is still corrected", () => {
  // a list may hold only list-items
  expect(shape(project(fixtures.knownInKnownInvalid!))).toEqual([["list", []], ["paragraph", []]]);
});

test("a parent cycle through unknown blocks is still broken", () => {
  const d = fixtures.unknownCycle!;
  expect(() => project(d)).not.toThrow();
  expect(flatTypes(project(d)).sort()).toEqual(["aside", "widget"]); // both present exactly once
});

test("an orphaned parent is still corrected for an unknown block", () => {
  expect(shape(project(fixtures.unknownOrphan!))).toEqual([["aside", []]]);
});

test("unknown blocks are flagged, known ones are not", () => {
  const [aside] = project(fixtures.knownInUnknown!).children;
  if (aside?.kind !== "block") throw new Error("expected a block at root");
  expect(aside.unknown).toBe(true);
  expect("unknown" in aside.children[0]!).toBe(false);
});

test("the leading block the reading invents for text before any marker is never unknown", () => {
  // A schema with no "paragraph": the invented leading block takes the schema's text block
  // type, which the schema knows, while a real "paragraph" marker is one it does not.
  const noParagraph = createSchema({ name: "no-paragraph", version: 1, textBlock: "prose", use: [defineBlock("prose")] });
  const d = doc(text(pid("a", 0), "x"), marker(B, "paragraph"), text(pid("b", 1), "y"));
  const cold = project(d, undefined, { schema: noParagraph });
  const [lead, real] = cold.children;
  expect(lead?.kind).toBe("block");
  expect(lead?.kind === "block" && lead.blockType).toBe("prose");
  expect("unknown" in lead!).toBe(false);
  expect(real?.kind === "block" && real.unknown).toBe(true); // a real marker of the same type is flagged
  expect(JSON.stringify(projector(noParagraph).project(d))).toBe(JSON.stringify(cold));
});

test("one projector, across edits: the leading block keeps the schema's text block type", () => {
  const prose = createSchema({ name: "prose-only", version: 1, textBlock: "prose", use: [defineBlock("prose")] });
  const meta = { origin: "t", agent: "t" } as const;
  const d0: Doc = {
    store: sumTree([text(pid("a", 0), "lead"), marker(B, "prose"), text(pid("b", 1), "s".repeat(300))]),
    markOps: [], unplaced: new Map(),
  };
  const p = projector(prose);
  const steps: Doc[] = [d0];
  steps.push(apply(steps[0]!, tx(meta, spliceAt(steps[0]!, 2, 0, [text(pid("e", 0), "!")])))); // type in the leading block
  steps.push(apply(steps[1]!, tx(meta, spliceAt(steps[1]!, 0, 5, undefined, undefined, undefined, pid("e", 1))))); // empty it
  for (const [i, d] of steps.entries()) {
    const warm = p.project(d);
    expect(JSON.stringify(warm), `step ${i}`).toBe(JSON.stringify(project(d, undefined, { schema: prose })));
    expect(warm.children[0]?.kind === "block" && warm.children[0].blockType, `step ${i}`).toBe("prose");
  }
  // A doc with nothing in it at all still reads as one block of the text block type.
  for (const empty of [project(doc(), undefined, { schema: prose }), projector(prose).project(doc())]) {
    expect(empty.children.map((c) => c.kind === "block" && c.blockType)).toEqual(["prose"]);
  }
});

test("the incremental projector agrees with the cold projection on all of the above", () => {
  for (const [name, d] of Object.entries(fixtures)) {
    expect(JSON.stringify(projector().project(d)), name).toBe(JSON.stringify(project(d)));
  }
});

test("a decorated reading keeps the flag, on both kinds of decoration", () => {
  // aside "xx" > paragraph "hello": offsets 0 aside marker, 1-2 "xx", 3 paragraph marker, 4-8 "hello".
  const d = doc(marker(A, "aside"), text(pid("a", 1), "xx"), marker(B, "paragraph", {}, A), text(pid("b", 1), "hello"));
  const absolute: Decoration[] = [{ from: 1, to: 2, className: "kw" }, { from: 5, to: 7, className: "kw" }];
  const relative: Decoration[] = [{ block: A, from: 0, to: 1, className: "kw" }, { block: B, from: 1, to: 3, className: "kw" }];
  for (const decos of [absolute, relative]) {
    const cold = project(d, decos);
    const warm = projector().project(d, decos);
    expect(JSON.stringify(warm)).toBe(JSON.stringify(cold));
    const aside = findBlock(warm, A);
    expect(aside.unknown).toBe(true);
    expect(aside.inline.some((n) => n.kind === "text" && n.attrs.class === "kw")).toBe(true); // the decoration landed
    expect("unknown" in findBlock(warm, B)).toBe(false);
  }
});

test("a block can be read alone, and keeps the flag", () => {
  const d = fixtures.knownInUnknown!;
  expect(readBlockProjection(d, A)!.block.unknown).toBe(true);
  expect("unknown" in readBlockProjection(d, B)!.block).toBe(false);
});

test("one projector, across an edit: a parent that becomes unknown takes its children in, and gives them back", () => {
  // list > [paragraph P, paragraph Q]: a list holds only list-items, so both read at root.
  const meta = { origin: "t", agent: "t" } as const;
  const P = pid("p", 0), Q = pid("q", 0);
  const d0: Doc = {
    store: sumTree([
      marker(A, "list"),
      marker(P, "paragraph", {}, A), text(pid("p", 1), "f".repeat(300)),
      marker(Q, "paragraph", {}, A), text(pid("q", 1), "s".repeat(300)),
    ]),
    markOps: [], unplaced: new Map(),
  };
  const p = projector();
  expect(shape(p.project(d0))).toEqual([["list", []], ["paragraph", []], ["paragraph", []]]);

  const d1 = apply(d0, tx(meta, turnInto(d0, A, "widget", pid("m", 0)))); // the parent becomes unknown
  const t1 = p.project(d1);
  expect(JSON.stringify(t1)).toBe(JSON.stringify(project(d1)));
  expect(shape(t1)).toEqual([["widget", [["paragraph", []], ["paragraph", []]]]]);

  const d2 = apply(d1, tx(meta, turnInto(d1, A, "list", pid("m", 1)))); // and known again
  const t2 = p.project(d2);
  expect(JSON.stringify(t2)).toBe(JSON.stringify(project(d2)));
  expect(shape(t2)).toEqual([["list", []], ["paragraph", []], ["paragraph", []]]);
});

test("one projector, across an edit: an unknown child of a known container that becomes a type the container cannot hold moves to root", () => {
  // blockquote > [widget W, paragraph Q]. The widget is unknown, so it stays in the blockquote;
  // turned into code, which a blockquote cannot hold, it reads at root.
  const meta = { origin: "t", agent: "t" } as const;
  const W = pid("w", 0), Q = pid("q", 0);
  const d0: Doc = {
    store: sumTree([
      marker(A, "blockquote"),
      marker(W, "widget", {}, A), text(pid("w", 1), "w".repeat(300)),
      marker(Q, "paragraph", {}, A), text(pid("q", 1), "q".repeat(300)),
    ]),
    markOps: [], unplaced: new Map(),
  };
  const p = projector();
  const t0 = p.project(d0);
  expect(shape(t0)).toEqual([["blockquote", [["widget", []], ["paragraph", []]]]]);

  const d1 = apply(d0, tx(meta, turnInto(d0, W, "code", pid("m", 0))));
  const t1 = p.project(d1);
  expect(JSON.stringify(t1)).toBe(JSON.stringify(project(d1)));
  expect(shape(t1)).toEqual([["blockquote", [["paragraph", []]]], ["code", []]]);
  expect("unknown" in findBlock(t1, W)).toBe(false);
});

test("one projector, across an edit: a block that becomes unknown, and one that becomes known", () => {
  // blockquote > [paragraph P, paragraph Q]. A chunked store with long text puts P and Q in
  // different chunks, so retyping P leaves Q's chunk clean and its node can be reused.
  const meta = { origin: "t", agent: "t" } as const;
  const P = pid("p", 0), Q = pid("q", 0);
  const d0: Doc = {
    store: sumTree([
      marker(A, "blockquote"),
      marker(P, "paragraph", {}, A), text(pid("p", 1), "f".repeat(300)),
      marker(Q, "paragraph", {}, A), text(pid("q", 1), "s".repeat(300)),
    ]),
    markOps: [], unplaced: new Map(),
  };
  const p = projector();
  const t0 = p.project(d0);
  expect(shape(t0)).toEqual([["blockquote", [["paragraph", []], ["paragraph", []]]]]);

  const d1 = apply(d0, tx(meta, turnInto(d0, P, "widget", pid("m", 0)))); // P becomes unknown
  const t1 = p.project(d1);
  expect(JSON.stringify(t1)).toBe(JSON.stringify(project(d1)));
  expect(shape(t1)).toEqual([["blockquote", [["widget", []], ["paragraph", []]]]]);
  expect(findBlock(t1, P).unknown).toBe(true);
  expect(findBlock(t1, Q)).toBe(findBlock(t0, Q)); // the untouched sibling's node is reused

  const d2 = apply(d1, tx(meta, turnInto(d1, P, "paragraph", pid("m", 1)))); // and known again
  const t2 = p.project(d2);
  expect(JSON.stringify(t2)).toBe(JSON.stringify(project(d2)));
  expect(shape(t2)).toEqual([["blockquote", [["paragraph", []], ["paragraph", []]]]]);
  expect("unknown" in findBlock(t2, P)).toBe(false);
  expect(findBlock(t2, Q)).toBe(findBlock(t0, Q));
});

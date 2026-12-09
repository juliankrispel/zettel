// @vitest-environment jsdom
// `attrsOf(node, def)`: a block's attributes as `def` declares them, typed by `def`, read the same
// way off a node of `project`'s tree and a block handle of `editor.state`.
import { afterEach, beforeEach, expect, expectTypeOf, test } from "vitest";
import { attrsOf, createEditor, defineBlock, project, type BlockNode, type ChildNode, type Editor } from "./index.js";
import { apply, setIslandAttr, tx } from "@zettel/model";
import { doc, marker, pid, text } from "./testing.js";

const para = defineBlock("para");
const heading = defineBlock("heading", { attrs: { level: "number", tone: ["calm", "loud"] } });
const H = pid("h", 0), P = pid("p", 0);

let el: HTMLElement;
let editor: Editor | undefined;
beforeEach(() => { el = document.body.appendChild(document.createElement("div")); });
afterEach(() => { editor?.destroy(); editor = undefined; el.remove(); });

// A heading whose attributes are set to `stored`, as given (an op stores any value), then a
// paragraph; the caret in the paragraph, so `editor.state` reads.
const start = (stored: Readonly<Record<string, unknown>>): Editor => {
  const base = doc(marker(H, "heading"), text(pid("h", 1), "Title"), marker(P, "para"), text(pid("p", 1), "body"));
  const ops = Object.entries(stored).map(([name, value], i) => setIslandAttr(H, name, value, pid("s", i)));
  editor = createEditor({ definitions: [para, heading], doc: apply(base, tx({ origin: "seed", peer: "s" }, ...ops)) }).mount(el);
  editor.select({ anchor: { block: P, offset: 0 } });
  return editor;
};
const node = (e: Editor, i: number): BlockNode => {
  const child: ChildNode | undefined = project(e.doc, undefined, { schema: e.schema }).children[i];
  if (child?.kind !== "block") throw new Error(`no block at ${i}`);
  return child;
};

test("a heading's level and tone, from project's tree and from editor.state", () => {
  const e = start({ level: 2, tone: "loud" });
  expect(attrsOf(node(e, 0), heading)).toEqual({ level: 2, tone: "loud" });
  expect(attrsOf(e.state!.block(H)!, heading)).toEqual({ level: 2, tone: "loud" });
});

test("a node of another type gives undefined", () => {
  const e = start({ level: 2 });
  expect(attrsOf(node(e, 1), heading)).toBeUndefined();
  expect(attrsOf(e.state!.block(P)!, heading)).toBeUndefined();
  expect(attrsOf(node(e, 0), para)).toBeUndefined();
});

test("a stored value of another type than declared is left out, not converted", () => {
  const e = start({ level: "2", tone: "shouty" });
  // The tree keeps a value as stored; a block handle has already left these out.
  expect(node(e, 0).attrs).toEqual({ level: "2", tone: "shouty" });
  expect(e.state!.block(H)!.attrs).toEqual({});
  expect(attrsOf(node(e, 0), heading)).toEqual({});
  expect(attrsOf(e.state!.block(H)!, heading)).toEqual({});
});

test("an attribute the definition does not declare is left out", () => {
  const e = start({ level: 3, colour: "red" });
  expect(attrsOf(node(e, 0), heading)).toEqual({ level: 3 });
  expect(attrsOf(e.state!.block(H)!, heading)).toEqual({ level: 3 });
  // Both readings already drop a name the schema does not declare, so a node of `heading` read
  // against another schema, which declares `colour`, is what carries one.
  const other: BlockNode = { ...node(e, 0), attrs: { level: 3, colour: "red" } };
  expect(attrsOf(other, heading)).toEqual({ level: 3 });
});

test("the result is typed by the definition", () => {
  const e = start({ level: 1 });
  const attrs = attrsOf(node(e, 0), heading);
  expectTypeOf(attrs).toEqualTypeOf<{ readonly level?: number; readonly tone?: "calm" | "loud" } | undefined>();
  // @ts-expect-error -- `heading` declares no `colour`.
  void attrs?.colour;
});

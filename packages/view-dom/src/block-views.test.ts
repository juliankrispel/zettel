// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test } from "vitest";
import { applyOp, createSchema, defineBlock, doc, marker, offsetOf, pid, text, type Doc, type PositionId, type Schema } from "@zettel/model";
import { addMark, mount, project } from "@zettel/test-islands/bound";
import { cellKey, kitDefinitions, table, tableIsland, testSchema } from "@zettel/test-islands";
import { schemaOf } from "@zettel/editor";
import { blocks as defaultBlocks, kit, marks as defaultMarks, setBlockType } from "@zettel/kit";
import { view, type Block, type Mark } from "./islands/island-view.js";
import type { MountHandle } from "./mount.js";
import { render, renderInert } from "./render.js";

// A block's element comes from a listed view: what the view puts inside it stays the view's, core
// puts the text and child blocks after it. A block with no listed view is a <div data-block-type>.

let root: HTMLElement;
let handle: MountHandle | undefined;
beforeEach(() => { root = document.createElement("div"); document.body.appendChild(root); });
afterEach(() => { handle?.destroy(); handle = undefined; root.remove(); });

const seen: unknown[] = [];
const callout = view(defineBlock("callout", { contains: ["paragraph"], attrs: { tone: ["info", "warn"], collapsed: "boolean" } }), (attrs) => {
  seen.push(attrs);
  const el = document.createElement("section");
  if (attrs.tone !== undefined) el.setAttribute("data-tone", attrs.tone);
  return el;
});
const calloutSchema = createSchema({ name: "t", version: 1, textBlock: "paragraph", use: [kitDefinitions, callout.definition] });

const C = pid("c", 0), K = pid("k", 0), P = pid("p", 0);
const markOver = (d: Doc, id: PositionId, name: string, markId: PositionId, value: unknown, schema?: Schema) => {
  const off = offsetOf(d, id)!;
  return addMark(d, off, off + 1, name, markId, value, undefined, schema);
};
// callout (tone info) "hello" > paragraph "kid"
const calloutDoc = (): Doc => {
  const d = doc(marker(C, "callout"), text(pid("c", 1), "hello"), marker(K, "paragraph", {}, C), text(pid("k", 1), "kid"));
  return applyOp(d, markOver(d, C, "tone", pid("m", 0), "info", calloutSchema));
};

const caretAt = (node: Node, offset: number): void => {
  const range = document.createRange();
  range.setStart(node, offset);
  range.collapse(true);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
};
const textIn = (el: Element): Text => {
  const t = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode();
  if (t === null) throw new Error("no text node");
  return t as Text;
};

test("a host block is drawn by its listed view, with its text and child blocks inside", () => {
  handle = mount(root, calloutDoc(), { schema: calloutSchema, views: [...kit.views, callout] });
  const section = root.querySelector("section")!;
  expect(section.getAttribute("data-tone")).toBe("info");
  expect(section.firstChild!.textContent).toBe("hello");
  expect(section.querySelector(":scope > p")!.textContent).toBe("kid");
});

test("changing an attribute the view draws replaces the element; the caret's text node, the selection and the child block's element stay", () => {
  handle = mount(root, calloutDoc(), { schema: calloutSchema, views: [...kit.views, callout] });
  const section = root.querySelector("section")!;
  const kid = section.querySelector(":scope > p")!;
  const caretText = textIn(section);
  caretAt(caretText, 2);
  const before = handle.selectionOffsets();
  handle.dispatch(markOver(handle.getDoc(), C, "tone", pid("m", 1), "warn", calloutSchema));
  const after = root.querySelector("section")!;
  expect(after).not.toBe(section);
  expect(after.getAttribute("data-tone")).toBe("warn");
  expect(textIn(after)).toBe(caretText);
  expect(after.querySelector(":scope > p")).toBe(kid);
  expect(handle.selectionOffsets()).toEqual(before);
  expect(window.getSelection()!.anchorNode).toBe(caretText);
});

test("changing an attribute the view is handed replaces the element even when it draws nothing for it; one the entry does not declare keeps it", () => {
  handle = mount(root, calloutDoc(), { schema: calloutSchema, views: [...kit.views, callout] });
  const section = root.querySelector("section")!;
  handle.dispatch(markOver(handle.getDoc(), C, "collapsed", pid("m", 1), true, calloutSchema));
  expect(root.querySelector("section")).not.toBe(section);
  handle.destroy();
  const toneOnly = view(defineBlock("callout", { contains: ["paragraph"], attrs: { tone: ["info", "warn"] } }), () => document.createElement("section"));
  handle = mount(root, calloutDoc(), { schema: calloutSchema, views: [...kit.views, toneOnly] });
  const kept = root.querySelector("section")!;
  handle.dispatch(markOver(handle.getDoc(), C, "collapsed", pid("m", 1), true, calloutSchema));
  expect(root.querySelector("section")).toBe(kept);
});

test("retyping a paragraph to a heading keeps the caret's text node and the selection", () => {
  handle = mount(root, doc(marker(P, "paragraph"), text(pid("p", 1), "hello")));
  const caretText = textIn(root.querySelector("p")!);
  caretAt(caretText, 3);
  const before = handle.selectionOffsets();
  handle.run(setBlockType(defaultBlocks.heading));
  const h1 = root.querySelector("h1")!;
  expect(root.querySelector("p")).toBeNull();
  expect(handle.selectionOffsets()).toEqual(before);
  expect(textIn(h1)).toBe(caretText);
});

// A schema whose root also holds a list item, so a task item and a paragraph sit at one level.
const flat = createSchema({ name: "flat", version: 1, textBlock: "paragraph", root: [...schemaOf(kit).data.root, "list-item"], use: kitDefinitions });

test("a checked task item turned into a paragraph leaves no checkbox, class or data-z-checked behind and keeps its text", () => {
  const T = pid("t", 0);
  const d0 = doc(marker(T, "list-item"), text(pid("t", 1), "todo"));
  handle = mount(root, applyOp(d0, markOver(d0, T, "checked", pid("m", 0), true)), { schema: flat });
  const li = root.querySelector("li")!;
  expect(li.getAttribute("data-z-checked")).toBe("true");
  const caretText = textIn(li);
  caretAt(caretText, 2);
  handle.run(setBlockType(defaultBlocks.paragraph));
  const p = root.querySelector("p")!;
  expect(p.outerHTML).toBe(`<p data-z="t:0" id="${p.id}">todo</p>`);
  expect(root.querySelector("input")).toBeNull();
  expect(textIn(p)).toBe(caretText);
});

test("paragraph to details moves the text into the summary; details to paragraph moves it out, and the toggle does not travel", () => {
  handle = mount(root, doc(marker(P, "paragraph"), text(pid("p", 1), "hello")));
  const caretText = textIn(root.querySelector("p")!);
  caretAt(caretText, 1);
  handle.run(setBlockType(defaultBlocks.details));
  const details = root.querySelector("[data-z-details]")!;
  const summary = details.querySelector(":scope > [data-z-details-summary]")!;
  expect(summary.textContent).toBe("hello");
  expect(details.querySelectorAll(":scope > [data-z-details-toggle]").length).toBe(1);
  expect(Array.from(summary.childNodes).includes(caretText)).toBe(true);
  caretAt(caretText, 1);
  handle.run(setBlockType(defaultBlocks.paragraph));
  const p = root.querySelector("p")!;
  expect(root.querySelector("[data-z-details], [data-z-details-summary], [data-z-details-toggle]")).toBeNull();
  expect(p.childNodes.length).toBe(1);
  expect(p.firstChild).toBe(caretText);
});

test("details to paragraph carries an island in the summary across, element and all", () => {
  const R = pid("r", 0), K0 = pid("k", 9);
  const cell = doc(marker(pid("m", 0), "paragraph"), text(pid("x", 0), "A"));
  const d = doc(marker(P, "details"), text(pid("p", 1), "hi"), tableIsland(pid("t", 0), [R], [K0], { [cellKey(R, K0)]: cell }));
  handle = mount(root, d, { views: [...kit.views, table], schema: testSchema });
  const shell = root.querySelector("[data-z-details] > [data-z-details-summary] > table")!;
  caretAt(textIn(root.querySelector("[data-z-details-summary]")!), 1);
  handle.run(setBlockType(defaultBlocks.paragraph));
  expect(root.querySelector("p > table")).toBe(shell);
  expect(shell.textContent).toBe("A");
});

test("checking a task and changing an ordered list's start replace the li and ol elements; the caret's text node, the selection and the child blocks stay", () => {
  const O = pid("o", 0), I = pid("i", 0), L = pid("l", 0), T = pid("t", 0);
  let d = doc(marker(O, "ordered-list"), marker(I, "list-item", {}, O), text(pid("i", 1), "one"), marker(L, "list"), marker(T, "list-item", {}, L), text(pid("t", 1), "todo"));
  d = applyOp(d, markOver(d, T, "checked", pid("m", 0), false));
  handle = mount(root, d);
  const ol = root.querySelector("ol")!;
  const item = ol.querySelector("li")!;
  const task = root.querySelector("li[data-z-checked]")!;
  const caretText = textIn(task);
  caretAt(caretText, 2);
  const before = handle.selectionOffsets();
  handle.dispatch(markOver(handle.getDoc(), T, "checked", pid("m", 1), true));
  handle.dispatch(markOver(handle.getDoc(), O, "start", pid("m", 2), 4));
  const taskAfter = root.querySelector("li[data-z-checked]")!;
  expect(taskAfter).not.toBe(task);
  expect(taskAfter.getAttribute("data-z-checked")).toBe("true");
  expect(textIn(taskAfter)).toBe(caretText);
  expect(handle.selectionOffsets()).toEqual(before);
  expect(window.getSelection()!.anchorNode).toBe(caretText);
  const olAfter = root.querySelector("ol")!;
  expect(olAfter).not.toBe(ol);
  expect(olAfter.getAttribute("start")).toBe("4");
  expect(olAfter.querySelector("li")).toBe(item);
});

test("an unknown block type and a listed block entry with no view draw a div with their text and children, and typing in one works", () => {
  const plain: Block = { definition: defineBlock("plain", { contains: ["paragraph"] }) };
  const schema = createSchema({ name: "t", version: 1, textBlock: "paragraph", use: [kitDefinitions, plain.definition] });
  const X = pid("x", 0);
  const d = doc(marker(C, "plain"), text(pid("c", 1), "own"), marker(K, "paragraph", {}, C), text(pid("k", 1), "kid"), marker(X, "nope"), text(pid("x", 1), "odd"));
  expect(renderInert(project(d)).innerHTML).toContain(`<div data-block-type="nope" data-z="x:0"`);
  handle = mount(root, d, { schema, views: [...kit.views, plain] });
  const div = root.querySelector<HTMLElement>('div[data-block-type="plain"]')!;
  expect(div.firstChild!.textContent).toBe("own");
  expect(div.querySelector(":scope > p")!.textContent).toBe("kid");
  caretAt(textIn(div), 3);
  handle.insertText("!");
  expect(root.querySelector('div[data-block-type="plain"]')!.firstChild!.textContent).toBe("own!");
});

test("views: [table] draws every block as the div, and nothing throws", () => {
  const d = doc(marker(P, "paragraph"), text(pid("p", 1), "a"), marker(pid("l", 0), "list"), marker(pid("i", 0), "list-item", {}, pid("l", 0)), text(pid("i", 1), "b"));
  expect(() => { handle = mount(root, d, { views: [table], schema: testSchema }); }).not.toThrow();
  expect(Array.from(root.children).map((el) => el.outerHTML.slice(0, el.outerHTML.indexOf(" data-z=")))).toEqual(['<div data-block-type="paragraph"', '<div data-block-type="list"']);
  expect(root.querySelector('div[data-block-type="list"] > div[data-block-type="list-item"]')!.textContent).toBe("b");
});

test("what a block view puts in its element stays there, before the block's text, and is not read as text", () => {
  const full = view(defineBlock("paragraph"), () => Object.assign(document.createElement("p"), { textContent: "x" }));
  const { root: out, map } = render(project(doc(marker(P, "paragraph"), text(pid("p", 1), "a"))), { views: [full] });
  const p = out.querySelector("p")!;
  expect(p.textContent).toBe("xa");
  expect(map.blocks.get(p)!.inlines.map((i) => i.node.textContent)).toEqual(["a"]);
});

test("mount refuses a listed block the schema does not declare, declares with different attributes, or that is listed twice, and leaves the element untouched", () => {
  root.innerHTML = "<p>host content</p>";
  const before = root.outerHTML;
  const d = doc(marker(P, "paragraph"), text(pid("p", 1), "a"));
  expect(() => { handle = mount(root, d, { views: [callout] }); })
    .toThrow('mount: block "callout" is listed but the schema does not declare it');
  const wide = view(defineBlock("code", { attrs: { lang: "number" } }), () => document.createElement("pre"));
  expect(() => { handle = mount(root, d, { views: [wide] }); })
    .toThrow('mount: block "code" is declared differently in the schema');
  expect(() => { handle = mount(root, d, { views: [...kit.views, view(defaultBlocks.paragraph, () => document.createElement("p"))] }); })
    .toThrow('mount: block "paragraph" is listed twice');
  expect(root.outerHTML).toBe(before);
});

test("a schema that gives paragraph one more attribute still draws <p> with no views, and accepts the default views", () => {
  const wider = createSchema({
    name: "t", version: 1, textBlock: "paragraph",
    use: [defineBlock("paragraph", { attrs: { align: "string" } }), kitDefinitions.filter((d) => !(d.kind === "block" && d.name === "paragraph"))],
  });
  const d = doc(marker(P, "paragraph"), text(pid("p", 1), "a"));
  handle = mount(root, d, { schema: wider });
  expect(root.querySelector("p")!.textContent).toBe("a");
  handle.destroy();
  handle = mount(root, d, { schema: wider, views: [...kit.views] });
  expect(root.querySelector("p")!.textContent).toBe("a");
});

const without = (name: string) => kitDefinitions.filter((d) => !(d.kind === "block" && d.name === name));

test("with views omitted, a schema that declares list-item without checked still draws <li>", () => {
  const fewer = createSchema({ name: "t", version: 1, textBlock: "paragraph", use: [without("list-item"), defineBlock("list-item", { contains: ["paragraph"], defaultContainer: "list" })] });
  const L = pid("l", 0), I = pid("i", 0);
  handle = mount(root, doc(marker(L, "list"), marker(I, "list-item", {}, L), text(pid("i", 1), "x")), { schema: fewer });
  expect(root.querySelector("ul > li")!.textContent).toBe("x");
});

test("a passed [...kit.views] is accepted by a schema that declares code without lang", () => {
  const fewer = createSchema({ name: "t", version: 1, textBlock: "paragraph", root: [...schemaOf(kit).data.root], use: [without("code"), defineBlock("code")] });
  handle = mount(root, doc(marker(P, "code"), text(pid("p", 1), "x")), { schema: fewer, views: [...kit.views] });
  expect(root.querySelector("pre")!.textContent).toBe("x");
});

test("two host block types whose views draw the same bare <section> do not share an element when one is retyped to the other", () => {
  const same = (name: string) => view(defineBlock(name), () => document.createElement("section"));
  const [one, two] = [same("one"), same("two")];
  const schema = createSchema({ name: "t", version: 1, textBlock: "paragraph", root: [...schemaOf(kit).data.root, "one", "two"], use: [kitDefinitions, one.definition, two.definition] });
  handle = mount(root, doc(marker(P, "one"), text(pid("p", 1), "hello")), { schema, views: [...kit.views, one, two] });
  const before = root.querySelector("section")!;
  caretAt(textIn(before), 1);
  handle.run(setBlockType(two.definition));
  expect(root.querySelector("section")).not.toBe(before);
});

test("a details block's own text is not read from a child block whose view draws a <div>", () => {
  const box = view(defineBlock("box", { contains: ["paragraph", "note"] }), () => document.createElement("section"));
  const note = view(defineBlock("note"), () => document.createElement("div"));
  const schema = createSchema({ name: "t", version: 1, textBlock: "paragraph", root: [...schemaOf(kit).data.root, "box"], use: [without("details"), defineBlock("details", { contains: ["paragraph", "note"] }), box.definition, note.definition] });
  const d = doc(marker(C, "box"), text(pid("c", 1), "own"), marker(K, "note", {}, C), text(pid("k", 1), "kid"));
  handle = mount(root, d, { schema, views: [...kit.views, box, note] });
  const kid = root.querySelector("div[data-z]")!;
  const kidText = textIn(kid);
  caretAt(textIn(root.querySelector("section")!), 1);
  handle.run(setBlockType(schema.block("details")!));
  const details = root.querySelector("[data-z-details]")!;
  expect(details.querySelector(":scope > [data-z-details-summary]:not([data-z])")!.textContent).toBe("own");
  expect(details.querySelector(":scope > div[data-z]")).toBe(kid);
  expect(textIn(kid)).toBe(kidText);
});

test("block and mark views are called on their entry, so a method that uses this works", () => {
  const block: Block = { definition: defaultBlocks.paragraph, view() { return Object.assign(document.createElement("section"), { title: this.definition.name }); } };
  const mark: Mark<undefined> = { definition: defaultMarks.bold, view() { return Object.assign(document.createElement("mark"), { title: this.definition.name }); } };
  let d = doc(marker(P, "paragraph"), text(pid("p", 1), "ab"));
  d = applyOp(d, addMark(d, 1, 3, "bold", pid("m", 0), true));
  const { root: out } = render(project(d), { views: [block, mark] });
  expect(out.querySelector("section")!.title).toBe("paragraph");
  expect(out.querySelector("mark")!.title).toBe("bold");
});

test("a shadow container uses the listed view of its type", () => {
  const list = view(defaultBlocks.list, () => Object.assign(document.createElement("ul"), { className: "mine" }));
  const views = [list, ...kit.views.filter((v) => !(v.definition.kind === "block" && v.definition.name === "list"))];
  const d = doc(marker(pid("i", 0), "list-item"), text(pid("i", 1), "loose"));
  const { root: out } = render(project(d), { views });
  expect(out.querySelector("ul.mine[data-z-shadow] > li")!.textContent).toBe("loose");
});

test("a stored value that does not fit the entry's declaration never reaches the block view: bare render and mount", () => {
  // Read with a schema that declares callout loosely, so the tree carries the misfits.
  const loose = createSchema({ name: "t", version: 1, textBlock: "paragraph", use: [kitDefinitions, defineBlock("callout", { contains: ["paragraph"], attrs: { tone: "string", collapsed: "string", extra: "string" } })] });
  let d = doc(marker(C, "callout"), text(pid("c", 1), "a"));
  d = applyOp(d, markOver(d, C, "tone", pid("m", 0), "loud", loose));
  d = applyOp(d, markOver(d, C, "collapsed", pid("m", 1), "yes", loose));
  d = applyOp(d, markOver(d, C, "extra", pid("m", 2), "x", loose));
  seen.length = 0;
  render(project(d, undefined, { schema: loose }), { views: [callout] });
  expect(seen).toEqual([{}]);
  seen.length = 0;
  handle = mount(root, d, { schema: calloutSchema, views: [...kit.views, callout] });
  expect(seen).toEqual([{}]);
  expect(root.querySelector("section")!.hasAttribute("data-tone")).toBe(false);
});

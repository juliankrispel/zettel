// @vitest-environment jsdom
import { test, expect, afterEach } from "vitest";
import { doc, marker, island, inlineObject, text, pid, applyOp, createSchema, defineInlineObject, defineIsland, type Doc } from "@zettel/model";
import { schemaOf } from "@zettel/editor";
import { kit } from "@zettel/kit";
import { addMark, project } from "@zettel/test-islands/bound";
import { islandSlotDocs } from "@zettel/projection";
import { figure } from "@zettel/island-figure";
import { kitDefinitions, table } from "@zettel/test-islands";
import { render, renderInert } from "./render.js";
import { reconcile } from "./reconcile.js";
import { mount, type MountHandle } from "./mount.js";
import type { InlineObject, Island } from "./islands/island-view.js";

// `views` is a value handed to each entry point. The island type below is declared only by the
// test, so a view reaches the DOM only through the option.

const NOTE_ID = pid("note", 0);
const NOTE_ZID = `${NOTE_ID.peer}:${NOTE_ID.counter}`;
const note: Island = { definition: defineIsland("x-note"), view: () => document.createElement("aside") };
const views = [note];
const noteSchema = createSchema({ name: "t", version: 1, textBlock: "paragraph", use: [kitDefinitions, note.definition] });

const noteDoc = (type = "x-note"): Doc =>
  doc(marker(pid("p", 0), "paragraph"), island(NOTE_ID, type, {}, {}));

let handle: MountHandle | undefined;
afterEach(() => { handle?.destroy(); handle = undefined; });

test("render(tree, { views }) draws the view, and core stamps data-z-island on it", () => {
  const d = noteDoc();
  const { root } = render(project(d), { views });
  const asides = root.querySelectorAll("aside");
  expect(asides.length).toBe(1);
  expect(asides[0]!.getAttribute("data-z-island")).toBe(NOTE_ZID);
});

test("reconcile(root, tree, prev, { views }) draws the view, and core stamps data-z-island on it", () => {
  const d = noteDoc();
  const root = document.createElement("div");
  reconcile(root, project(d), undefined, { views });
  const asides = root.querySelectorAll("aside");
  expect(asides.length).toBe(1);
  expect(asides[0]!.getAttribute("data-z-island")).toBe(NOTE_ZID);
});

test("mount(root, doc, { views }) draws the view, and core stamps data-z-island on it", () => {
  const root = document.createElement("div");
  document.body.appendChild(root);
  handle = mount(root, noteDoc(), { views, schema: noteSchema });
  const asides = root.querySelectorAll("aside");
  expect(asides.length).toBe(1);
  expect(asides[0]!.getAttribute("data-z-island")).toBe(NOTE_ZID);
  root.remove();
});

test("renderInert(tree, { views }) draws the view", () => {
  const d = noteDoc();
  expect(renderInert(project(d), { views }).querySelectorAll("aside").length).toBe(1);
});

test("without views, no entry point draws the island's view", () => {
  const d = noteDoc();
  expect(render(project(d)).root.querySelectorAll("aside").length).toBe(0);
  expect(renderInert(project(d)).querySelectorAll("aside").length).toBe(0);
  const rec = document.createElement("div");
  reconcile(rec, project(d));
  expect(rec.querySelectorAll("aside").length).toBe(0);
  const root = document.createElement("div");
  document.body.appendChild(root);
  handle = mount(root, d, { schema: noteSchema });
  expect(root.querySelectorAll("aside").length).toBe(0);
  root.remove();
});

test("core stamps contenteditable=\"false\" on the element a view returns, even a bare <aside>", () => {
  const d = noteDoc();
  const { root } = render(project(d), { views });
  expect(root.querySelector("aside")!.getAttribute("contenteditable")).toBe("false");
});

test("an island type named like an Object.prototype member, with no view, draws the placeholder and does not throw", () => {
  const d = noteDoc("constructor");
  const { root } = render(project(d), { views });
  expect(root.querySelectorAll("aside").length).toBe(0);
  expect(root.textContent).toBe("￼");
});

test("mount throws when a listed island is not in the schema", () => {
  const root = document.createElement("div");
  root.innerHTML = "<p>host content</p>";
  root.setAttribute("data-host", "yes");
  const before = root.outerHTML;
  expect(() => { handle = mount(root, noteDoc(), { views: [figure], schema: schemaOf(kit) }); })
    .toThrow('mount: island "figure" is listed but the schema does not declare it');
  expect(root.outerHTML).toBe(before);
});

test("mount refuses a listed island that declares an attribute the schema does not: its view could write one nothing reads", () => {
  const root = document.createElement("div");
  const wide: Island = { definition: defineIsland("x-note", { attrs: { width: "number" } }), view: note.view };
  expect(() => { handle = mount(root, noteDoc(), { views: [wide], schema: noteSchema }); })
    .toThrow('mount: island "x-note" is declared differently in the schema');
});

const stringWidth = defineIsland("x-note", { attrs: { width: "string" } });
const wideNote = createSchema({ name: "t", version: 1, textBlock: "paragraph", use: [kitDefinitions, stringWidth] });
const wideDoc = (): Doc => doc(marker(pid("p", 0), "paragraph"), island(NOTE_ID, "x-note", { width: "wide" }, {}));

test("bare render hands an island view an attribute that does not fit its entry's declaration as absent", () => {
  const got: unknown[] = [];
  const entry: Island = { definition: defineIsland("x-note", { attrs: { width: "number" } }), view: (node) => { got.push(node.attrs); return document.createElement("aside"); } };
  render(project(wideDoc(), undefined, { schema: wideNote }), { views: [entry] });
  expect(got).toEqual([{}]);
});

test("bare render hands an island view a node equal to the projected one when every attribute it carries fits its entry's declaration", () => {
  const got: unknown[] = [];
  const entry: Island = { definition: defineIsland("x-note", { attrs: { width: "string" }, props: { width: "string" } }), view: (node) => { got.push(node); return document.createElement("aside"); } };
  const tree = project(wideDoc(), undefined, { schema: wideNote });
  render(tree, { views: [entry] });
  const node = tree.children.flatMap((c) => (c.kind === "block" ? c.inline : [])).find((i) => i.kind === "island");
  expect(got).toEqual([node]);
});

test("islandSlotDocs on the node an island view is handed is the island run's own slots", () => {
  const body = doc(marker(pid("b", 0), "paragraph"), text(pid("b", 1), "in"));
  const d = doc(marker(pid("p", 0), "paragraph"), island(NOTE_ID, "x-note", { width: "wide" }, { body }));
  const got: unknown[] = [];
  const entry: Island = { definition: defineIsland("x-note", { attrs: { width: "number" } }), view: (node) => { got.push(islandSlotDocs(node)); return document.createElement("aside"); } };
  render(project(d, undefined, { schema: wideNote }), { views: [entry] });
  const run = [...d.store.runs()].find((r) => r.kind === "island");
  expect(got.length).toBe(1);
  expect(got[0]).toBe(run!.kind === "island" ? run!.slots : undefined);
});

test("mount accepts a listed island when the schema declares it with one more attribute", () => {
  const root = document.createElement("div");
  const wider = createSchema({ name: "t", version: 1, textBlock: "paragraph", use: [kitDefinitions, defineIsland("x-note", { attrs: { width: "number" } })] });
  handle = mount(root, noteDoc(), { views: [note], schema: wider });
  expect(root.querySelectorAll("aside").length).toBe(1);
});

test("mount throws when the schema declares a listed island's attribute with a different type", () => {
  const root = document.createElement("div");
  root.innerHTML = "<p>host content</p>";
  const before = root.outerHTML;
  const wide: Island = { definition: defineIsland("x-note", { attrs: { width: "number" } }), view: note.view };
  const stringWidth = createSchema({ name: "t", version: 1, textBlock: "paragraph", use: [kitDefinitions, defineIsland("x-note", { attrs: { width: "string" } })] });
  expect(() => { handle = mount(root, noteDoc(), { views: [wide], schema: stringWidth }); })
    .toThrow('mount: island "x-note" is declared differently in the schema');
  expect(root.outerHTML).toBe(before);
});

test("mount checks a listed island's props as it checks its attributes: a different type, or one the schema does not declare, is refused", () => {
  const root = document.createElement("div");
  const numberSrc: Island = { definition: defineIsland("x-note", { props: { src: "number" } }), view: note.view };
  const stringSrc = createSchema({ name: "t", version: 1, textBlock: "paragraph", use: [kitDefinitions, defineIsland("x-note", { props: { src: "string" } })] });
  expect(() => { handle = mount(root, noteDoc(), { views: [numberSrc], schema: stringSrc }); })
    .toThrow('mount: island "x-note" is declared differently in the schema');
  expect(() => { handle = mount(root, noteDoc(), { views: [numberSrc], schema: noteSchema }); })
    .toThrow('mount: island "x-note" is declared differently in the schema');
  // The schema may declare one more prop than the view, as with attributes.
  handle = mount(root, noteDoc(), { views: [note], schema: stringSrc });
  expect(root.querySelectorAll("aside").length).toBe(1);
});

test("mount's check treats an island named like an Object.prototype member as undeclared", () => {
  for (const name of ["constructor", "toString"]) {
    const root = document.createElement("div");
    const odd: Island = { definition: defineIsland(name), view: note.view };
    expect(() => { handle = mount(root, noteDoc(), { views: [odd], schema: noteSchema }); })
      .toThrow(`mount: island "${name}" is listed but the schema does not declare it`);
  }
});

test("mount throws when an island is listed twice", () => {
  const root = document.createElement("div");
  const before = root.outerHTML;
  const again: Island = { definition: defineIsland("x-note"), view: note.view };
  expect(() => { handle = mount(root, noteDoc(), { views: [note, again], schema: noteSchema }); })
    .toThrow('mount: island "x-note" is listed twice');
  expect(root.outerHTML).toBe(before);
});

test("views: [table] draws no default view: bold text is plain, a mention is the placeholder, and nothing throws", () => {
  let d = doc(marker(pid("p", 0), "paragraph"), text(pid("t", 0), "ab"), inlineObject(pid("o", 0), "mention", { seat: "nik" }));
  d = applyOp(d, addMark(d, 1, 3, "bold", pid("m", 0), true));
  // `mention` is declared here, so the placeholder is what a declared inline object with no listed
  // view draws, not what an undeclared one does.
  const schema = createSchema({ name: "t", version: 1, textBlock: "paragraph", use: [kitDefinitions, table.definition, defineInlineObject("mention")] });
  const root = document.createElement("div");
  document.body.appendChild(root);
  expect(() => { handle = mount(root, d, { views: [table], schema }); }).not.toThrow();
  expect(root.querySelector('div[data-block-type="paragraph"]')!.innerHTML).toBe("ab￼");
  root.remove();
});

test("mount names the kind it refuses: an inline object the schema does not declare", () => {
  const root = document.createElement("div");
  const date: InlineObject = { definition: defineInlineObject("date"), view: () => document.createElement("time") };
  expect(() => { handle = mount(root, noteDoc(), { views: [date], schema: noteSchema }); })
    .toThrow('mount: inline-object "date" is listed but the schema does not declare it');
});

test("a schema island with no listed view is drawn as the placeholder", () => {
  const root = document.createElement("div");
  document.body.appendChild(root);
  handle = mount(root, noteDoc(), { views: [], schema: noteSchema });
  expect(root.querySelectorAll("aside").length).toBe(0);
  expect(root.textContent).toBe("￼");
  root.remove();
});

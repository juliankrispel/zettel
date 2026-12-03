// @vitest-environment jsdom
// The editor "batteries" contract: createEditor passes the built-in islands (table, figure,
// file), so an app using `@zettel/editor` gets working islands with no setup; a host's `views`
// list replaces them. An UNKNOWN island type never crashes mount/render.
import { test, expect } from "vitest";
import { doc, marker, text, island, pid, requireIsland, tx, setIslandAttr, spliceAt, attributesAt, applyOp, defaultSchema, defineBlock, defineIsland, defineMark, type Doc } from "@zettel/model";
import { project, type BlockNode, type IslandNode } from "@zettel/projection";
import { tableIsland, cellKey, table } from "@zettel/island-table";
import { file } from "@zettel/island-figure";
import { createEditor, editorSchema, builtinViews, view, type Island, type IslandView, type Mark } from "./index.js";
import { serialize, deserialize } from "./serialize.js";
import { addMark } from "@zettel/test-islands/bound";

const widthAttr = (d: Doc): unknown =>
  (project(d, undefined, { schema: editorSchema }).children[0] as BlockNode).inline.find((i): i is IslandNode => i.kind === "island")!.attrs["width"];

const ISLAND = pid("t", 0);
const ROW0 = pid("r", 0);
const COL0 = pid("c", 0);

// A valid editor seed: a paragraph marker followed by a 1x1 table island (mirrors
// view-dom's mount.table.test.ts oneByOneTableDoc -- an island renders inline within its
// block, so it needs its own marker to be a well-formed top-level block).
const oneByOneTableDoc = (): Doc => {
  const cell = doc(marker(pid("m", 0), "paragraph"), text(pid("x", 0), "A"));
  const t = tableIsland(ISLAND, [ROW0], [COL0], { [cellKey(ROW0, COL0)]: cell });
  return doc(marker(pid("p", 0), "paragraph"), t);
};

test("PIN A: an island type with no view renders the ￼ placeholder and never throws", () => {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const unknownDoc: Doc = doc(marker(pid("p", 0), "paragraph"), island(pid("z", 0), "nope", {}, {}));
  expect(() => {
    const editor = createEditor({ doc: unknownDoc });
    editor.mount(el);
  }).not.toThrow();
  expect(el.textContent).toContain("￼"); // ￼ object replacement character
  el.remove();
});

const noteView: IslandView = () => {
  const el = document.createElement("aside");
  el.textContent = "a note";
  return el;
};

// A host-defined island with one attribute, drawn as an <aside> carrying it.
const CALLOUT = pid("n", 0);
const callout: Island = {
  definition: defineIsland("callout", { attrs: { tone: "string" } }),
  view: (node) => {
    const el = document.createElement("aside");
    el.setAttribute("data-tone", String(node.attrs["tone"]));
    return el;
  },
};

const asset = `assets/${"a".repeat(64)}`;
const threeIslandsDoc = (): Doc => {
  const cell = doc(marker(pid("m", 0), "paragraph"), text(pid("x", 0), "A"));
  return doc(
    marker(pid("p", 0), "paragraph"),
    tableIsland(ISLAND, [ROW0], [COL0], { [cellKey(ROW0, COL0)]: cell }),
    island(pid("f", 0), "figure", { asset: `${asset}.png` }, {}),
    island(pid("b", 0), "file", { asset: `${asset}.bin`, name: "a.bin", bytes: 3 }, {}),
  );
};
const placeholders = (el: HTMLElement): number => [...(el.textContent ?? "")].filter((c) => c === "￼").length;

test("a host-defined island passed with no schema is drawn, its attribute shows, and undo restores it without touching neighbouring text", () => {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const seed = doc(marker(pid("p", 0), "paragraph"), text(pid("a", 0), "a"), island(CALLOUT, "callout", { tone: "info" }, {}));
  const editor = createEditor({ doc: seed, views: [callout] }).mount(el);
  try {
    expect(el.querySelector("aside")?.getAttribute("data-tone")).toBe("info");
    editor.dispatchRoot(setIslandAttr(CALLOUT, "tone", "warn", pid("h", 1)));
    expect(el.querySelector("aside")?.getAttribute("data-tone")).toBe("warn");
    editor.dispatchRoot(spliceAt(editor.doc, 3, 0, [text(pid("h", 2), "b")]));
    editor.undo();
    editor.undo();
    expect(el.querySelector("aside")?.getAttribute("data-tone")).toBe("info");
    editor.redo();
    editor.redo();
    expect(el.querySelector("aside")?.getAttribute("data-tone")).toBe("warn");
    expect(attributesAt(editor.doc, 1)["tone"]).toBeUndefined();
    expect(attributesAt(editor.doc, 3)["tone"]).toBeUndefined();
  } finally { editor.destroy(); el.remove(); }
});

test("createEditor({ views: [] }) draws a table, a figure and a file card as placeholders, under a schema with no figure", () => {
  const el = document.createElement("div");
  document.body.appendChild(el);
  let editor: ReturnType<typeof createEditor> | undefined;
  expect(() => { editor = createEditor({ doc: threeIslandsDoc(), views: [] }).mount(el); }).not.toThrow();
  expect(placeholders(el)).toBe(3);
  expect(el.querySelector("table, figure, .file-element")).toBeNull();
  expect(Object.hasOwn(editor!.schema.data.islands, "figure")).toBe(false);
  editor!.destroy();
  el.remove();
});

test("createEditor({ views: [table] }) draws an editable table and a figure as a placeholder", () => {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const editor = createEditor({ doc: threeIslandsDoc(), views: [table] }).mount(el);
  try {
    expect(el.querySelector("table")).not.toBeNull();
    expect(el.querySelector("figure, .file-element")).toBeNull();
    expect(placeholders(el)).toBe(2);
    const td = el.querySelector<HTMLElement>("td[data-z-slot]")!;
    const range = document.createRange();
    range.setStart(td.querySelector('div[data-block-type="paragraph"]')!.firstChild!, 1);
    range.collapse(true);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    td.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data: "Z", cancelable: true, bubbles: true }));
    expect(el.querySelector("td")!.textContent).toBe("AZ");
  } finally { editor.destroy(); el.remove(); }
});

test("with no schema option the editor's schema declares exactly the listed islands", () => {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const editor = createEditor({ views: [table, callout] }).mount(el);
  const built = editor.schema;
  editor.destroy();
  expect(Object.keys(built.data.islands).sort()).toEqual(["callout", "table"]);
  expect([built.name, built.version, built.textBlock]).toEqual([editorSchema.name, editorSchema.version, editorSchema.textBlock]);
  expect(Object.keys(editorSchema.data.islands).sort()).toEqual(["figure", "file", "table"]);
  el.remove();
});

test("a host adds an island to the built-ins", () => {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const seed = doc(marker(pid("p", 0), "paragraph"), island(CALLOUT, "callout", { tone: "info" }, {}), island(pid("f", 0), "figure", { asset: `${asset}.png` }, {}));
  const editor = createEditor({ doc: seed, views: [...builtinViews, callout] }).mount(el);
  expect(el.querySelector("aside")?.getAttribute("data-tone")).toBe("info");
  expect(el.querySelector("figure img")).not.toBeNull();
  expect(Object.keys(editor.schema.data.islands).sort()).toEqual(["callout", "figure", "file", "table"]);
  editor.destroy();
  el.remove();
});

test("with a host schema and no views option nothing is listed: a table in the document is a placeholder and nothing throws", () => {
  const el = document.createElement("div");
  document.body.appendChild(el);
  let editor: ReturnType<typeof createEditor> | undefined;
  expect(() => { editor = createEditor({ doc: oneByOneTableDoc(), schema: editorSchema }).mount(el); }).not.toThrow();
  expect(el.querySelector("table")).toBeNull();
  expect(placeholders(el)).toBe(1);
  editor!.destroy();
  el.remove();
});

test("two editors created with no options share one schema object", () => {
  expect(createEditor().schema).toBe(createEditor().schema);
  expect(createEditor().schema).toBe(editorSchema);
});

test("createEditor with a host schema lacking a listed island throws at mount and leaves the element untouched", () => {
  const el = document.createElement("div");
  el.innerHTML = "<p>host</p>";
  const before = el.outerHTML;
  const editor = createEditor({ doc: oneByOneTableDoc(), schema: defaultSchema, views: [table] });
  expect(() => editor.mount(el)).toThrow('mount: island "table" is listed but the schema does not declare it');
  expect(el.outerHTML).toBe(before);
});

test("createEditor draws a table, a figure and a file card with no option", () => {
  const asset = `assets/${"a".repeat(64)}`;
  const seed = doc(
    marker(pid("p", 0), "paragraph"),
    island(pid("f", 0), "figure", { asset: `${asset}.png` }, {}),
    island(pid("b", 0), "file", { asset: `${asset}.bin`, name: "a.bin", bytes: 3 }, {}),
  );
  const el = document.createElement("div");
  document.body.appendChild(el);
  const editor = createEditor({ doc: seed }).mount(el);
  expect(el.querySelector("figure img")).not.toBeNull();
  expect(el.querySelector(".file-element a.file-download")).not.toBeNull();
  editor.destroy();
  const withTable = createEditor({ doc: oneByOneTableDoc() }).mount(el);
  expect(el.querySelector("table")).not.toBeNull();
  withTable.destroy();
  el.remove();
});

test("a host view replaces a built-in one: a file card drawn by the host's view", () => {
  const seed = doc(marker(pid("p", 0), "paragraph"), island(pid("b", 0), "file", { asset: `assets/${"a".repeat(64)}.bin`, name: "a.bin", bytes: 3 }, {}));
  const el = document.createElement("div");
  document.body.appendChild(el);
  const editor = createEditor({ doc: seed, views: [{ definition: file.definition, view: noteView }] }).mount(el);
  expect(el.querySelector("aside")).not.toBeNull();
  expect(el.querySelector(".file-element")).toBeNull();
  editor.destroy();
  el.remove();
});

test("resizing a nested image dispatches into its caption and undo restores it", () => {
  const outer = pid("image", 1), inner = pid("image", 3);
  const asset = `assets/${"a".repeat(64)}.png`;
  const nested = doc(marker(pid("image", 2), "paragraph"), island(inner, "figure", { asset }, {}));
  const seed = doc(marker(pid("image", 0), "paragraph"), island(outer, "figure", { asset }, { caption: nested }));
  const el = document.createElement("div");
  document.body.append(el);
  const editor = createEditor({ doc: seed }).mount(el);
  try {
    const figure = el.querySelector<HTMLElement>("figcaption figure")!;
    Object.defineProperty(figure, "clientWidth", { value: 600 });
    figure.querySelector("img")!.getBoundingClientRect = () => ({ width: 200 }) as DOMRect;
    figure.querySelector(".figure-resize")!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    const caption = () => requireIsland(editor.doc, outer).island.slots["caption"]!;
    expect(widthAttr(caption())).toBe(190);
    expect(widthAttr(editor.doc)).toBeUndefined();
    editor.undo();
    expect(widthAttr(caption())).toBeUndefined();
  } finally { editor.destroy(); el.remove(); }
});

const boldDoc = (): Doc => {
  const d = doc(marker(pid("p", 0), "paragraph"), text(pid("a", 0), "ab"));
  return applyOp(d, addMark(d, 1, 3, "bold", pid("m", 0), true));
};
const paragraphHtml = (opts: Parameters<typeof createEditor>[0], selector = "p"): string => {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const editor = createEditor({ doc: boldDoc(), ...opts }).mount(el);
  try { return el.querySelector(selector)!.innerHTML; } finally { editor.destroy(); el.remove(); }
};

test("createEditor draws marks with the built-in views when given no option, and with the default views a host schema declares", () => {
  expect(paragraphHtml({})).toBe("<strong>ab</strong>");
  expect(paragraphHtml({ schema: defaultSchema })).toBe("<strong>ab</strong>");
});

test("createEditor with views and no schema draws exactly those: islands alone draw no bold", () => {
  expect(paragraphHtml({ views: [callout] }, 'div[data-block-type="paragraph"]')).toBe("ab");
});

test("with no schema option a listed host mark is declared once beside the default definitions, even one named like a default", () => {
  const highlight: Mark = { definition: defineMark("highlight", { expands: true }), view: () => document.createElement("mark") };
  const bold: Mark = { definition: defineMark("bold", { expands: true }), view: () => document.createElement("b") };
  const views = [highlight, bold, ...builtinViews.filter((v) => v.definition.name !== "bold")];
  const editor = createEditor({ views });
  expect(Object.keys(editor.schema.data.marks)).toContain("highlight");
  expect(Object.keys(editor.schema.data.marks).filter((name) => name === "bold")).toHaveLength(1);
  expect(paragraphHtml({ views })).toBe("<b>ab</b>");
});

test("with no schema option a listed host block is declared beside the default definitions and drawn by its view", () => {
  const panel = view(defineBlock("panel", { attrs: { tone: ["info", "warn"] } }), () => document.createElement("section"));
  const el = document.createElement("div");
  document.body.appendChild(el);
  const editor = createEditor({ doc: doc(marker(pid("p", 0), "panel"), text(pid("a", 0), "ab")), views: [...builtinViews, panel] }).mount(el);
  try {
    expect(editor.schema.data.blocks["panel"]!.attrs).toEqual({ tone: ["info", "warn"] });
    expect(Object.keys(editor.schema.data.blocks).filter((name) => name === "paragraph")).toHaveLength(1);
    expect(el.querySelector("section")!.textContent).toBe("ab");
  } finally { editor.destroy(); el.remove(); }
});

test("with no schema option a listed mark that redeclares a default differently is refused", () => {
  const bold: Mark = { definition: defineMark("bold", { expands: false }), view: () => document.createElement("b") };
  expect(() => createEditor({ views: [bold] })).toThrow('createEditor: mark "bold" is declared differently from the default: pass a schema');
});

test("editorSchema is the default schema's vocabulary: same name, version, text block and root", () => {
  expect([editorSchema.name, editorSchema.version, editorSchema.textBlock])
    .toEqual([defaultSchema.name, defaultSchema.version, defaultSchema.textBlock]);
  expect(new Set(editorSchema.data.root)).toEqual(new Set(defaultSchema.data.root));
});

const assetFigureDoc =(): Doc =>
  doc(marker(pid("image", 0), "paragraph"), island(pid("image", 1), "figure", { asset: `assets/${"a".repeat(64)}.png` }, {}));

test("ArrowRight on a top-level figure's resize handle stores the width and draws it, keeps focus on the new handle, and one undo restores automatic width", () => {
  const el = document.createElement("div");
  document.body.append(el);
  const editor = createEditor({ doc: assetFigureDoc() }).mount(el);
  try {
    const figure = el.querySelector<HTMLElement>("figure")!;
    Object.defineProperty(figure, "clientWidth", { value: 600 });
    figure.querySelector("img")!.getBoundingClientRect = () => ({ width: 200 }) as DOMRect;
    figure.querySelector(".figure-resize")!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    expect(widthAttr(editor.doc)).toBe(210);
    expect(el.querySelector("img")!.style.width).toBe("210px");
    expect(document.activeElement === el.querySelector(".figure-resize")).toBe(true);
    editor.undo();
    expect(widthAttr(editor.doc)).toBeUndefined();
    expect(el.querySelector("img")!.style.width).toBe("");
  } finally { editor.destroy(); el.remove(); }
});

test("dragging the resize handle stores the dragged width", () => {
  const el = document.createElement("div");
  document.body.append(el);
  const editor = createEditor({ doc: assetFigureDoc() }).mount(el);
  try {
    const figure = el.querySelector<HTMLElement>("figure")!;
    Object.defineProperty(figure, "clientWidth", { value: 600 });
    figure.querySelector("img")!.getBoundingClientRect = () => ({ width: 200 }) as DOMRect;
    const handle = figure.querySelector<HTMLElement>(".figure-resize")!;
    handle.setPointerCapture = () => {};
    handle.releasePointerCapture = () => {};
    const pointer = (type: string, clientX: number): void => { handle.dispatchEvent(new MouseEvent(type, { clientX, button: 0, bubbles: true, cancelable: true })); };
    pointer("pointerdown", 100);
    pointer("pointermove", 150);
    expect(figure.querySelector("img")!.style.width).toBe("250px");
    pointer("pointerup", 150);
    expect(widthAttr(editor.doc)).toBe(250);
    expect(el.querySelector("img")!.style.width).toBe("250px");
  } finally { editor.destroy(); el.remove(); }
});

test("a host schema without the figure definition stores a peer's width mark and draws the figure as a placeholder", () => {
  const el = document.createElement("div");
  document.body.append(el);
  const editor = createEditor({ doc: assetFigureDoc(), schema: defaultSchema }).mount(el);
  try {
    const peerWidth = tx({ peer: "peer", origin: "remote" }, setIslandAttr(pid("image", 1), "width", 240, pid("peer", 1)));
    expect(() => editor.applyExternal(peerWidth)).not.toThrow();
    expect(editor.doc.markOps.map((m) => [m.type, m.value])).toEqual([["width", 240]]);
    expect(deserialize(serialize(editor.doc)).markOps).toEqual(editor.doc.markOps);
    expect(el.querySelector("figure")).toBeNull();
    expect(placeholders(el)).toBe(1);
  } finally { editor.destroy(); el.remove(); }
});

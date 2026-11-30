// @vitest-environment jsdom
// The editor "batteries" contract (Task 3): createEditor registers the built-in island
// types (table + figure) by default, before the first mount, so an app using
// `@zettel/editor` gets working islands with zero explicit registration. Three things are
// pinned here:
//   1. built-ins-by-default: a table island doc mounts and renders a real <table>, with NO
//      explicit register call anywhere in this test.
//   2. PIN A -- the humane ￼ fallback: an UNKNOWN island type never crashes mount/render.
//   3. PIN B -- idempotent registration: calling registerTableIsland() twice is a safe no-op.
import { test, expect } from "vitest";
import { doc, marker, text, island, pid, requireIsland, tx, setIslandAttr, defaultSchema, type Doc } from "@zettel/model";
import { project, type BlockNode, type IslandNode } from "@zettel/projection";
import { tableIsland, cellKey, registerTableIsland } from "@zettel/island-table";
import { createEditor, editorSchema, type IslandView } from "./index.js";
import { serialize, deserialize } from "./serialize.js";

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

test("createEditor registers the built-in islands by default: a table island mounts and renders a real <table>, with no explicit register call in this test", () => {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const editor = createEditor({ doc: oneByOneTableDoc() });
  editor.mount(el);
  expect(el.querySelector("table")).not.toBeNull();
  el.remove();
});

// PIN A -- the humane ￼ fallback. An island type with no view in the editor's `views` renders
// the ￼ placeholder and never throws. The model and projection registries are global Maps
// that OTHER tests in this suite register "table"/"figure" into, so a "table specifically
// unregistered" assertion is unreliable here, and `registerBuiltinIslands: false` can't
// un-register a type another test already registered process-wide. An island type that is
// DELIBERATELY UNKNOWN ("nope") is never registered by anyone, so it proves the same
// humane-fallback contract deterministically, independent of suite order.
test("PIN A: an unregistered (unknown) island type renders the ￼ placeholder and never throws, even with registerBuiltinIslands: false", () => {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const unknownDoc: Doc = doc(marker(pid("p", 0), "paragraph"), island(pid("z", 0), "nope", {}, {}));
  expect(() => {
    const editor = createEditor({ registerBuiltinIslands: false, doc: unknownDoc });
    editor.mount(el);
  }).not.toThrow();
  expect(el.textContent).toContain("￼"); // ￼ object replacement character
  el.remove();
});

// PIN B -- idempotent registration. registerTableIsland() is a Map.set under the hood
// (documented at its call site in @zettel/island-table); calling it twice must not throw,
// and a table built afterward must still project/render identically (a live <table> with
// its cell content intact) -- the second call is a pure no-op, not a corrupting re-set.
test("PIN B: registerTableIsland() is idempotent -- calling it twice doesn't throw, and a table still renders identically afterward", () => {
  expect(() => {
    registerTableIsland();
    registerTableIsland();
  }).not.toThrow();

  const el = document.createElement("div");
  document.body.appendChild(el);
  const editor = createEditor({ doc: oneByOneTableDoc() });
  editor.mount(el);
  const table = el.querySelector("table");
  expect(table).not.toBeNull();
  expect(el.querySelector("td")?.textContent).toBe("A");
  el.remove();
});


// createEditor's `views` option: the composition of built-in views and the caller's own.
const noteView: IslandView = {
  render: () => {
    const el = document.createElement("aside");
    el.textContent = "a note";
    return el;
  },
};

test("createEditor({ views }) draws a custom view for an island type no package knows", () => {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const noteDoc: Doc = doc(marker(pid("p", 0), "paragraph"), island(pid("n", 0), "x-note", {}, {}));
  const editor = createEditor({ doc: noteDoc, views: { "x-note": noteView } });
  editor.mount(el);
  expect(el.querySelector("aside")?.textContent).toBe("a note");
  editor.destroy();
  el.remove();
});

test("createEditor({ views: { table } }) overrides the built-in table view", () => {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const editor = createEditor({ doc: oneByOneTableDoc(), views: { table: noteView } });
  editor.mount(el);
  expect(el.querySelector("aside")).not.toBeNull();
  expect(el.querySelector("table")).toBeNull();
  editor.destroy();
  el.remove();
});

test("createEditor({ registerBuiltinIslands: false }) passes no built-in views: a table is the placeholder, even after registerTableIsland()", () => {
  registerTableIsland();
  const el = document.createElement("div");
  document.body.appendChild(el);
  const editor = createEditor({ registerBuiltinIslands: false, doc: oneByOneTableDoc() });
  editor.mount(el);
  expect(el.querySelector("table")).toBeNull();
  expect(el.textContent).toContain("￼");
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

test("editorSchema is the default schema's vocabulary: same name, version, text block and root", () => {
  expect([editorSchema.name, editorSchema.version, editorSchema.textBlock])
    .toEqual([defaultSchema.name, defaultSchema.version, defaultSchema.textBlock]);
  expect(new Set(editorSchema.data.root)).toEqual(new Set(defaultSchema.data.root));
});

const assetFigureDoc =(): Doc =>
  doc(marker(pid("image", 0), "paragraph"), island(pid("image", 1), "figure", { asset: `assets/${"a".repeat(64)}.png` }, {}));

test("the resize handle of a top-level figure changes the drawn width, keeps focus on the new handle, and undo restores automatic width", () => {
  const el = document.createElement("div");
  document.body.append(el);
  const editor = createEditor({ doc: assetFigureDoc() }).mount(el);
  try {
    const figure = el.querySelector<HTMLElement>("figure")!;
    Object.defineProperty(figure, "clientWidth", { value: 600 });
    figure.querySelector("img")!.getBoundingClientRect = () => ({ width: 200 }) as DOMRect;
    figure.querySelector(".figure-resize")!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    expect(el.querySelector("img")!.style.width).toBe("190px");
    expect(document.activeElement === el.querySelector(".figure-resize")).toBe(true);
    editor.undo();
    expect(el.querySelector("img")!.style.width).toBe("");
  } finally { editor.destroy(); el.remove(); }
});

test("a host schema without the figure definition stores a peer's width mark and draws the figure at automatic width", () => {
  const el = document.createElement("div");
  document.body.append(el);
  const editor = createEditor({ doc: assetFigureDoc(), schema: defaultSchema }).mount(el);
  try {
    const peerWidth = tx({ peer: "peer", origin: "remote" }, setIslandAttr(pid("image", 1), "width", 240, pid("peer", 1)));
    expect(() => editor.applyExternal(peerWidth)).not.toThrow();
    expect(editor.doc.markOps.map((m) => [m.type, m.value])).toEqual([["width", 240]]);
    expect(deserialize(serialize(editor.doc)).markOps).toEqual(editor.doc.markOps);
    expect(el.querySelector("img")!.style.width).toBe("");
  } finally { editor.destroy(); el.remove(); }
});

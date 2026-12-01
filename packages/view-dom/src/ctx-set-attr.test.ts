// @vitest-environment jsdom
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, island, pid, tx, spliceAt, docAtPath, createSchema, defaultDefinitions, defineIsland, type Doc, type Path, type PositionId, type Schema, type Transaction } from "@zettel/model";
import { project, type BlockNode, type IslandNode } from "@zettel/projection";
import { tableIsland, cellKey, builtinIslandsForTest, testSchema, figure, table } from "@zettel/test-islands";
import { render, renderInert } from "./render.js";
import { mount, type MountHandle } from "./mount.js";
import type { Island, IslandRenderCtx, IslandView, View } from "./islands/island-view.js";
import { defaultViews } from "./default-views.js";

// `ctx.setAttr(name, value)`: a view changes one declared attribute of its own island, from its
// own handlers, after drawing. Under a mount it is one local change; elsewhere it does nothing.

const attrsOf = (d: Doc, id: PositionId, schema: Schema, path: Path = []): Record<string, unknown> =>
  (project(docAtPath(d, path), undefined, { schema }).children as BlockNode[])
    .flatMap((b) => b.inline)
    .find((i): i is IslandNode => i.kind === "island" && i.id.peer === id.peer && i.id.counter === id.counter)!.attrs;

let root: HTMLElement;
let handle: MountHandle | undefined;
let commits: Transaction[];
beforeEach(() => { root = document.createElement("div"); document.body.appendChild(root); commits = []; });
afterEach(() => { handle?.destroy(); handle = undefined; root.remove(); onGone = undefined; });

const mountWith = (d: Doc, islands: readonly View[], schema: Schema, el: HTMLElement = root, sink: Transaction[] = commits): MountHandle => {
  const h = mount(el, d, { views: islands, schema });
  h.onCommit((txn) => sink.push(txn));
  return h;
};

// --- the figure ---------------------------------------------------------------------------

const F = pid("fig", 0);
const asset = `assets/${"a".repeat(64)}.png`;
const fZid = `${F.peer}:${F.counter}`;

// jsdom lays nothing out: give the figure a width and its image a drawn size.
const stub = (fig: HTMLElement): HTMLElement => {
  Object.defineProperty(fig, "clientWidth", { value: 600 });
  fig.querySelector("img")!.getBoundingClientRect = () => ({ width: 200 }) as DOMRect;
  return fig;
};
const arrowRight = (fig: HTMLElement): void => {
  fig.querySelector(".figure-resize")!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
};
const figureEl = (): HTMLElement => root.querySelector<HTMLElement>(`figure[data-z-island="${fZid}"]`)!;

test("bare mount: an arrow key on a figure's resize handle stores its width, one undo restores it, and onCommit fires once", () => {
  handle = mountWith(doc(marker(pid("p", 0), "paragraph"), island(F, "figure", { asset }, {})), builtinIslandsForTest, testSchema);
  arrowRight(stub(figureEl()));
  expect(attrsOf(handle.getDoc(), F, testSchema)["width"]).toBe(210);
  expect(figureEl().querySelector("img")!.style.width).toBe("210px");
  expect(document.activeElement).toBe(figureEl().querySelector(".figure-resize"));
  expect(commits).toHaveLength(1);
  handle.undo();
  expect(attrsOf(handle.getDoc(), F, testSchema)["width"]).toBeUndefined();
  expect(figureEl().querySelector("img")!.style.width).toBe("");
});

const T = pid("tbl", 0), R = pid("row", 0), C = pid("col", 0);
const cellPath: Path = [{ islandId: T, slotId: cellKey(R, C) }];
const figureInCellDoc = (): Doc => doc(
  marker(pid("p", 0), "paragraph"), text(pid("a", 0), "ab"),
  tableIsland(T, [R], [C], { [cellKey(R, C)]: doc(marker(pid("cm", 0), "paragraph"), island(F, "figure", { asset }, {})) }),
);

test("a figure inside a table cell is resized in its cell, with the caret in the root document or with no selection at all", () => {
  // The resize handle selects its figure first, so the selection cases call the figure's ctx directly.
  let ctx: IslandRenderCtx | undefined;
  const spy: Island = { ...figure, view: (node, c) => { ctx = c; return figure.view(node, c); } };
  handle = mountWith(figureInCellDoc(), [...defaultViews, table, spy], testSchema);
  arrowRight(stub(figureEl()));
  expect(attrsOf(handle.getDoc(), F, testSchema, cellPath)["width"]).toBe(210);

  const range = document.createRange();
  range.setStart(root.querySelector("p")!.firstChild!, 1);
  range.collapse(true);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
  expect(handle.activeSelection()).toEqual({ from: 2, to: 2, path: [] }); // between "a" and "b"
  ctx!.setAttr("width", 300);
  expect(attrsOf(handle.getDoc(), F, testSchema, cellPath)["width"]).toBe(300);

  window.getSelection()!.removeAllRanges();
  expect(window.getSelection()!.rangeCount).toBe(0);
  ctx!.setAttr("width", 400);
  expect(attrsOf(handle.getDoc(), F, testSchema, cellPath)["width"]).toBe(400);
  expect(attrsOf(handle.getDoc(), T, testSchema)["width"]).toBeUndefined();
  expect(commits.map((t) => t.ops.map((op) => op.path))).toEqual([[cellPath], [cellPath], [cellPath]]);

  handle.undo();
  expect(attrsOf(handle.getDoc(), F, testSchema, cellPath)["width"]).toBe(300);
  expect(figureEl().querySelector("img")!.style.width).toBe("300px");
  handle.redo();
  expect(attrsOf(handle.getDoc(), F, testSchema, cellPath)["width"]).toBe(400);
  expect(figureEl().querySelector("img")!.style.width).toBe("400px");
});

test("a figure's setAttr with the caret in its own cell leaves the caret in that cell", () => {
  let ctx: IslandRenderCtx | undefined;
  const spy: Island = { ...figure, view: (node, c) => { ctx = c; return figure.view(node, c); } };
  handle = mountWith(figureInCellDoc(), [...defaultViews, table, spy], testSchema);
  const cellP = root.querySelector("td p")!;
  const range = document.createRange();
  range.setStart(cellP, 0);
  range.collapse(true);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
  ctx!.setAttr("width", 300);
  const s = window.getSelection()!;
  expect([s.anchorNode, s.anchorOffset]).toEqual([cellP, 0]);
  expect(attrsOf(handle.getDoc(), F, testSchema, cellPath)["width"]).toBe(300);
});

test("a figure in a table in a table cell is reached by a two-step path", () => {
  const T2 = pid("tbl", 1);
  const deepPath: Path = [...cellPath, { islandId: T2, slotId: cellKey(R, C) }];
  const inner = tableIsland(T2, [R], [C], { [cellKey(R, C)]: doc(marker(pid("cm", 1), "paragraph"), island(F, "figure", { asset }, {})) });
  const nested = doc(marker(pid("p", 0), "paragraph"), tableIsland(T, [R], [C], { [cellKey(R, C)]: doc(marker(pid("cm", 0), "paragraph"), inner) }));
  handle = mountWith(nested, [table, figure], testSchema);
  arrowRight(stub(figureEl()));
  expect(attrsOf(handle.getDoc(), F, testSchema, deepPath)["width"]).toBe(210);
  expect(commits.map((t) => t.ops.map((op) => op.path))).toEqual([[deepPath]]);
});

test("a wrong-typed value for a declared attribute throws to the caller and leaves the document and the earlier width untouched", () => {
  let ctx: IslandRenderCtx | undefined;
  const spy: Island = { ...figure, view: (node, c) => { ctx = c; return figure.view(node, c); } };
  handle = mountWith(doc(marker(pid("p", 0), "paragraph"), island(F, "figure", { asset }, {})), [spy], testSchema);
  ctx!.setAttr("width", 300);
  expect(figureEl().querySelector("img")!.style.width).toBe("300px");
  const before = handle.getDoc();
  expect(() => ctx!.setAttr("width", "wide")).toThrow('setAttr: island "figure" attribute "width" takes "number"');
  expect(handle.getDoc()).toBe(before);
  expect(commits).toHaveLength(1);
  expect(attrsOf(handle.getDoc(), F, testSchema)["width"]).toBe(300);
  expect(figureEl().querySelector("img")!.style.width).toBe("300px");
});

// --- a host island ------------------------------------------------------------------------

const CALLOUT = pid("n", 0);
const OTHER = pid("n", 1);
let captured: Map<string, IslandRenderCtx>;
beforeEach(() => { captured = new Map(); });
// Each callout draws an <aside> carrying its tone, and a button that sets the tone to "warn".
const calloutView: IslandView = (node, ctx) => {
  captured.set(ctx.zid(node.id), ctx);
  const el = document.createElement("aside");
  el.setAttribute("data-tone", String(node.attrs["tone"]));
  const button = document.createElement("button");
  button.addEventListener("click", () => ctx.setAttr("tone", "warn"));
  el.append(button, document.createElement("x-gone"));
  return el;
};
const callout: Island = { definition: defineIsland("callout", { attrs: { tone: "string" } }), view: calloutView };
const calloutSchema = createSchema({ name: "t", version: 1, textBlock: "paragraph", use: [defaultDefinitions, callout.definition] });
const calloutDoc = (): Doc => doc(
  marker(pid("p", 0), "paragraph"), text(pid("a", 0), "a"),
  island(CALLOUT, "callout", { tone: "info" }, {}), island(OTHER, "callout", { tone: "info" }, {}),
);
const ctxOf = (id: PositionId): IslandRenderCtx => captured.get(`${id.peer}:${id.counter}`)!;
const asideOf = (id: PositionId, el: HTMLElement = root): HTMLElement => el.querySelector<HTMLElement>(`aside[data-z-island="${id.peer}:${id.counter}"]`)!;
const toneOf = (d: Doc, id: PositionId): unknown => attrsOf(d, id, calloutSchema)["tone"];

// Fires as an <x-gone> leaves the document: a handler that runs in the middle of a DOM sync.
let onGone: (() => void) | undefined;
customElements.define("x-gone", class extends HTMLElement {
  disconnectedCallback(): void { const f = onGone; onGone = undefined; f?.(); }
});

test("a host view sets a declared attribute on click and is redrawn with it; an undeclared name throws to its caller and changes nothing", () => {
  handle = mountWith(calloutDoc(), [callout], calloutSchema);
  asideOf(CALLOUT).querySelector("button")!.click();
  expect(toneOf(handle.getDoc(), CALLOUT)).toBe("warn");
  expect(asideOf(CALLOUT).getAttribute("data-tone")).toBe("warn");
  expect(toneOf(handle.getDoc(), OTHER)).toBe("info");
  const before = handle.getDoc();
  expect(() => ctxOf(CALLOUT).setAttr("colour", "red")).toThrow('setAttr: island "callout" declares no attribute "colour"');
  expect(handle.getDoc()).toBe(before);
  expect(commits).toHaveLength(1);
});

test("with no mount (render, renderInert) a declared setAttr does nothing and an undeclared one still throws", () => {
  const tree = project(calloutDoc(), undefined, { schema: calloutSchema });
  for (const draw of [() => render(tree, { views: [callout] }).root, () => renderInert(tree, { views: [callout] })]) {
    captured.clear();
    const el = draw();
    expect(ctxOf(CALLOUT).setAttr("tone", "warn")).toBeUndefined();
    expect(asideOf(CALLOUT, el).getAttribute("data-tone")).toBe("info");
    expect(() => ctxOf(CALLOUT).setAttr("colour", "red")).toThrow('setAttr: island "callout" declares no attribute "colour"');
  }
});

test("a ctx kept from an element the change itself rebuilt is ignored; after a peer deletes the island setAttr does nothing", () => {
  handle = mountWith(calloutDoc(), [callout], calloutSchema);
  const first = ctxOf(CALLOUT);
  first.setAttr("tone", "warn");
  expect(ctxOf(CALLOUT)).not.toBe(first); // the shell was rebuilt with a fresh ctx
  expect(() => first.setAttr("tone", "stale")).not.toThrow();
  expect(toneOf(handle.getDoc(), CALLOUT)).toBe("warn");
  expect(commits).toHaveLength(1);

  const live = ctxOf(CALLOUT);
  handle.applyExternal(tx({ origin: "remote", peer: "peer" }, spliceAt(handle.getDoc(), 2, 1, [], undefined, undefined, pid("peer", 1))));
  expect(asideOf(CALLOUT)).toBeNull();
  const before = handle.getDoc();
  expect(() => live.setAttr("tone", "gone")).not.toThrow();
  expect(handle.getDoc()).toBe(before);
  expect(commits).toHaveLength(1);
});

test("two mounts drawing the same document: a setAttr from a view in mount A commits through A only", () => {
  const other = document.createElement("div");
  document.body.appendChild(other);
  const commitsA: Transaction[] = [];
  const commitsB: Transaction[] = [];
  handle = mountWith(calloutDoc(), [callout], calloutSchema, root, commitsA);
  const b = mountWith(calloutDoc(), [callout], calloutSchema, other, commitsB);
  try {
    asideOf(CALLOUT).querySelector("button")!.click();
    expect(commitsA).toHaveLength(1);
    expect(commitsB).toHaveLength(0);
    expect(toneOf(handle.getDoc(), CALLOUT)).toBe("warn");
    expect(toneOf(b.getDoc(), CALLOUT)).toBe("info");
    expect(asideOf(CALLOUT, other).getAttribute("data-tone")).toBe("info");
  } finally { b.destroy(); other.remove(); }
});

test("a view calling setAttr inside its render throws out of mount; one that catches it comes up with the document untouched", () => {
  const drawing = (guard: boolean): Island => ({
    definition: callout.definition,
    view: (_node, ctx) => {
      if (!guard) ctx.setAttr("tone", "warn");
      else try { ctx.setAttr("tone", "warn"); } catch (e) { errors.push((e as Error).message); }
      return document.createElement("aside");
    },
  });
  const errors: string[] = [];
  expect(() => mount(root, calloutDoc(), { views: [drawing(false)], schema: calloutSchema })).toThrow("setAttr: called while drawing");
  expect(root.getAttribute("contenteditable")).toBe("true");
  expect(root.childNodes).toHaveLength(0);

  handle = mountWith(calloutDoc(), [drawing(true)], calloutSchema);
  expect(errors).toEqual(["setAttr: called while drawing", "setAttr: called while drawing"]);
  expect(root.querySelectorAll("aside")).toHaveLength(2);
  expect(toneOf(handle.getDoc(), CALLOUT)).toBe("info");
  expect(commits).toHaveLength(0);
});

test("a setAttr on a finished island's ctx from another island's render, before the mount is up, changes nothing", () => {
  const note: Island = {
    definition: defineIsland("note", { attrs: {} }),
    view: () => { ctxOf(CALLOUT).setAttr("tone", "warn"); return document.createElement("aside"); },
  };
  const schema = createSchema({ name: "t", version: 1, textBlock: "paragraph", use: [defaultDefinitions, callout.definition, note.definition] });
  const d = doc(marker(pid("p", 0), "paragraph"), island(CALLOUT, "callout", { tone: "info" }, {}), island(OTHER, "note", {}, {}));
  handle = mountWith(d, [callout, note], schema);
  expect(attrsOf(handle.getDoc(), CALLOUT, schema)["tone"]).toBe("info");
  expect(commits).toHaveLength(0);
});

test("a setAttr from an onCommit listener waits for that listener to return and lands as its own change", () => {
  handle = mountWith(calloutDoc(), [callout], calloutSchema);
  const seen: string[] = [];
  let first = true;
  handle.onCommit(() => {
    if (!first) { seen.push("second commit"); return; }
    first = false;
    ctxOf(CALLOUT).setAttr("tone", "queued");
    seen.push("first listener returned");
  });
  asideOf(OTHER).querySelector("button")!.click();
  expect(seen).toEqual(["first listener returned", "second commit"]);
  expect(toneOf(handle.getDoc(), CALLOUT)).toBe("queued");
  expect(commits).toHaveLength(2);
});

test("a setAttr from a handler that fires during a DOM sync lands as its own change with its own undo step", () => {
  handle = mountWith(calloutDoc(), [callout], calloutSchema);
  // OTHER's shell is rebuilt by its own change; its <x-gone> leaving the document asks CALLOUT to change.
  onGone = () => ctxOf(CALLOUT).setAttr("tone", "queued");
  asideOf(OTHER).querySelector("button")!.click();
  expect(toneOf(handle.getDoc(), OTHER)).toBe("warn");
  expect(toneOf(handle.getDoc(), CALLOUT)).toBe("queued");
  expect(asideOf(OTHER).getAttribute("data-tone")).toBe("warn");
  expect(asideOf(CALLOUT).getAttribute("data-tone")).toBe("queued");
  expect(commits).toHaveLength(2);
  handle.undo();
  expect(toneOf(handle.getDoc(), CALLOUT)).toBe("info");
  expect(toneOf(handle.getDoc(), OTHER)).toBe("warn");
});

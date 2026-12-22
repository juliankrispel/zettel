// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test } from "vitest";
import { probe } from "./testing.js";
import { kit } from "@zettel/kit";
import { applyOp, attributesAt, createSchema, defineBlock, doc, docAtPath, marker, offsetOf, pid, setIslandAttr, text, tx, type Doc, type Path, type PositionId } from "@zettel/model";
import { project } from "@zettel/projection";
import { cellKey, kitDefinitions, table, tableIsland, testSchema } from "@zettel/test-islands";
import { blockModelTextOf, blockTextOf } from "./block-text.js";
import { view, type BlockCtx } from "./islands/island-view.js";
import type { MountHandle } from "./mount.js";
import { addMark, mount } from "@zettel/test-islands/bound";
import { render, renderInert } from "./render.js";
import { domPointToOffset, offsetToDomPoint } from "./selection.js";

// A block view's ctx: `setAttr` changes one of the block's declared attributes, `text` names the
// element that holds the block's own text. What the view puts inside its element is the view's.

let root: HTMLElement;
let handle: MountHandle | undefined;
beforeEach(() => { root = document.createElement("div"); document.body.appendChild(root); });
afterEach(() => { handle?.destroy(); handle = undefined; root.remove(); });

type CalloutAttrs = { readonly collapsed: "boolean" };
const calloutDef = defineBlock("callout", { contains: ["paragraph"], attrs: { collapsed: "boolean" } });
const schema = createSchema({ name: "t", version: 1, textBlock: "paragraph", use: [kitDefinitions, calloutDef] });
let ctxs: BlockCtx<CalloutAttrs>[] = [];
beforeEach(() => { ctxs = []; });
// A <section> whose button, labelled by the attribute, flips it.
const callout = view(calloutDef, (attrs, ctx) => {
  ctxs.push(ctx);
  const el = document.createElement("section");
  const button = document.createElement("button");
  button.textContent = attrs.collapsed === true ? "open" : "close";
  button.addEventListener("click", () => ctx.setAttr("collapsed", attrs.collapsed !== true));
  el.append(button);
  return el;
});
// The same, with the text in a nested element: <section><button/><div><div class=text/></div></section>.
const nested = view(calloutDef, (attrs, ctx) => {
  const el = document.createElement("section");
  const button = document.createElement("button");
  button.textContent = "flip";
  button.addEventListener("click", () => ctx.setAttr("collapsed", attrs.collapsed !== true));
  const inner = Object.assign(document.createElement("div"), { className: "text" });
  el.append(button, document.createElement("div"));
  el.lastElementChild!.append(inner);
  ctx.text(inner);
  return el;
});

const C = pid("c", 0), K = pid("k", 0);
// callout "hello" > paragraph "kid"
const calloutDoc = (): Doc => doc(marker(C, "callout"), text(pid("c", 1), "hello"), marker(K, "paragraph", {}, C), text(pid("k", 1), "kid"));
const attrOf = (d: Doc, id: PositionId, name: string, path: Path = []): unknown => {
  const at = docAtPath(d, path);
  return attributesAt(at, offsetOf(at, id)!)[name];
};
const click = (el: Element): MouseEvent => {
  const event = new MouseEvent("click", { bubbles: true, cancelable: true });
  el.dispatchEvent(event);
  return event;
};
const caretAt = (node: Node, offset: number): void => {
  const range = document.createRange();
  range.setStart(node, offset);
  range.collapse(true);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
};
const ownText = (el: Element): Text => {
  const t = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, { acceptNode: (n) => n.parentElement!.closest("button") === null ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT }).nextNode();
  if (t === null) throw new Error("no text node");
  return t as Text;
};
const button = (): HTMLButtonElement => root.querySelector("section > button")!;

test("a host block's button writes its attribute as one undoable change, and the redraw shows it", () => {
  handle = mount(root, calloutDoc(), { schema, views: [...kit.views, callout] });
  expect(button().textContent).toBe("close");
  click(button());
  expect(attrOf(handle.getDoc(), C, "collapsed")).toBe(true);
  expect(button().textContent).toBe("open");
  handle.undo();
  expect(attrOf(handle.getDoc(), C, "collapsed")).toBeUndefined();
  expect(button().textContent).toBe("close");
  handle.redo();
  expect(attrOf(handle.getDoc(), C, "collapsed")).toBe(true);
  expect(button().textContent).toBe("open");
});

test("typing before and after a click lands in the block's text; the button's label is never read as text", () => {
  handle = mount(root, calloutDoc(), { schema, views: [...kit.views, callout] });
  caretAt(ownText(root.querySelector("section")!), 5);
  handle.insertText("!");
  click(button());
  caretAt(ownText(root.querySelector("section")!), 6);
  handle.insertText("?");
  expect(root.querySelector("section")!.textContent).toBe("openhello!?kid");
  expect(handle.divergence()).toEqual([]);
  const { root: drawn, map } = render(project(handle.getDoc(), undefined, { schema }), { views: [...kit.views, callout] });
  expect(blockTextOf(map.blocks.get(drawn.querySelector("section")!)!)).toBe("hello!?");
});

test("a button whose view draws nothing for the attribute toggles it on every click", () => {
  const stale = view(calloutDef, (attrs, ctx) => {
    const el = document.createElement("section");
    const b = document.createElement("button");
    b.addEventListener("click", () => ctx.setAttr("collapsed", attrs.collapsed !== true));
    el.append(b);
    return el;
  });
  handle = mount(root, calloutDoc(), { schema, views: [...kit.views, stale] });
  click(button());
  expect(attrOf(handle.getDoc(), C, "collapsed")).toBe(true);
  click(button());
  expect(attrOf(handle.getDoc(), C, "collapsed")).toBe(false);
});

test("typing keeps the view's button: same element, still first, never swept", () => {
  handle = mount(root, calloutDoc(), { schema, views: [...kit.views, callout] });
  const section = root.querySelector("section")!;
  const b = button();
  caretAt(ownText(section), 2);
  handle.insertText("x");
  handle.insertText("y");
  expect(root.querySelector("section")).toBe(section);
  expect(section.firstChild).toBe(b);
  expect(b.textContent).toBe("close");
  expect(section.querySelectorAll("button")).toHaveLength(1);
  expect(ownText(section).data).toBe("hexyllo");
});

test("ctx.text: the block's text lands in the named element, child blocks in the returned one, and the caret maps inside it", () => {
  const d = calloutDoc();
  const { root: drawn, map } = render(project(d, undefined, { schema }), { views: [...kit.views, nested] });
  const section = drawn.querySelector("section")!;
  const inner = section.querySelector(".text")!;
  expect(inner.textContent).toBe("hello");
  expect(section.querySelector(":scope > p")!.textContent).toBe("kid");
  const point = offsetToDomPoint(d, map, 3);
  expect(inner.contains(point.node)).toBe(true);
  expect(domPointToOffset(d, map, point.node, point.offset)).toBe(3);
  expect(domPointToOffset(d, map, inner, 0)).toBe(1);
});

test("typing through mount inside a ctx.text host inserts text there", () => {
  handle = mount(root, calloutDoc(), { schema, views: [...kit.views, nested] });
  const inner = root.querySelector("section .text")!;
  caretAt(inner.firstChild!, 5);
  handle.insertText("!");
  expect(root.querySelector("section .text")!.textContent).toBe("hello!");
  expect(handle.divergence()).toEqual([]);
});

test("typing through a real beforeinput inside a ctx.text host inserts text there", () => {
  handle = mount(root, calloutDoc(), { schema, views: [...kit.views, nested] });
  caretAt(root.querySelector("section .text")!.firstChild!, 5);
  const event = new InputEvent("beforeinput", { inputType: "insertText", data: "!", cancelable: true, bubbles: true });
  root.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
  expect(root.querySelector("section .text")!.textContent).toBe("hello!");
  expect(blockModelTextOf(handle.getDoc(), C)).toBe("hello!");
  expect(handle.divergence()).toEqual([]);
});

test("an empty block with a nested text host: the caret lands in the text host, and typing inserts at the block's start", () => {
  handle = mount(root, doc(marker(C, "callout")), { schema, views: [...kit.views, nested] });
  const section = root.querySelector("section")!;
  expect(section.querySelector(".text")!.innerHTML).toBe("<br>");
  probe(handle).debugWriteSelection({ lo: 1, hi: 1 });
  const s = window.getSelection()!;
  expect([s.anchorNode, s.anchorOffset]).toEqual([section.querySelector(".text"), 0]);
  handle.insertText("a");
  expect(root.querySelector("section .text")!.textContent).toBe("a");
  expect(blockModelTextOf(handle.getDoc(), C)).toBe("a");
  expect(handle.divergence()).toEqual([]);
});

test("ctx.text with an element outside the view's output throws", () => {
  const outside = view(calloutDef, (_attrs, ctx) => { ctx.text(document.createElement("div")); return document.createElement("section"); });
  expect(() => render(project(calloutDoc(), undefined, { schema }), { views: [outside] }))
    .toThrow('block view "callout": ctx.text takes an element inside the one it returns');
});

test("ctx.setAttr: an undeclared name or a wrong type throws; with no mount it does nothing", () => {
  const tree = project(calloutDoc(), undefined, { schema });
  for (const draw of [() => render(tree, { views: [callout] }).root, () => renderInert(tree, { views: [callout] })]) {
    ctxs = [];
    const el = draw();
    const ctx = ctxs[0]!;
    expect(ctx.setAttr("collapsed", true)).toBeUndefined();
    expect(click(el.querySelector("button")!).defaultPrevented).toBe(false);
    const loose = ctx.setAttr as (name: string, value: unknown) => void;
    expect(() => loose("open", true)).toThrow('setAttr: block "callout" declares no attribute "open"');
    expect(() => loose("collapsed", "yes")).toThrow('setAttr: block "callout" attribute "collapsed" takes "boolean"');
  }
});

test("ctx.setAttr while the view draws throws", () => {
  const drawing = view(calloutDef, (_attrs, ctx) => { ctx.setAttr("collapsed", true); return document.createElement("section"); });
  expect(() => render(project(calloutDoc(), undefined, { schema }), { views: [drawing] })).toThrow("setAttr: called while drawing");
});

test("ctx.setAttr on a block attribute the schema does not declare throws and commits nothing", () => {
  const bare = createSchema({ name: "t", version: 1, textBlock: "paragraph", use: [kitDefinitions, defineBlock("callout", { contains: ["paragraph"] })] });
  handle = mount(root, calloutDoc(), { schema: bare, views: [...kit.views, callout] });
  const before = handle.getDoc();
  const errors: string[] = [];
  const listen = (e: ErrorEvent): void => { errors.push(e.message); e.preventDefault(); };
  window.addEventListener("error", listen);
  click(button());
  window.removeEventListener("error", listen);
  expect(errors).toEqual(['setAttr: the schema declares no attribute "collapsed" on block "callout"']);
  expect(handle.getDoc()).toBe(before);
  handle.undo();
  expect(handle.getDoc()).toBe(before);
  caretAt(ownText(root.querySelector("section")!), 5);
  handle.insertText("!");
  expect(blockModelTextOf(handle.getDoc(), C)).toBe("hello!");
  expect(attrOf(handle.getDoc(), C, "collapsed")).toBeUndefined();
  expect(handle.divergence()).toEqual([]);
});

test("a block view that returns an element it returned before throws", () => {
  const kept = document.createElement("section");
  const reuses = view(calloutDef, () => kept);
  handle = mount(root, calloutDoc(), { schema, views: [...kit.views, reuses] });
  expect(() => handle!.dispatch(setIslandAttr(C, "collapsed", true, pid("x", 0)))).toThrow('block view "callout" returned an element it returned before');
});

test("a point just after a leading control maps to the start of the block's text", () => {
  const noteDef = defineBlock("note", { contains: [] });
  const noted = createSchema({ name: "t", version: 1, textBlock: "paragraph", use: [kitDefinitions, noteDef] });
  const note = view(noteDef, () => {
    const el = document.createElement("section");
    el.append(document.createElement("button"));
    return el;
  });
  const d = doc(marker(pid("n", 0), "note"), text(pid("n", 1), "ab"));
  const { root: drawn, map } = render(project(d, undefined, { schema: noted }), { views: [...kit.views, note] });
  expect(domPointToOffset(d, map, drawn.querySelector("section")!, 1)).toBe(1);
});

// A point inside a view's own nodes reads as the gap they sit in (2026-12-22, hunt 3): Chromium
// and WebKit end a target range inside a leading button, which read as the end of the text, so
// typing over the range deleted it.
test("a point inside a view's own nodes maps to the gap they sit in: before the text, or after it", () => {
  const noteDef = defineBlock("note", { contains: [] });
  const noted = createSchema({ name: "t", version: 1, textBlock: "paragraph", use: [kitDefinitions, noteDef] });
  const note = view(noteDef, (_attrs, ctx) => {
    const el = document.createElement("section");
    const lead = Object.assign(document.createElement("button"), { textContent: "lead", className: "lead" });
    const place = document.createElement("div");
    const tail = Object.assign(document.createElement("button"), { textContent: "tail", className: "tail" });
    el.append(lead, place, tail);
    ctx.text(place);
    return el;
  });
  const d = doc(marker(pid("n", 0), "note"), text(pid("n", 1), "ab"));
  const { root: drawn, map } = render(project(d, undefined, { schema: noted }), { views: [...kit.views, note] });
  const lead = drawn.querySelector(".lead")!, tail = drawn.querySelector(".tail")!;
  expect([
    domPointToOffset(d, map, lead, 0), domPointToOffset(d, map, lead.firstChild!, 2),
    domPointToOffset(d, map, tail, 0), domPointToOffset(d, map, tail.firstChild!, 2),
  ]).toEqual([1, 1, 3, 3]);
});

test("ctx.setAttr from an element that has left the mount does nothing", () => {
  handle = mount(root, calloutDoc(), { schema, views: [...kit.views, callout] });
  const first = ctxs[ctxs.length - 1]!;
  click(button());
  expect(attrOf(handle.getDoc(), C, "collapsed")).toBe(true);
  const before = handle.getDoc();
  first.setAttr("collapsed", false);
  expect(handle.getDoc()).toBe(before);
});

test("a task item inside a table cell writes its own checked state in its cell", () => {
  const T = pid("tbl", 0), R = pid("row", 0), K0 = pid("col", 0), L = pid("l", 0), I = pid("i", 0);
  let cell = doc(marker(L, "list"), marker(I, "list-item", {}, L), text(pid("i", 1), "todo"));
  cell = applyOp(cell, addMark(cell, 1, 2, "checked", pid("m", 0), false));
  const d = doc(marker(pid("p", 0), "paragraph"), text(pid("p", 1), "a"), tableIsland(T, [R], [K0], { [cellKey(R, K0)]: cell }));
  handle = mount(root, d, { schema: testSchema, views: [...kit.views, table] });
  click(root.querySelector("table input[data-z-task-checkbox]")!);
  const path: Path = [{ islandId: T, slotId: cellKey(R, K0) }];
  expect(attrOf(handle.getDoc(), I, "checked", path)).toBe(true);
  expect(root.querySelector<HTMLInputElement>("table input[data-z-task-checkbox]")!.checked).toBe(true);
  handle.undo();
  expect(attrOf(handle.getDoc(), I, "checked", path)).toBe(false);
});

test("checking a task inside a table cell keeps the caret in that cell, and undo restores the box", () => {
  const T = pid("tbl", 0), R = pid("row", 0), K0 = pid("col", 0), L = pid("l", 0), I = pid("i", 0);
  let cell = doc(marker(L, "list"), marker(I, "list-item", {}, L), text(pid("i", 1), "todo"));
  cell = applyOp(cell, addMark(cell, 1, 2, "checked", pid("m", 0), false));
  const d = doc(marker(pid("p", 0), "paragraph"), text(pid("p", 1), "a"), tableIsland(T, [R], [K0], { [cellKey(R, K0)]: cell }));
  handle = mount(root, d, { schema: testSchema, views: [...kit.views, table] });
  const path: Path = [{ islandId: T, slotId: cellKey(R, K0) }];
  const caretText = ownText(root.querySelector("table li")!);
  caretAt(caretText, 2);
  click(root.querySelector("table input[data-z-task-checkbox]")!);
  const s = window.getSelection()!;
  expect([s.anchorNode, s.anchorOffset]).toEqual([caretText, 2]);
  expect(attrOf(handle.getDoc(), I, "checked", path)).toBe(true);
  expect(attrOf(handle.getDoc(), pid("p", 0), "checked")).toBeUndefined();
  handle.undo();
  expect(attrOf(handle.getDoc(), I, "checked", path)).toBe(false);
  expect(root.querySelector<HTMLInputElement>("table input[data-z-task-checkbox]")!.checked).toBe(false);
});

test("typing in an island's slot inside a task item still works after the task is checked", () => {
  const T = pid("tbl", 0), R = pid("row", 0), K0 = pid("col", 0), L = pid("l", 0), I = pid("i", 0), P = pid("c", 0);
  const cell = doc(marker(P, "paragraph"), text(pid("c", 1), "ab"));
  let d = doc(marker(L, "list"), marker(I, "list-item", {}, L), text(pid("i", 1), "todo"), tableIsland(T, [R], [K0], { [cellKey(R, K0)]: cell }));
  d = applyOp(d, addMark(d, 1, 2, "checked", pid("m", 0), false));
  handle = mount(root, d, { schema: testSchema, views: [...kit.views, table] });
  click(root.querySelector("li > input[data-z-task-checkbox]")!);
  expect(root.querySelector<HTMLInputElement>("li > input[data-z-task-checkbox]")!.checked).toBe(true);
  caretAt(root.querySelector("td p")!.firstChild!, 2);
  root.querySelector("td")!.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data: "!", cancelable: true, bubbles: true }));
  expect(root.querySelector("td p")!.textContent).toBe("ab!");
  expect(blockModelTextOf(docAtPath(handle.getDoc(), [{ islandId: T, slotId: cellKey(R, K0) }]), P)).toBe("ab!");
});

test("checking a task replaces its element; the caret's text node, the selection and a nested list's elements stay", () => {
  const L = pid("l", 0), T = pid("t", 0), S = pid("s", 0), U = pid("u", 0);
  let d = doc(marker(L, "list"), marker(T, "list-item", {}, L), text(pid("t", 1), "todo"), marker(S, "list", {}, T), marker(U, "list-item", {}, S), text(pid("u", 1), "sub"));
  d = applyOp(d, addMark(d, 1, 2, "checked", pid("m", 0), false));
  handle = mount(root, d);
  const li = root.querySelector("li")!;
  const sub = li.querySelector(":scope > ul")!;
  const subItem = sub.querySelector("li")!;
  const caretText = ownText(li);
  caretAt(caretText, 2);
  const before = handle.selectionOffsets();
  click(li.querySelector("input")!);
  const after = root.querySelector("li")!;
  expect(after).not.toBe(li);
  expect(after.getAttribute("data-z-checked")).toBe("true");
  expect(after.querySelector("input")!.checked).toBe(true);
  expect(ownText(after)).toBe(caretText);
  expect(after.querySelector(":scope > ul")).toBe(sub);
  expect(sub.querySelector("li")).toBe(subItem);
  expect(handle.selectionOffsets()).toEqual(before);
});

const twoTasks = (): Doc => {
  const L = pid("l", 0), A = pid("a", 0), B = pid("b", 0);
  let d = doc(marker(L, "list"), marker(A, "list-item", {}, L), text(pid("a", 1), "first"), marker(B, "list-item", {}, L), text(pid("b", 1), "second"));
  d = applyOp(d, addMark(d, 1, 2, "checked", pid("m", 0), false));
  return applyOp(d, addMark(d, 7, 8, "checked", pid("m", 1), false));
};

test("checking a task keeps the caret where it was in another item, through undo and redo", () => {
  handle = mount(root, twoTasks());
  const caret = ownText(root.querySelectorAll("li")[1]!);
  caretAt(caret, 3);
  const before = handle.selectionOffsets();
  click(root.querySelector("li input")!);
  expect(handle.selectionOffsets()).toEqual(before);
  handle.undo();
  expect(handle.selectionOffsets()).toEqual(before);
  handle.redo();
  expect(handle.selectionOffsets()).toEqual(before);
});

test("checking a task in a table cell, caret in a root paragraph: the caret stays in the paragraph", () => {
  const T = pid("tbl", 0), R = pid("row", 0), K0 = pid("col", 0), L = pid("l", 0), I = pid("i", 0);
  let cell = doc(marker(L, "list"), marker(I, "list-item", {}, L), text(pid("i", 1), "todo"));
  cell = applyOp(cell, addMark(cell, 1, 2, "checked", pid("m", 0), false));
  const d = doc(marker(pid("p", 0), "paragraph"), text(pid("p", 1), "abc"), tableIsland(T, [R], [K0], { [cellKey(R, K0)]: cell }));
  handle = mount(root, d, { schema: testSchema, views: [...kit.views, table] });
  caretAt(root.querySelector("p")!.firstChild!, 2);
  const before = handle.selectionOffsets();
  click(root.querySelector("table input[data-z-task-checkbox]")!);
  expect(root.querySelector("table")!.contains(window.getSelection()!.anchorNode)).toBe(false);
  expect(handle.selectionOffsets()).toEqual(before);
});

const cmdZ = (target: EventTarget): KeyboardEvent => {
  const event = new KeyboardEvent("keydown", { key: "z", metaKey: true, cancelable: true, bubbles: true });
  target.dispatchEvent(event);
  return event;
};

test("after checking a task by click, the undo key aimed at the checkbox unchecks it", () => {
  handle = mount(root, twoTasks());
  const box = root.querySelector<HTMLInputElement>("li input")!;
  box.focus();
  click(box);
  const checked = root.querySelector<HTMLInputElement>("li input")!;
  expect(checked.checked).toBe(true);
  expect(cmdZ(checked).defaultPrevented).toBe(true);
  expect(root.querySelector<HTMLInputElement>("li input")!.checked).toBe(false);
});

test("a peer's change to checked redraws the box", () => {
  const L = pid("l", 0), T = pid("t", 0);
  let d = doc(marker(L, "list"), marker(T, "list-item", {}, L), text(pid("t", 1), "todo"));
  d = applyOp(d, addMark(d, 1, 2, "checked", pid("m", 0), false));
  handle = mount(root, d);
  handle.applyExternal(tx({ origin: "remote", peer: "r" }, addMark(handle.getDoc(), 1, 2, "checked", pid("r", 0), true)));
  expect(root.querySelector<HTMLInputElement>("li > input")!.checked).toBe(true);
  expect(root.querySelector("li")!.getAttribute("data-z-checked")).toBe("true");
});

test("a peer's change to checked during a composition in that item waits for the composition to end", () => {
  const L = pid("l", 0), T = pid("t", 0);
  let d = doc(marker(L, "list"), marker(T, "list-item", {}, L), text(pid("t", 1), "todo"));
  d = applyOp(d, addMark(d, 1, 2, "checked", pid("m", 0), false));
  handle = mount(root, d);
  const li = root.querySelector("li")!;
  const composing = ownText(li);
  caretAt(composing, 4);
  li.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  composing.data = "todoX";
  caretAt(composing, 5);
  handle.applyExternal(tx({ origin: "remote", peer: "r" }, addMark(handle.getDoc(), 1, 2, "checked", pid("r", 0), true)));
  // Deferred: the item, its box and the composing text node are untouched until the composition ends.
  expect(root.querySelector("li")).toBe(li);
  expect(li.querySelector("input")!.checked).toBe(false);
  expect(composing.parentNode).toBe(li);
  li.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "X" }));
  const after = root.querySelector("li")!;
  expect(after).not.toBe(li);
  expect(after.querySelector("input")!.checked).toBe(true);
  expect(ownText(after)).toBe(composing);
  expect(composing.data).toBe("todoX");
  expect(window.getSelection()!.anchorNode).toBe(composing);
  expect(window.getSelection()!.anchorOffset).toBe(5);
  expect(handle.divergence()).toEqual([]);
});

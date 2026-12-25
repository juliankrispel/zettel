// @vitest-environment jsdom
// `ctx.text(host, { before })`: a view's nodes before `before` come first, the block's text and its
// line filler go before `before`, and `before` and what follows it come last, through every redraw
// (Julian 2026-12-25, 'Text before a named node'; the kit's details toggle follows its text).
import { afterEach, expect, test } from "vitest";
import { kitDefinitions } from "@zettel/test-islands";
import { applyOp, createSchema, defineBlock, doc, marker, offsetOf, pid, text, type Doc } from "@zettel/model";
import { addMark, mount, project } from "@zettel/test-islands/bound";
import { kit } from "@zettel/kit";
import { render } from "./render.js";
import { offsetToDomPoint } from "./selection.js";
import { view } from "./islands/island-view.js";
import { probe } from "./testing.js";
import type { MountHandle } from "./index.js";

// A note: a caretless tag before its text, a button after it.
const note = (place: "before" | "none" | "nested") => view(defineBlock("note", { contains: ["paragraph"] }), (_attrs, ctx) => {
  const el = document.createElement("div");
  const tag = document.createElement("span");
  tag.setAttribute("contenteditable", "false");
  const button = document.createElement("button");
  button.setAttribute("contenteditable", "false");
  const wrap = document.createElement("span");
  if (place === "nested") wrap.append(button);
  el.append(tag, place === "nested" ? wrap : button);
  if (place === "none") ctx.text(el);
  else ctx.text(el, { before: button });
  return el;
});
const schemaOf = (v: ReturnType<typeof note>) => createSchema({ name: "note", version: 1, textBlock: "paragraph", use: [kitDefinitions, v.definition] });
const N = pid("n", 0);
const noteDoc = (s: string): Doc => doc(marker(N, "note"), ...(s === "" ? [] : [text(pid("n", 1), s)]));
const order = (el: Element): string => [...el.childNodes].map((n) => (n.nodeType === Node.TEXT_NODE ? `"${n.textContent}"` : n.nodeName)).join(",");

let handle: MountHandle | undefined;
let root: HTMLElement | undefined;
afterEach(() => { handle?.destroy(); handle = undefined; root?.remove(); root = undefined; window.getSelection()?.removeAllRanges(); });

test("the text goes before the named node, the view's other nodes before it; the filler too, and the caret before the filler", () => {
  const v = note("before");
  const schema = schemaOf(v);
  const full = render(project(noteDoc("abc"), undefined, { schema }), { views: [v, ...kit.views] }).root.querySelector("div")!;
  const d = noteDoc("");
  const { root: r, map } = render(project(d, undefined, { schema }), { views: [v, ...kit.views] });
  const empty = r.querySelector("div")!;
  expect([order(full), order(empty), offsetToDomPoint(d, map, offsetOf(d, N)! + 1)]).toEqual(['SPAN,"abc",BUTTON', "SPAN,BR,BUTTON", { node: empty, offset: 1 }]);
});

test("without before, the text follows all of the view's nodes, as it always has", () => {
  const v = note("none");
  const el = render(project(noteDoc("abc"), undefined, { schema: schemaOf(v) }), { views: [v, ...kit.views] }).root.querySelector("div")!;
  expect(order(el)).toBe('SPAN,BUTTON,"abc"');
});

test("typing at the text's end, a bold run, and deleting all of it keep the text before the named node", () => {
  const v = note("before");
  const views = [v, ...kit.views], schema = schemaOf(v);
  const el = (): Element => root!.firstElementChild!;
  const out: string[] = [];
  root = document.body.appendChild(document.createElement("div"));
  handle = mount(root, noteDoc("abc"), { views, schema });
  window.getSelection()!.collapse(el().childNodes[1]!, 3);
  root.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data: "x", cancelable: true, bubbles: true }));
  out.push(order(el()));
  handle.destroy();
  const d = noteDoc("abcx"), start = offsetOf(d, N)! + 1;
  handle = mount(root, applyOp(d, addMark(d, start, start + 2, "bold", pid("m", 0), true)), { views, schema });
  out.push(order(el()));
  probe(handle).debugWriteSelection({ lo: start, hi: start + 4 });
  root.dispatchEvent(new InputEvent("beforeinput", { inputType: "deleteContentBackward", cancelable: true, bubbles: true }));
  out.push(order(el()));
  expect(out).toEqual(['SPAN,"abcx",BUTTON', 'SPAN,STRONG,"cx",BUTTON', "SPAN,BR,BUTTON"]);
});

// The host is the returned element, so child blocks follow in it: the text and its filler stay
// before `before`, the children after it, as reconcile moves inline nodes ahead of child blocks.
test("with child blocks in the same element, typing and emptying the text keep it before the named node, the children last", () => {
  const v = note("before");
  const P = pid("p", 0);
  const d = doc(marker(N, "note"), text(pid("n", 1), "ab"), marker(P, "paragraph", {}, N), text(pid("p", 1), "kid"));
  const el = (): Element => root!.firstElementChild!;
  const out: string[] = [];
  root = document.body.appendChild(document.createElement("div"));
  handle = mount(root, d, { views: [v, ...kit.views], schema: schemaOf(v) });
  out.push(order(el()));
  window.getSelection()!.collapse(el().childNodes[1]!, 2);
  root.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data: "x", cancelable: true, bubbles: true }));
  out.push(order(el()));
  const start = offsetOf(handle.getDoc(), N)! + 1;
  probe(handle).debugWriteSelection({ lo: start, hi: start + 3 });
  root.dispatchEvent(new InputEvent("beforeinput", { inputType: "deleteContentBackward", cancelable: true, bubbles: true }));
  out.push(order(el()));
  expect(out).toEqual(['SPAN,"ab",BUTTON,P', 'SPAN,"abx",BUTTON,P', "SPAN,BR,BUTTON,P"]);
});

test("a before that is not a node the view put directly in the text host throws", () => {
  const v = note("nested");
  expect(() => render(project(noteDoc("abc"), undefined, { schema: schemaOf(v) }), { views: [v, ...kit.views] })).toThrow("ctx.text's before is a node the view put directly in the text host");
});

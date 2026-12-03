// @vitest-environment jsdom
// Marks are drawn by the listed views. Marks that declare a value nest outside, one element shared
// by adjacent runs carrying the same value, in list order; marks that declare none nest inside,
// one element per run, in list order. A mark with no listed view draws its text unwrapped.
import { afterEach, expect, test } from "vitest";
import { applyOp, createSchema, defaultDefinitions, defineMark, doc, marker, pid, spliceAt, text, type Doc, type Schema } from "@zettel/model";
import { project } from "@zettel/projection";
import { render, renderInert } from "./render.js";
import { reconcile } from "./reconcile.js";
import type { MountHandle } from "./mount.js";
import { addMark, mount } from "@zettel/test-islands/bound";
import { defaultViews } from "./default-views.js";
import type { Mark, View } from "./islands/island-view.js";

const highlight: Mark = { definition: defineMark("highlight", { expands: true }), view: () => document.createElement("mark") };
const comment: Mark = {
  definition: defineMark("comment", { expands: false, value: "string" }),
  view: (value) => {
    const el = document.createElement("span");
    el.setAttribute("data-comment", String(value));
    return el;
  },
};
const schema: Schema = createSchema({ name: "t", version: 1, textBlock: "paragraph", use: [defaultDefinitions, highlight.definition, comment.definition] });

// " abc": marker@0, text over 1..4. Each mark is [from, to, name, value].
const marked = (...marks: readonly (readonly [number, number, string, unknown])[]): Doc => {
  let d = doc(marker(pid("p", 0), "paragraph"), text(pid("t", 0), "abc"));
  marks.forEach(([from, to, name, value], i) => { d = applyOp(d, addMark(d, from, to, name, pid("m", i), value, undefined, schema)); });
  return d;
};
const html = (d: Doc, views?: readonly View[]): string =>
  render(project(d, undefined, { schema }), views === undefined ? undefined : { views }).root.querySelector("p")!.innerHTML;

let handle: MountHandle | undefined;
afterEach(() => { handle?.destroy(); handle = undefined; });

test("a host mark listed after defaultViews nests inside bold, and inside code: list order, outermost first", () => {
  const views = [...defaultViews, highlight];
  expect(html(marked([1, 4, "highlight", true], [1, 4, "bold", true]), views)).toBe("<strong><mark>abc</mark></strong>");
  expect(html(marked([1, 4, "highlight", true], [1, 4, "code", true]), views)).toBe("<code><mark>abc</mark></code>");
});

test("a host mark listed before defaultViews nests outside bold", () => {
  expect(html(marked([1, 4, "highlight", true], [1, 4, "bold", true]), [highlight, ...defaultViews])).toBe("<mark><strong>abc</strong></mark>");
});

test("a mark with no listed view draws its text unwrapped, and nothing throws", () => {
  expect(html(marked([1, 4, "highlight", true], [1, 4, "bold", true]), defaultViews)).toBe("<strong>abc</strong>");
});

test("a valued host mark listed last still wraps outside bold", () => {
  expect(html(marked([1, 4, "comment", "c1"], [1, 4, "bold", true]), [...defaultViews, comment])).toBe('<span data-comment="c1"><strong>abc</strong></span>');
});

// [link=A, comment=1] [link=A, comment=2] [link=A]
const threeRuns = (): Doc => marked([1, 4, "link", "https://a"], [1, 2, "comment", "c1"], [2, 3, "comment", "c2"]);

test("adjacent runs sharing a link draw one <a> holding two comment spans then bare text", () => {
  expect(html(threeRuns(), [...defaultViews, comment]))
    .toBe('<a href="https://a"><span data-comment="c1">a</span><span data-comment="c2">b</span>c</a>');
});

test("listing the valued host mark before link swaps the nesting", () => {
  expect(html(threeRuns(), [comment, ...defaultViews]))
    .toBe('<span data-comment="c1"><a href="https://a">a</a></span><span data-comment="c2"><a href="https://a">b</a></span><a href="https://a">c</a>');
});

test("reconcile after typing in the middle run keeps the text node the caret is in", () => {
  const views = [...defaultViews, comment];
  let seed = doc(marker(pid("p", 0), "paragraph"), text(pid("t", 0), "aaabbbccc"));
  for (const [i, [from, to, name, value]] of ([[1, 10, "link", "https://a"], [1, 4, "comment", "c1"], [4, 7, "comment", "c2"]] as const).entries()) {
    seed = applyOp(seed, addMark(seed, from, to, name, pid("m", i), value, undefined, schema));
  }
  const root = document.createElement("div");
  const first = reconcile(root, project(seed, undefined, { schema }), undefined, { views });
  const middle = root.querySelector('[data-comment="c2"]')!.firstChild!;
  expect(middle.textContent).toBe("bbb");
  const typed = applyOp(seed, spliceAt(seed, 5, 0, [text(pid("u", 100), "X")]));
  reconcile(root, project(typed, undefined, { schema }), first.nodeMap, { views });
  expect(root.querySelector("p")!.innerHTML)
    .toBe('<a href="https://a"><span data-comment="c1">aaa</span><span data-comment="c2">bXbb</span>ccc</a>');
  expect(root.querySelector('[data-comment="c2"]')!.firstChild).toBe(middle);
});

test("render and renderInert draw a host mark view with no mount", () => {
  const tree = project(marked([2, 3, "highlight", true]), undefined, { schema });
  const views = [...defaultViews, highlight];
  expect(render(tree, { views }).root.querySelector("p")!.innerHTML).toBe("a<mark>b</mark>c");
  expect(renderInert(tree, { views }).querySelector("p")!.innerHTML).toBe("a<mark>b</mark>c");
});

test("a valued mark whose value is empty draws no element: an empty link is plain text", () => {
  expect(html(marked([1, 4, "link", ""]))).toBe("abc");
});

test("mount with no views draws the default views its schema declares: a schema without underline draws no <u>, and nothing throws", () => {
  const noUnderline = createSchema({ name: "t", version: 1, textBlock: "paragraph", use: defaultDefinitions.filter((d) => d.name !== "underline") });
  const root = document.createElement("div");
  let d = doc(marker(pid("p", 0), "paragraph"), text(pid("t", 0), "abc"));
  d = applyOp(d, addMark(d, 1, 2, "underline", pid("m", 0), true));
  d = applyOp(d, addMark(d, 2, 3, "bold", pid("m", 1), true));
  handle = mount(root, d, { schema: noUnderline });
  expect(root.querySelector("p")!.innerHTML).toBe("a<strong>b</strong>c");
});

test("mount refuses a listed mark the schema does not declare, and leaves the element untouched", () => {
  const root = document.createElement("div");
  root.innerHTML = "<p>host content</p>";
  const before = root.outerHTML;
  expect(() => { handle = mount(root, marked(), { views: [...defaultViews, highlight] }); })
    .toThrow('mount: mark "highlight" is listed but the schema does not declare it: add its definition to the schema, or leave it out of views');
  expect(root.outerHTML).toBe(before);
});

test("mount refuses a listed mark the schema declares with a different value, and leaves the element untouched", () => {
  const root = document.createElement("div");
  root.innerHTML = "<p>host content</p>";
  const before = root.outerHTML;
  const numbered: Mark = { definition: defineMark("comment", { expands: false, value: "number" }), view: comment.view };
  expect(() => { handle = mount(root, marked(), { schema, views: [...defaultViews, numbered] }); })
    .toThrow('mount: mark "comment" is declared differently in the schema');
  expect(root.outerHTML).toBe(before);
});

test("a plain mark view that returns an element with content is refused", () => {
  const starred: Mark = { definition: defineMark("highlight", { expands: true }), view: () => Object.assign(document.createElement("span"), { innerHTML: "<i>★</i>" }) };
  expect(() => html(marked([1, 4, "highlight", true]), [starred])).toThrow('mark view "highlight" must return an empty element');
});

test("a valued mark view that returns an element with content is refused", () => {
  const starred: Mark = { definition: comment.definition, view: () => Object.assign(document.createElement("span"), { innerHTML: "<i>★</i>" }) };
  expect(() => html(marked([1, 4, "comment", "c1"]), [starred])).toThrow('mark view "comment" must return an empty element');
});

test("with views omitted, a schema that declares link with a different expands still draws links", () => {
  const link = defaultDefinitions.find((d) => d.kind === "mark" && d.name === "link")!;
  if (link.kind !== "mark") throw new Error("link is a mark");
  const other = createSchema({ name: "t", version: 1, textBlock: "paragraph", use: [defaultDefinitions.filter((d) => d.name !== "link"), defineMark("link", { expands: !link.expands, value: "string" })] });
  const root = document.createElement("div");
  let d = doc(marker(pid("p", 0), "paragraph"), text(pid("t", 0), "abc"));
  d = applyOp(d, addMark(d, 1, 4, "link", pid("m", 0), "https://a", undefined, other));
  handle = mount(root, d, { schema: other });
  expect(root.querySelector("p")!.innerHTML).toBe('<a href="https://a">abc</a>');
});

test("a passed list is accepted when the schema declares a mark with the same value and a different expands", () => {
  const root = document.createElement("div");
  const loose: Mark = { definition: defineMark("highlight", { expands: false }), view: highlight.view };
  handle = mount(root, marked(), { schema, views: [...defaultViews, loose] });
  expect(root.querySelector("p")).not.toBeNull();
});

test("mount refuses a mark listed twice, and leaves the element untouched", () => {
  const root = document.createElement("div");
  root.innerHTML = "<p>host content</p>";
  const before = root.outerHTML;
  expect(() => { handle = mount(root, marked(), { schema, views: [...defaultViews, highlight, highlight] }); })
    .toThrow('mount: mark "highlight" is listed twice');
  expect(root.outerHTML).toBe(before);
});

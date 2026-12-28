// @vitest-environment jsdom
// Which blocks keep a line of their own for their text when child blocks follow it, and where the
// caret goes on that line: a block whose view names its text host with `ctx.text` keeps one; any
// other block with children does not.
import { expect, test } from "vitest";
import { kitDefinitions } from "@zettel/test-islands";
import { applyOp, createSchema, defineBlock, doc, marker, pid, text, type Doc, type Schema } from "@zettel/model";
import { addMark, project } from "@zettel/test-islands/bound";
import { render } from "./render.js";
import { domPointToOffset, offsetToDomPoint } from "./selection.js";
import { kit } from "@zettel/kit";
import { view, type View } from "./islands/island-view.js";

const drawn = (d: Doc, views: readonly View[] = kit.views, schema?: Schema) => render(project(d, undefined, schema === undefined ? undefined : { schema }), { views });
const P = pid("p", 0), C = pid("c", 0);

test("a details with an empty summary and a child paragraph keeps a line in its summary, and the caret goes there", () => {
  const d = doc(marker(C, "details"), marker(P, "paragraph", {}, C), text(pid("p", 1), "body"));
  const { root, map } = drawn(d);
  const summary = root.querySelector("[data-z-details-summary]")!;
  expect([[...summary.childNodes].filter((n) => n.nodeName === "BR").length, offsetToDomPoint(d, map, 1).node]).toEqual([1, summary]);
});

test("a blockquote with empty own text and paragraph children, as the HTML reader makes one, keeps no line of its own", () => {
  const d = doc(marker(C, "blockquote"), marker(P, "paragraph", {}, C), text(pid("p", 1), "a"), marker(pid("q", 0), "paragraph", {}, C), text(pid("q", 1), "b"));
  const quote = drawn(d).root.querySelector("blockquote")!;
  expect([quote.querySelectorAll(":scope > br").length, quote.firstElementChild?.tagName]).toEqual([0, "P"]);
});

test("an empty todo item with a sub-list keeps its own line after its box, and the caret goes to that line, not into the sub-list", () => {
  const L = pid("l", 0), I = pid("i", 0), M = pid("m", 0);
  const d0 = doc(marker(L, "list"), marker(I, "list-item", {}, L), marker(M, "list", {}, I), marker(P, "list-item", {}, M), text(pid("p", 1), "child"));
  const d = applyOp(d0, addMark(d0, 1, 2, "checked", pid("k", 0), false));
  const { root, map } = drawn(d);
  const li = root.querySelector("li")!;
  expect([[...li.children].map((c) => c.tagName), offsetToDomPoint(d, map, 2)]).toEqual([["INPUT", "BR", "UL"], { node: li, offset: 1 }]);
});

// A host block drawn with a control before its text, with and without naming its text host.
const host = (named: boolean, editable = false): [readonly View[], Schema] => {
  const callout = view(defineBlock("callout", { contains: ["paragraph"] }), (_attrs, ctx) => {
    const aside = document.createElement("aside");
    const tone = document.createElement("button");
    if (!editable) tone.setAttribute("contenteditable", "false");
    aside.append(tone);
    if (named) ctx.text(aside);
    return aside;
  });
  return [[callout, ...kit.views], createSchema({ name: "host", version: 1, textBlock: "paragraph", use: [kitDefinitions, callout.definition] })];
};
const calloutDoc = doc(marker(C, "callout"), marker(P, "paragraph", {}, C), text(pid("p", 1), "child"));

test("a host block whose view names its text host keeps a line after its control when child blocks follow, and the caret goes there both ways", () => {
  const { root, map } = drawn(calloutDoc, ...host(true));
  const aside = root.querySelector("aside")!;
  expect([
    [...aside.children].map((c) => c.tagName),
    offsetToDomPoint(calloutDoc, map, 1),
    [0, 1, 2].map((i) => domPointToOffset(calloutDoc, map, aside, i)),
  ]).toEqual([["BUTTON", "BR", "P"], { node: aside, offset: 1 }, [1, 1, 1]]);
});

test("a host block whose view does not name its text host keeps no line of its own when child blocks follow", () => {
  const aside = drawn(calloutDoc, ...host(false)).root.querySelector("aside")!;
  expect([...aside.children].map((c) => c.tagName)).toEqual(["BUTTON", "P"]);
});
// Past a control that takes a caret, ArrowLeft stepped into its label instead of leaving the line
// (hunt 3, item I; Julian 2026-12-23, 'Only skip non-editable controls'): the caret stays first.
test("a host block whose control takes a caret keeps the caret before it on its empty line", () => {
  const { root, map } = drawn(calloutDoc, ...host(true, true));
  const aside = root.querySelector("aside")!;
  expect([[...aside.children].map((c) => c.tagName), offsetToDomPoint(calloutDoc, map, 1)]).toEqual([["BUTTON", "BR", "P"], { node: aside, offset: 0 }]);
});

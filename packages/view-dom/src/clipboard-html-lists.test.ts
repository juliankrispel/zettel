// @vitest-environment jsdom
// What the HTML reader makes of lists: each item's block type, its parent, its text and its marks,
// with the ids it was given, so a change to how items are named shows here.
import { expect, test } from "vitest";
import { createAllocator, createSchema, defineBlock, doc, type Schema } from "@zettel/model";
import { project } from "@zettel/projection";
import { schemaOf } from "@zettel/editor";
import { blocks as defaultBlocks, kit } from "@zettel/kit";
import { kitDefinitions } from "@zettel/test-islands";
import { htmlContent } from "./clipboard-html.js";
import { view, type View } from "./islands/island-view.js";

// Each run as `type#counter^parent` for a marker (parent `-` when it has none) or its text quoted;
// then each mark as `type=value@from-to`.
const read = (html: string, views: readonly View[] = kit.views, schema: Schema = schemaOf(kit)): string[] => {
  const out = htmlContent({ source: html, plain: "", block: true }, createAllocator("p"), 0, undefined, schema, views)!;
  return [
    ...out.content.map((r) => r.kind === "marker" ? `${r.markerType}#${r.id.counter}^${r.parent?.counter ?? "-"}` : r.kind === "text" ? JSON.stringify(r.text) : r.kind),
    ...out.marks.map((m) => `${m.type}=${String(m.value)}@${m.from}-${m.to}`),
  ];
};

test("a bullet list, an ordered list with a nested list, and a todo list", () => {
  expect(read("<ul><li>a</li><li>b</li></ul>")).toEqual(["list#0^-", "list-item#1^0", '"a"', "list-item#3^0", '"b"']);
  expect(read("<ol><li>one</li><li>two<ul><li>n</li></ul></li></ol>")).toEqual(["ordered-list#0^-", "list-item#1^0", '"one"', "list-item#5^0", '"two"', "list#9^5", "list-item#10^9", '"n"']);
  expect(read('<ul><li><input type="checkbox" checked>t</li><li><input type="checkbox">u</li></ul>')).toEqual(["list#0^-", "list-item#1^0", '"t"', "list-item#3^0", '"u"', "checked=true@1-2", "checked=false@3-4"]);
});

test("a sub-list before any item makes an empty item to hold it", () => {
  expect(read("<ul><ul><li>x</li></ul><li>a</li></ul>")).toEqual(["list#0^-", "list-item#1^0", "list#2^1", "list-item#3^2", '"x"', "list-item#5^0", '"a"']);
});

test("a sub-list beside the items it follows (Google Docs) belongs to the item before it", () => {
  expect(read("<ul><li>a</li><ul><li>b</li></ul></ul>")).toEqual(["list#0^-", "list-item#1^0", '"a"', "list#3^1", "list-item#4^3", '"b"']);
});

test("a second paragraph in an item, and paragraphs in a wrapper inside an item, are the next items", () => {
  expect(read("<ul><li><p>a</p><p>b</p></li></ul>")).toEqual(["list#0^-", "list-item#1^0", '"a"', "list-item#3^0", '"b"']);
  expect(read("<ul><li><div><p>a</p><p>b</p></div></li></ul>")).toEqual(["list#0^-", "list-item#1^0", '"a"', "list-item#3^0", '"b"']);
  expect(read("<ul><li>a<div><p>b</p><ul><li>c</li></ul></div></li></ul>")).toEqual(["list#0^-", "list-item#1^0", '"a"', "list-item#3^0", '"b"', "list#5^3", "list-item#6^5", '"c"']);
});

// A host block that a view draws as, and reads from, `<li>`.
const step = view(defineBlock("step"), () => document.createElement("li"), { fromHtml: (el) => el.tagName === "LI" ? {} : null });
const stepSchema = createSchema({ name: "steps", version: 1, textBlock: "paragraph", use: [kitDefinitions, step.definition] });

// The same, with a list that may contain `step`.
const stepListSchema = createSchema({
  name: "steps", version: 1, textBlock: "paragraph",
  use: [kitDefinitions.filter((d) => d !== defaultBlocks.list), defineBlock("list", { text: false, contains: ["list-item", "step"] }), step.definition],
});

test("an <li> a host view claims becomes that view's block where the list may contain it, and so do the items made from its second paragraph", () => {
  const views = [step, ...kit.views];
  expect(read("<ul><li>a</li><li><p>b</p><p>c</p></li></ul>", views, stepListSchema)).toEqual(["list#0^-", "step#1^0", '"a"', "step#3^0", '"b"', "step#5^0", '"c"']);
  expect(read("<ul><li><div><p>a</p><p>b</p></div></li></ul>", views, stepListSchema)).toEqual(["list#0^-", "step#1^0", '"a"', "step#3^0", '"b"']);
});

test("an <li> a host view claims, in a list that may not contain that view's block, is the list's own item, inside the list", () => {
  const out = htmlContent({ source: "<ul><li>a</li><li>b</li></ul>", plain: "", block: true }, createAllocator("p"), 0, undefined, stepSchema, [step, ...kit.views])!;
  const tree = project(doc(...out.content), undefined, { schema: stepSchema }).children.map((n) => [n.blockType, n.children.map((c) => c.blockType)]);
  expect([read("<ul><li>a</li><li>b</li></ul>", [step, ...kit.views], stepSchema), tree]).toEqual([
    ["list#0^-", "list-item#1^0", '"a"', "list-item#3^0", '"b"'],
    [["list", ["list-item", "list-item"]]],
  ]);
});

// A host list drawn as <ul>, holding `entry` items no view claims.
const hostList = (contains: readonly string[]): [readonly View[], Schema] => {
  const bullets = view(defineBlock("bullets", { text: false, contains }), () => document.createElement("ul"), { fromHtml: (el) => el.tagName === "UL" ? {} : null });
  const paragraph = kit.views.find((v) => v.definition.name === "paragraph")!;
  return [[bullets, paragraph], createSchema({
    name: "host", version: 1, textBlock: "paragraph",
    use: [defaultBlocks.paragraph, bullets.definition, defineBlock("entry"), defineBlock("group", { text: false, contains: ["entry"] })],
  })];
};

test("an unclaimed <li> is the first block the list may contain that holds text", () => {
  expect([read("<ul><li>a</li></ul>", ...hostList(["entry"])), read("<ul><li>a</li></ul>", ...hostList(["group", "entry"]))]).toEqual([
    ["bullets#0^-", "entry#1^0", '"a"'],
    ["bullets#0^-", "entry#1^0", '"a"'],
  ]);
});

test("a list whose block may contain no block that holds text is read as any other claimed block", () => {
  expect([read("<ul><li>a</li></ul>", ...hostList([])), read("<ul><li>a</li></ul>", ...hostList(["group"]))]).toEqual([
    ["bullets#0^-", "paragraph#1^0", '"a"'],
    ["bullets#0^-", "paragraph#1^0", '"a"'],
  ]);
});

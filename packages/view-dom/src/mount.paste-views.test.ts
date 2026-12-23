// @vitest-environment jsdom
import { test, expect, beforeEach, afterEach } from "vitest";
import { probe } from "./testing.js";
import { apply, createSchema, defineBlock, defineIsland, defineMark, doc, island, marker, pid, text, tx, type Doc, type Skip } from "@zettel/model";
import { rootBlocks } from "@zettel/projection";
import { addMark, mount, project } from "@zettel/test-islands/bound";
import { cellKey, figure, kitDefinitions, table, tableIsland } from "@zettel/test-islands";
import type { MountHandle } from "./mount.js";
import { blocks as defaultBlocks, kit } from "@zettel/kit";
import { defaultPaste } from "./default-paste.js";
import type { EditorState } from "./commands.js";
import { view, type Island, type View } from "./islands/island-view.js";

// A host's own block and mark read back from pasted HTML by the views that draw them.
// The fixture is ../demo/paste-views.ts's page; the HTML strings are what Chromium put on the
// clipboard for it, measured, with the computed styles shortened.

const callout = defineBlock("callout", { attrs: { tone: ["info", "warn"] } });
const highlight = defineMark("highlight", { expands: true });
const drawCallout = ({ tone }: { readonly tone?: "info" | "warn" }): HTMLElement => {
  const el = document.createElement("aside");
  el.className = "callout";
  if (tone !== undefined) el.dataset["tone"] = tone;
  return el;
};
const drawHighlight = (): HTMLElement => document.createElement("mark");
const calloutView = view(callout, drawCallout);
const highlightView = view(highlight, drawHighlight);
// The same two, reading their own HTML back.
const readsCallout = view(callout, drawCallout, { fromHtml: (el) => el.matches("aside.callout") ? { tone: el.dataset["tone"] } : null });
const readsHighlight = view(highlight, drawHighlight, { fromHtml: (el) => el.tagName === "MARK" });

const noteIsland = defineIsland("note");
const noteView = (fromHtml: NonNullable<Island["fromHtml"]>): Island => ({ definition: noteIsland, view: () => document.createElement("div"), fromHtml });
const schema = createSchema({ name: "paste-views", version: 1, textBlock: "paragraph", use: [kitDefinitions, callout, highlight, table.definition, noteIsland] });
const hostViews: readonly View[] = [...kit.views, calloutView, highlightView, table];
const readingViews: readonly View[] = [...kit.views, readsCallout, readsHighlight, table];

// The demo page: paragraph "before", callout {tone: "warn"} "note text" with highlight on "text", paragraph "after".
const pageDoc = (): Doc => {
  const start = doc(
    marker(pid("base", 0), "paragraph"),
    text(pid("base", 1), "before"),
    marker(pid("base", 10), "callout"),
    text(pid("base", 11), "note text"),
    marker(pid("base", 30), "paragraph"),
    text(pid("base", 31), "after"),
  );
  return apply(start, tx({ origin: "seed", peer: "base" },
    addMark(start, 7, 8, "tone", pid("base", 50), "warn", undefined, schema),
    addMark(start, 13, 17, "highlight", pid("base", 51), undefined, undefined, schema),
  ));
};
const PAGE = `<p>before</p><aside class="callout" data-tone="warn">note <mark>text</mark></aside><p>after</p>`;

const ACROSS = `<p data-z="base:0" id="a" style="font-weight: 400;">fore</p><aside class="callout" data-tone="warn" data-z="base:10" id="b" style="font-weight: 400;">note <mark>text</mark></aside><p data-z="base:30" id="c" style="font-weight: 400;">aft</p>`;
const HOST_ASIDE = `<aside class="callout" data-tone="warn">hi</aside>`;

const listDoc = (): Doc => doc(marker(pid("a", 0), "list"), marker(pid("a", 1), "list-item", {}, pid("a", 0)), text(pid("a", 2), "aaa"));
const quoteDoc = (): Doc => doc(marker(pid("q", 0), "blockquote"), marker(pid("q", 1), "paragraph", {}, pid("q", 0)), text(pid("q", 2), "quoted"));
const cellDoc = (): Doc => {
  const row = pid("r", 0);
  const col = pid("c", 0);
  const cell = doc(marker(pid("m", 0), "paragraph"), text(pid("x", 0), "cell"));
  return doc(marker(pid("p", 0), "paragraph"), tableIsland(pid("t", 0), [row], [col], { [cellKey(row, col)]: cell }));
};
const xDoc = (): Doc => doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "x"));

let root: HTMLElement;
let handle: MountHandle | undefined;
let skips: Skip[];

beforeEach(() => {
  root = document.createElement("div");
  document.body.appendChild(root);
  skips = [];
});

afterEach(() => {
  handle?.destroy();
  handle = undefined;
  root.remove();
});

const mountPage = (d: Doc = pageDoc(), views: readonly View[] = hostViews): MountHandle =>
  mount(root, d, { schema, views, onSkip: (skip) => skips.push(skip) });

const firePaste = (plain: string, html: string, host: HTMLElement = root): boolean => {
  const event = new InputEvent("beforeinput", { inputType: "insertFromPaste", cancelable: true, bubbles: true });
  Object.defineProperty(event, "dataTransfer", {
    value: { getData: (type: string) => type === "text/plain" ? plain : type === "text/html" ? html : "" },
  });
  return host.dispatchEvent(event);
};

const caretIn = (el: Element, offset: number): void => {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const t = walker.nextNode();
  const range = document.createRange();
  if (t === null) range.setStart(el, 0);
  else range.setStart(t, offset);
  range.collapse(true);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
};

// What the surface draws, without the attributes core adds to every element.
const drawn = (el: Element = root): string => {
  const copy = el.cloneNode(true) as Element;
  for (const node of copy.querySelectorAll("*")) {
    for (const name of [...node.getAttributeNames()]) if (name.startsWith("data-z") || name === "contenteditable" || name === "id") node.removeAttribute(name);
  }
  return copy.innerHTML;
};

// A paste whose handler throws: the message that reached the window, and whether the browser was left the gesture.
const throwing = (paste: () => boolean): { errors: string[]; leftToBrowser: boolean } => {
  const errors: string[] = [];
  const onError = (e: ErrorEvent): void => { errors.push(e.message); e.preventDefault(); };
  window.addEventListener("error", onError);
  const leftToBrowser = paste();
  window.removeEventListener("error", onError);
  return { errors, leftToBrowser };
};

// ---------------------------------------------------------------- types

test("a block's fromHtml names its attributes by the declaration's keys; a valueless mark's answers a boolean", () => {
  const draw = (): HTMLElement => document.createElement("aside");
  view(callout, draw, { fromHtml: (el) => el.matches("aside.callout") ? { tone: el.dataset["tone"] } : null });
  view(highlight, () => document.createElement("mark"), { fromHtml: (el) => el.tagName === "MARK" });
  // @ts-expect-error -- `loud` is not an attribute the callout declares
  view(callout, draw, { fromHtml: () => ({ loud: "x" }) });
  // @ts-expect-error -- a valueless mark answers true or false, not a value
  view(highlight, () => document.createElement("mark"), { fromHtml: () => "yes" });
});

// ---------------------------------------------------------------- views that read: the round trip

test("the across-blocks capture pasted at the end of \"after\": a second callout, its tone and its highlight kept", () => {
  handle = mountPage(pageDoc(), readingViews);
  caretIn(root.querySelectorAll("p")[1]!, 5);
  firePaste("fore\nnote text\naft", ACROSS);

  expect(drawn()).toBe(`${PAGE}<p>fore</p><aside class="callout" data-tone="warn">note <mark>text</mark></aside><p>aft</p>`);
  expect(probe(handle).escapes()).toBe(0);
  expect(probe(handle).bailed()).toBe(0);
  expect(skips).toEqual([]);
});

test("a lone <mark> pasted mid-paragraph lands highlighted with the highlight view listed, and plain without it", () => {
  handle = mountPage(pageDoc(), readingViews);
  caretIn(root.querySelectorAll("p")[0]!, 3);
  firePaste("te", "<mark>te</mark>");
  expect(drawn(root.querySelector("p")!)).toBe("bef<mark>te</mark>ore");
  handle.destroy();

  handle = mountPage(pageDoc(), [...kit.views, readsCallout, table]);
  caretIn(root.querySelectorAll("p")[0]!, 3);
  firePaste("te", "<mark>te</mark>");
  expect(drawn(root.querySelector("p")!)).toBe("befteore");
});

test("a tone the callout does not declare is dropped: a callout with no tone", () => {
  handle = mountPage(xDoc(), readingViews);
  caretIn(root.querySelector("p")!, 1);
  firePaste("hi", `<aside class="callout" data-tone="loud">hi</aside>`);

  expect(drawn()).toBe(`<p>x</p><aside class="callout">hi</aside>`);
});

test("a claimed block that holds text: its inline nodes are its text, and with no children allowed its blocks follow it", () => {
  handle = mountPage(xDoc(), readingViews);
  caretIn(root.querySelector("p")!, 1);
  firePaste("hi\nnext", `<aside class="callout" data-tone="info">hi <b>there</b><p>next</p></aside>`);

  expect(drawn()).toBe(`<p>x</p><aside class="callout" data-tone="info">hi <strong>there</strong></aside><p>next</p>`);
});

test("a claimed block that holds no text reads every child node as its children", () => {
  const box = defineBlock("box", { text: false, contains: ["paragraph"] });
  const boxView = view(box, () => document.createElement("section"), { fromHtml: (el) => el.tagName === "SECTION" ? {} : null });
  handle = mount(root, xDoc(), { schema: createSchema({ name: "box", version: 1, textBlock: "paragraph", use: [kitDefinitions, box] }), views: [...kit.views, boxView] });
  caretIn(root.querySelector("p")!, 1);
  firePaste("a\nb", `<section><p>a</p>b</section>`);

  expect(drawn()).toBe(`<p>x</p><section><p>a</p><p>b</p></section>`);
});

// A native copy across a grouped mount's groups carries the group elements (data-z-group) around
// the blocks. A group is this editor's own drawing, not the document's: a view that claims a plain
// <div> must not read it as a block.
test("a group a copy carried is not a block, even to a view that claims a plain div", () => {
  const box = defineBlock("box", { text: false, contains: ["paragraph"] });
  const boxView = view(box, () => document.createElement("section"), { fromHtml: (el) => el.tagName === "DIV" ? {} : null });
  handle = mount(root, xDoc(), { schema: createSchema({ name: "box", version: 1, textBlock: "paragraph", use: [kitDefinitions, box] }), views: [...kit.views, boxView] });
  caretIn(root.querySelector("p")!, 1);
  firePaste("a\nb\nc", `<div data-z-group="" data-z-near=""><p data-z="base:0">a</p></div><div data-z-group=""><p data-z="base:10">b</p><div>c</div></div>`);

  expect(drawn(), "the groups are gone and a plain div inside one is still the view's").toBe(`<p>x</p><p>a</p><p>b</p><section><p>c</p></section>`);
});

test("a valued mark is written when its answer fits and is not empty", () => {
  const color = defineMark("color", { expands: true, value: "string" });
  const colorView = view(color, (value) => { const el = document.createElement("span"); el.dataset["c"] = value; return el; }, { fromHtml: (el) => el.dataset["color"] ?? null });
  handle = mount(root, xDoc(), { schema: createSchema({ name: "color", version: 1, textBlock: "paragraph", use: [kitDefinitions, color] }), views: [...kit.views, colorView] });
  caretIn(root.querySelector("p")!, 1);
  firePaste("ab", `<span data-color="red">a</span><span data-color="">b</span>`);

  expect(drawn()).toBe(`<p>x<span data-c="red">a</span>b</p>`);
});

// ---------------------------------------------------------------- where a claimed block lands

test("a host block pasted into a list item joins the item's text, with or without the view reading", () => {
  // A tag that is a block only because a view claims it lands as the structural <aside> does.
  const readsTag = view(callout, drawCallout, { fromHtml: (el) => el.tagName === "X-CALLOUT" ? {} : null });
  for (const [views, html] of [[hostViews, HOST_ASIDE], [readingViews, HOST_ASIDE], [hostViews, "<x-callout>hi</x-callout>"], [[...kit.views, readsTag], "<x-callout>hi</x-callout>"]] as const) {
    handle = mountPage(listDoc(), views);
    caretIn(root.querySelector("li")!, 3);
    firePaste("hi", html);
    expect(drawn()).toBe("<ul><li>aaahi</li></ul>");
    handle.destroy();
  }
  handle = undefined;
});

// ---------------------------------------------------------------- who is asked, in what order

test("an island and a block view claiming one element: the island wins and the block view is not asked", () => {
  const blockAsked: string[] = [];
  const asksCallout = view(callout, drawCallout, { fromHtml: (el) => { blockAsked.push(el.tagName); return {}; } });
  const note = noteView((el) => el.tagName === "ASIDE" ? (ctx) => island(ctx.alloc.alloc(1)[0]!, "note", {}, {}) : null);
  handle = mountPage(xDoc(), [...kit.views, asksCallout, note]);
  caretIn(root.querySelector("p")!, 1);
  firePaste("hi", HOST_ASIDE);

  expect([...handle.getDoc().store.runs()].flatMap((r) => r.kind === "island" ? [r.islandType] : r.kind === "marker" ? [r.markerType] : [])).toEqual(["paragraph", "paragraph", "note"]);
  expect(blockAsked).not.toContain("ASIDE");
});

test("two block views claiming one element: the first listed wins and the second is not asked", () => {
  const other = defineBlock("other");
  const otherAsked: string[] = [];
  const readsOther = view(other, () => document.createElement("section"), { fromHtml: (el) => { otherAsked.push(el.tagName); return {}; } });
  handle = mount(root, xDoc(), { schema: createSchema({ name: "two", version: 1, textBlock: "paragraph", use: [kitDefinitions, callout, other] }), views: [...kit.views, readsCallout, readsOther] });
  caretIn(root.querySelector("p")!, 1);
  firePaste("hi", HOST_ASIDE);

  expect(drawn()).toBe(`<p>x</p><aside class="callout" data-tone="warn">hi</aside>`);
  expect(otherAsked).not.toContain("ASIDE");
});

test("a host <aside> pasted into a quote, the view not reading: a paragraph in the quote", () => {
  handle = mountPage(quoteDoc());
  caretIn(root.querySelector("blockquote p")!, 6);
  firePaste("hi", HOST_ASIDE);

  expect(drawn()).toBe("<blockquote><p>quoted</p><p>hi</p></blockquote>");
});

// Slice 4c: a quote cannot hold a callout, so the callout lands in the quote as the block it holds.
test("a host <aside> pasted into a quote, the view reading: a paragraph in the quote", () => {
  handle = mountPage(quoteDoc(), readingViews);
  caretIn(root.querySelector("blockquote p")!, 6);
  firePaste("hi", HOST_ASIDE);

  expect(drawn()).toBe("<blockquote><p>quoted</p><p>hi</p></blockquote>");
});

test("a host <aside> pasted into a table cell, the view not reading: a paragraph in the cell", () => {
  handle = mountPage(cellDoc());
  const td = root.querySelector<HTMLElement>("td")!;
  caretIn(td.querySelector("p")!, 4);
  firePaste("hi", HOST_ASIDE, td);

  expect(drawn(td)).toBe("<p>cell</p><p>hi</p>");
});

test("a host <aside> pasted into a table cell, the view reading: a callout in the cell", () => {
  handle = mountPage(cellDoc(), readingViews);
  const td = root.querySelector<HTMLElement>("td")!;
  caretIn(td.querySelector("p")!, 4);
  firePaste("hi", HOST_ASIDE, td);

  expect(drawn(td)).toBe(`<p>cell</p><aside class="callout" data-tone="warn">hi</aside>`);
});

// ---------------------------------------------------------------- a reader that throws

const threw = (): never => { throw new Error("threw"); };
const throwers: readonly [string, View, string, string, string][] = [
  // [what, view, plain, html, what lands]: the block and island throws are met planning the edit,
  // the mark's deciding whether the HTML is rich at all.
  // The default paragraph view claims the <p> first, so the callout view is asked only of the <aside>.
  ["a block's fromHtml", view(callout, drawCallout, { fromHtml: threw }), "one\ntwo", "<p>one</p><aside>two</aside>", "<p>xone</p><p>two</p>"],
  ["a mark's fromHtml", view(highlight, drawHighlight, { fromHtml: threw }), "one", "<mark>one</mark>", "<p>xone</p>"],
  ["an island's fromHtml", noteView(threw), "one\ntwo", "<p>one</p><p>two</p>", "<p>xone</p><p>two</p>"],
  // One paragraph is asked of its islands before the paste is read as text or blocks.
  ["an island's fromHtml, asked of one paragraph", noteView(threw), "one", "<p>one</p>", "<p>xone</p>"],
  ["an island's builder", noteView((el) => el.tagName === "ASIDE" ? threw : null), "one\ntwo", "<p>one</p><aside>two</aside>", "<p>xone</p><p>two</p>"],
];

for (const [what, thrower, plain, html, lands] of throwers) {
  test(`${what} that throws: the paste lands as its plain text, one skip is reported, and one undo takes it back`, () => {
    handle = mountPage(xDoc(), [...kit.views, thrower]);
    caretIn(root.querySelector("p")!, 1);

    expect(throwing(() => firePaste(plain, html))).toEqual({ errors: [], leftToBrowser: false });
    expect(drawn()).toBe(lands);
    expect(skips.map((skip) => skip.code)).toEqual(["hook-threw"]);
    expect(skips[0]!.detail).toContain("threw");
    expect(probe(handle).escapes()).toBe(0);

    handle.undo();
    expect(drawn()).toBe("<p>x</p>");
    caretIn(root.querySelector("p")!, 1);
    firePaste("z", "");
    expect(drawn()).toBe("<p>xz</p>");
    handle.undo();
    expect(drawn()).toBe("<p>x</p>");
  });
}

// ---------------------------------------------------------------- one pasted paragraph

// One paragraph joins the line as text (Julian 2026-12-23, 'Join one paragraph') only when it is
// the text block and nothing more: what a host's view reads into it stays.
test("one pasted paragraph a host's view reads as another block stays that block", () => {
  // No attributes: the block's type alone keeps it a block.
  const readsLead = view(callout, drawCallout, { fromHtml: (el) => el.matches("p.lead") ? {} : null });
  handle = mountPage(xDoc(), [readsLead, ...kit.views]);
  caretIn(root.querySelector("p")!, 1);
  firePaste("hi", `<p class="lead">hi</p>`);
  expect(drawn()).toBe(`<p>x</p><aside class="callout">hi</aside>`);
});

test("one pasted paragraph whose text block a host's view reads attributes into stays a block, keeping them", () => {
  const para = defineBlock("para", { attrs: { align: "string" } });
  const own = createSchema({ name: "one-paragraph-attrs", version: 1, textBlock: "para", use: [para] });
  const drawPara = ({ align }: { readonly align?: string }): HTMLElement => {
    const el = document.createElement("p");
    if (align !== undefined) el.style.textAlign = align;
    return el;
  };
  const readsPara = view(para, drawPara, { fromHtml: (el) => el.tagName === "P" ? { align: el.style.textAlign || undefined } : null });
  handle = mount(root, doc(marker(pid("a", 0), "para"), text(pid("a", 1), "x")), { schema: own, views: [readsPara] });
  caretIn(root.querySelector("p")!, 1);
  firePaste("hi", `<p style="text-align: center">hi</p>`);
  expect(drawn()).toBe(`<p>x</p><p style="text-align: center;">hi</p>`);
  handle.undo();
  caretIn(root.querySelector("p")!, 1);
  firePaste("hi", `<p>hi</p>`);
  expect(drawn()).toBe(`<p>xhi</p>`);
});

test("one pasted paragraph in a wrapper a host's view claims stays in that block", () => {
  const box = defineBlock("box", { text: false, contains: ["paragraph"] });
  const boxView = view(box, () => document.createElement("section"), { fromHtml: (el) => el.tagName === "DIV" ? {} : null });
  handle = mount(root, xDoc(), { schema: createSchema({ name: "box", version: 1, textBlock: "paragraph", use: [kitDefinitions, box] }), views: [...kit.views, boxView] });
  caretIn(root.querySelector("p")!, 1);
  firePaste("hi", `<div><p>hi</p></div>`);
  expect(drawn()).toBe(`<p>x</p><section><p>hi</p></section>`);
});

test("one pasted paragraph in a wrapper an island claims is that island", () => {
  const note = noteView((el) => el.matches("div.note") ? (ctx) => island(ctx.alloc.alloc(1)[0]!, "note", {}, {}) : null);
  handle = mountPage(xDoc(), [...kit.views, note]);
  caretIn(root.querySelector("p")!, 1);
  firePaste("n", `<div class="note"><p>n</p></div>`);
  expect([...handle.getDoc().store.runs()].flatMap((r) => r.kind === "island" ? [r.islandType] : [])).toEqual(["note"]);
});

test("one pasted paragraph holding an island stays a block, so the island is built", () => {
  const note = noteView((el) => el.matches("span.note") ? (ctx) => island(ctx.alloc.alloc(1)[0]!, "note", {}, {}) : null);
  handle = mountPage(xDoc(), [...kit.views, note]);
  caretIn(root.querySelector("p")!, 1);
  firePaste("a n", `<p>a <span class="note">n</span></p>`);
  expect([...handle.getDoc().store.runs()].flatMap((r) => r.kind === "island" ? [r.islandType] : [])).toEqual(["note"]);
});

test("core's own refusal of what an island built is contained as a view's throw is: one skip, and the plain text lands", () => {
  const rogue = noteView((el) => el.tagName === "ASIDE" ? (ctx) => island(ctx.alloc.alloc(1)[0]!, "undeclared", {}, {}) : null);
  handle = mountPage(xDoc(), [...kit.views, rogue]);
  caretIn(root.querySelector("p")!, 1);

  expect(throwing(() => firePaste("two", "<aside>two</aside>"))).toEqual({ errors: [], leftToBrowser: false });
  expect(drawn()).toBe("<p>xtwo</p>");
  expect(skips.map((skip) => skip.code)).toEqual(["hook-threw"]);
  expect(skips[0]!.detail).toContain(`paste: island "note" built a "undeclared"`);
});

// ---------------------------------------------------------------- what the schema does not declare

// A schema with paragraphs and nothing else, drawn by the default views it declares.
const paragraphsOnly = createSchema({ name: "plain", version: 1, textBlock: "paragraph", use: [defaultBlocks.paragraph] });
const markerTypes = (d: Doc): string[] => [...d.store.runs()].flatMap((r) => r.kind === "marker" && !r.deleted ? [r.markerType] : []);

// The pasted `# x` half is in @zettel/kit's markdown-paste.test.ts.
test("with a schema that has no heading, a pasted <h1> is a text block reading \"x\"", () => {
  handle = mount(root, doc(marker(pid("a", 0), "paragraph")), { schema: paragraphsOnly });
  caretIn(root.firstElementChild!, 0);
  firePaste("x", "<h1>x</h1>");
  expect(markerTypes(handle.getDoc())).toEqual(["paragraph"]);
  expect(drawn()).toBe("<p>x</p>");
});

// The default views read a heading, a code block, bold and a language; a schema of paragraphs
// alone declares none of them, so what they read is rewritten after reading.
test("what the views read but the schema does not declare: an unknown block is the text block, an undeclared mark or attribute is not written", () => {
  // A mount can list only views its schema declares, so the state is read off one and handed to
  // `defaultPaste` with the default views.
  const written = (plain: string, html: string): { markers: string[]; marks: string[] } => {
    handle = mount(root, doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "x")), { schema: paragraphsOnly });
    caretIn(root.querySelector("p")!, 1);
    let state: EditorState | undefined;
    handle.run((s) => { state = s; return null; });
    const ops = defaultPaste()({ text: plain, html }, { ...state!, views: kit.views })!.ops!;
    const d = handle.getDoc();
    handle.destroy();
    handle = undefined;
    return { markers: markerTypes(apply(d, tx({ origin: "user", peer: "user" }, ...ops))), marks: ops.flatMap((op) => op.op === "mark" ? [op.markOp.type] : []) };
  };
  expect(written("b", "<b>b</b>")).toEqual({ markers: ["paragraph"], marks: [] });
  expect(written("c", `<pre><code class="language-js">c</code></pre>`)).toEqual({ markers: ["paragraph", "paragraph"], marks: [] });
  expect(written("h", "<h1>h</h1>")).toEqual({ markers: ["paragraph", "paragraph"], marks: [] });
});

// ---------------------------------------------------------------- the default vocabulary's rules

const blocksOf = (d: Doc): { type: string; attrs: unknown; text: string }[] =>
  rootBlocks(project(d)).map((b) => ({ type: b.blockType, attrs: b.attrs ?? {}, text: b.inline.map((i) => i.kind === "text" ? i.text : "").join("") }));

test("a code block with a language, copied as this editor draws it and pasted back, keeps its language", () => {
  const start = doc(marker(pid("a", 0), "code"), text(pid("a", 1), "let x"), marker(pid("a", 10), "paragraph"), text(pid("a", 11), "y"));
  handle = mount(root, apply(start, tx({ origin: "seed", peer: "a" }, addMark(start, 0, 1, "lang", pid("a", 50), "js"))));
  const copied = drawn().replace("<p>y</p>", "");
  caretIn(root.querySelector("p")!, 1);
  firePaste("let x", copied);

  expect(copied).toBe(`<pre data-lang="js">let x</pre>`);
  expect(blocksOf(handle.getDoc())).toEqual([
    { type: "code", attrs: { lang: "js" }, text: "let x" },
    { type: "paragraph", attrs: {}, text: "y" },
    { type: "code", attrs: { lang: "js" }, text: "let x" },
  ]);
});

test("a code block's language is also read from another editor's `language-…` class, and its newlines are kept", () => {
  handle = mount(root, xDoc());
  caretIn(root.querySelector("p")!, 1);
  firePaste("a\nb", `<pre><code class="language-ts">a\nb</code></pre>`);

  expect(blocksOf(handle.getDoc())).toEqual([
    { type: "paragraph", attrs: {}, text: "x" },
    { type: "code", attrs: { lang: "ts" }, text: "a\nb" },
  ]);
});

test("a surface whose views leave out the defaults reads nothing: a pasted <strong> is plain text", () => {
  handle = mount(root, xDoc(), { views: [] });
  caretIn(root.firstElementChild!, 1);
  firePaste("b", "<strong>b</strong>");

  expect(rootBlocks(project(handle.getDoc()))[0]!.inline.map((i) => i.kind === "text" ? [i.text, i.attrs["bold"]] : [])).toEqual([["xb", undefined]]);
});

// ---------------------------------------------------------------- text blocks after the paste

const textBlocksAfterX = (schemaFor: Parameters<typeof mount>[2], html: string, plain: string): { type: string; text: string }[] => {
  handle = mount(root, xDoc(), schemaFor);
  caretIn(root.firstElementChild!, 1);
  firePaste(plain, html);
  return blocksOf(handle.getDoc()).map(({ type, text }) => ({ type, text }));
};

test("an item or a summary no view claims is still a block boundary: views that leave out the defaults", () => {
  expect(textBlocksAfterX({ views: [] }, "<ol><li>one</li><li>two</li></ol>", "one\ntwo")).toEqual([
    { type: "paragraph", text: "x" }, { type: "paragraph", text: "one" }, { type: "paragraph", text: "two" },
  ]);
  handle!.destroy();
  expect(textBlocksAfterX({ views: [] }, "<details><summary>s</summary>t</details>", "s\nt")).toEqual([
    { type: "paragraph", text: "x" }, { type: "paragraph", text: "s" }, { type: "paragraph", text: "t" },
  ]);
});

test("an item no view claims is still a block boundary: a schema without lists", () => {
  expect(textBlocksAfterX({ schema: paragraphsOnly }, "<ol><li>one</li><li>two</li></ol>", "one\ntwo")).toEqual([
    { type: "paragraph", text: "x" }, { type: "paragraph", text: "one" }, { type: "paragraph", text: "two" },
  ]);
});

test("a bare <li> outside a list, with the default views, lands as on the base: plain text", () => {
  handle = mount(root, xDoc());
  caretIn(root.querySelector("p")!, 1);
  firePaste("y", "<li>y</li>");

  expect(drawn()).toBe("<p>xy</p>");
});

test("an empty data-lang writes no language", () => {
  handle = mount(root, xDoc());
  caretIn(root.querySelector("p")!, 1);
  firePaste("c", `<pre data-lang="">c</pre>`);

  expect(blocksOf(handle.getDoc())[1]).toEqual({ type: "code", attrs: {}, text: "c" });
});

test("a block fromHtml answering undefined or false (an untyped host) passes", () => {
  for (const answer of [undefined, false]) {
    const loose = view(callout, drawCallout, { fromHtml: (() => answer) as unknown as () => null });
    handle = mountPage(xDoc(), [...kit.views, loose]);
    caretIn(root.querySelector("p")!, 1);
    expect(throwing(() => firePaste("hi", HOST_ASIDE))).toEqual({ errors: [], leftToBrowser: false });
    expect(drawn()).toBe("<p>x</p><p>hi</p>");
    expect(skips).toEqual([]);
    handle.destroy();
  }
  handle = undefined;
});

test("a block fromHtml that throws while paste decides whether lone inline HTML is rich: plain text lands, one skip", () => {
  handle = mountPage(xDoc(), [...kit.views, view(callout, drawCallout, { fromHtml: threw })]);
  caretIn(root.querySelector("p")!, 1);

  expect(throwing(() => firePaste("one", "<span>one</span>"))).toEqual({ errors: [], leftToBrowser: false });
  expect(drawn()).toBe("<p>xone</p>");
  expect(skips.map((skip) => skip.code)).toEqual(["hook-threw"]);
});

// ---------------------------------------------------------------- known limits (as built)

// ---------------------------------------------------------------- as on the base

test("an unclaimed element inside a paragraph or heading reads inline, as on the base: a <div>'s text joins, an image is dropped", () => {
  expect(textBlocksAfterX(undefined, "<h1>a<div>b</div></h1>", "ab")).toEqual([
    { type: "paragraph", text: "x" }, { type: "heading", text: "ab" },
  ]);
  handle!.destroy();
  expect(textBlocksAfterX(undefined, "<h2>a<img alt=z></h2>", "a")).toEqual([
    { type: "paragraph", text: "x" }, { type: "heading-2", text: "a" },
  ]);
});

test("an inline image in a paragraph's text is dropped, as on the base", () => {
  expect(textBlocksAfterX(undefined, `<p>hi <img alt="😀" src="https://example.com/e.png"> there</p>`, "hi 😀 there")).toEqual([
    { type: "paragraph", text: "x" }, { type: "paragraph", text: "hi  there" },
  ]);
});

test("a child a block view claims, inside a heading, is a block after the heading", () => {
  expect(textBlocksAfterX({ schema, views: readingViews }, `<h1>a<aside class="callout">b</aside>c</h1>`, "a\nb\nc")).toEqual([
    { type: "paragraph", text: "x" }, { type: "heading", text: "ac" }, { type: "callout", text: "b" },
  ]);
});

test("an image an island claims, inside a paragraph with text, is a figure after the paragraph (the base dropped it)", () => {
  const figureSchema = createSchema({ name: "fig", version: 1, textBlock: "paragraph", use: [kitDefinitions, figure.definition] });
  expect(textBlocksAfterX({ schema: figureSchema, views: [...kit.views, figure] }, `<p>a<img src="d.png" alt="d">b</p>`, "ab")).toEqual([
    { type: "paragraph", text: "x" }, { type: "paragraph", text: "ab" }, { type: "paragraph", text: "" },
  ]);
  expect([...handle!.getDoc().store.runs()].flatMap((r) => r.kind === "island" ? [r.islandType] : [])).toEqual(["figure"]);
});

// Slice 4c: the details is an item that joins the caret's; its body, a paragraph an item can hold, stays under it.
test("pasted into a list item: bare <li>s read inline as on the base, a details' summary joins and its body stays under it", () => {
  handle = mountPage(listDoc());
  caretIn(root.querySelector("li")!, 3);
  firePaste("a b\nc", "<li>a <b>b</b></li><li>c</li>");
  expect(drawn()).toBe("<ul><li>aaaa <strong>b</strong>c</li></ul>");
  handle.destroy();

  handle = mountPage(listDoc());
  caretIn(root.querySelector("li")!, 3);
  firePaste("s\nt", "<details><summary>s</summary>t</details>");
  expect(drawn()).toBe("<ul><li>aaas<p>t</p></li></ul>");
});

test("a rich <li> with no list around it, pasted mid-paragraph, reads inline as on the base", () => {
  handle = mount(root, doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "hello")));
  caretIn(root.querySelector("p")!, 2);
  firePaste("a b", "<li>a <b>b</b></li>");

  expect(drawn()).toBe("<p>hea <strong>b</strong>llo</p>");
});

test("KNOWN LIMIT: a callout inside a pasted list item is written under the item, which cannot hold it, so it draws after the list", () => {
  handle = mountPage(xDoc(), readingViews);
  caretIn(root.querySelector("p")!, 1);
  firePaste("a\nb", `<ul><li>a<aside class="callout">b</aside></li></ul>`);

  expect(drawn()).toBe(`<p>x</p><ul><li>a</li></ul><aside class="callout">b</aside>`);
});

// WebKit's copy of a selection ending at the start of a block inside a group closes that group with a
// stray </p> in place of its </div> (measured 2026-12-20, grouped.e2e.ts), and an HTML parser makes a
// stray </p> an empty <p>: the grouped paste gained an empty line the ungrouped one did not. Each
// grouped copy lands as the same copy ungrouped does.
const pasteOf = (html: string): string => {
  handle?.destroy();
  root.replaceChildren();
  handle = mount(root, xDoc(), { schema, views: hostViews });
  caretIn(root.querySelector("p")!, 1);
  firePaste("a\nb\n", html);
  return drawn();
};
const TAIL = `<br class="Apple-interchange-newline">`;
test("WebKit's copy across two groups, closed by a stray </p>, lands as its ungrouped copy does", () => {
  const grouped = pasteOf(`<!DOCTYPE html><div data-z-group="" data-z-near=""><p data-z="seed:1">a</p></div><div data-z-group="" data-z-near=""><p data-z="seed:2">b</p></p>${TAIL}`);
  expect(grouped).toBe(pasteOf(`<!DOCTYPE html><p data-z="seed:1">a</p><p data-z="seed:2">b</p>${TAIL}`));
});
test("Firefox's copy across two groups, carrying the next block's empty start, lands as its ungrouped copy does", () => {
  const grouped = pasteOf(`<div data-z-group="" data-z-near=""><p data-z="seed:1">a</p></div><div data-z-group="" data-z-near=""><p data-z="seed:2">b</p><p data-z="seed:3"></p></div>`);
  expect(grouped).toBe(pasteOf(`<p data-z="seed:1">a</p><p data-z="seed:2">b</p><p data-z="seed:3"></p>`));
});

// @vitest-environment jsdom
import { test, expect, beforeEach, afterEach } from "vitest";
import { addMark, apply, createSchema, defaultBlocks, defaultDefinitions, defineBlock, defineIsland, defineMark, doc, marker, pid, text, tx, type Doc, type Skip } from "@zettel/model";
import { cellKey, table, tableIsland } from "@zettel/test-islands";
import { mount, type MountHandle } from "./mount.js";
import { defaultViews } from "./default-views.js";
import { view, type Island, type View } from "./islands/island-view.js";

// A host's own block and mark read back from pasted HTML by the views that draw them (paste slice
// 4a). The fixture is ../demo/paste-views.ts's page; the HTML strings are what Chromium put on the
// clipboard for it (the plan's "Facts measured on the base"), with the computed styles shortened.

const callout = defineBlock("callout", { attrs: { tone: ["info", "warn"] } });
const highlight = defineMark("highlight", { expands: true });
const calloutView = view(callout, ({ tone }) => {
  const el = document.createElement("aside");
  el.className = "callout";
  if (tone !== undefined) el.dataset["tone"] = tone;
  return el;
});
const highlightView = view(highlight, () => document.createElement("mark"));
const schema = createSchema({ name: "paste-views", version: 1, textBlock: "paragraph", use: [defaultDefinitions, callout, highlight, table.definition] });
const hostViews: readonly View[] = [...defaultViews, calloutView, highlightView, table];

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

const ACROSS = `<p data-z="base:0" id="a" style="font-weight: 400;">fore</p><aside class="callout" data-tone="warn" data-z="base:10" id="b" style="font-weight: 400;">note <mark>text</mark></aside><p data-z="base:30" id="c" style="font-weight: 400;">aft</p>`;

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

// ---------------------------------------------------------------- pinned on the base (step 1)

test("BASE: the across-blocks capture pasted at the end of \"after\": the callout arrives as a paragraph with no highlight", () => {
  handle = mountPage();
  caretIn(root.querySelectorAll("p")[1]!, 5);
  firePaste("fore\nnote text\naft", ACROSS);

  expect(drawn()).toBe(`<p>before</p><aside class="callout" data-tone="warn">note <mark>text</mark></aside><p>after</p><p>fore</p><p>note text</p><p>aft</p>`);
  expect(handle.escapes()).toBe(0);
  expect(handle.bailed()).toBe(0);
});

test("BASE: a lone <mark> pasted mid-paragraph lands as plain text", () => {
  handle = mountPage();
  caretIn(root.querySelectorAll("p")[0]!, 3);
  firePaste("te", "<mark>te</mark>");

  expect(drawn(root.querySelector("p")!)).toBe("befteore");
});

const HOST_ASIDE = `<aside class="callout" data-tone="warn">hi</aside>`;

test("BASE: a host <aside> pasted into a list item joins the item's text", () => {
  handle = mountPage(doc(marker(pid("a", 0), "list"), marker(pid("a", 1), "list-item", {}, pid("a", 0)), text(pid("a", 2), "aaa")));
  caretIn(root.querySelector("li")!, 3);
  firePaste("hi", HOST_ASIDE);

  expect(drawn()).toBe("<ul><li>aaahi</li></ul>");
});

test("BASE: a host <aside> pasted into a quote is a paragraph in the quote", () => {
  handle = mountPage(doc(marker(pid("q", 0), "blockquote"), marker(pid("q", 1), "paragraph", {}, pid("q", 0)), text(pid("q", 2), "quoted")));
  caretIn(root.querySelector("blockquote p")!, 6);
  firePaste("hi", HOST_ASIDE);

  expect(drawn()).toBe("<blockquote><p>quoted</p><p>hi</p></blockquote>");
});

test("BASE: a host <aside> pasted into a table cell is a paragraph in the cell", () => {
  const row = pid("r", 0);
  const col = pid("c", 0);
  const cell = doc(marker(pid("m", 0), "paragraph"), text(pid("x", 0), "cell"));
  handle = mountPage(doc(marker(pid("p", 0), "paragraph"), tableIsland(pid("t", 0), [row], [col], { [cellKey(row, col)]: cell })));
  const td = root.querySelector<HTMLElement>("td")!;
  caretIn(td.querySelector("p")!, 4);
  firePaste("hi", HOST_ASIDE, td);

  expect(drawn(td)).toBe("<p>cell</p><p>hi</p>");
});

const noteIsland = defineIsland("note");
const noteSchema = createSchema({ name: "note", version: 1, textBlock: "paragraph", use: [defaultDefinitions, noteIsland] });
const noteView = (fromHtml: Island["fromHtml"]): Island => ({ definition: noteIsland, view: () => document.createElement("div"), fromHtml });

test("BASE: an island whose fromHtml throws: the error escapes the handler, the browser is refused, the document is untouched", () => {
  const thrower = noteView(() => { throw new Error("fromHtml threw"); });
  handle = mount(root, doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "x")), { schema: noteSchema, views: [...defaultViews, thrower], onSkip: (skip) => skips.push(skip) });
  const before = handle.getDoc();
  caretIn(root.querySelector("p")!, 1);

  expect(throwing(() => firePaste("one\ntwo", "<p>one</p><p>two</p>"))).toEqual({ errors: ["fromHtml threw"], leftToBrowser: false });
  expect(handle.getDoc()).toBe(before);
  expect(skips).toEqual([]);
});

test("BASE: an island whose builder throws: the error escapes the handler, the browser is refused, the document is untouched", () => {
  const thrower = noteView((el) => el.tagName === "ASIDE" ? () => { throw new Error("builder threw"); } : null);
  handle = mount(root, doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "x")), { schema: noteSchema, views: [...defaultViews, thrower], onSkip: (skip) => skips.push(skip) });
  const before = handle.getDoc();
  caretIn(root.querySelector("p")!, 1);

  expect(throwing(() => firePaste("one\ntwo", "<p>one</p><aside>two</aside>"))).toEqual({ errors: ["builder threw"], leftToBrowser: false });
  expect(handle.getDoc()).toBe(before);
  expect(skips).toEqual([]);
});

// A schema without headings, drawn by the default views it declares.
const noHeadings = createSchema({ name: "plain", version: 1, textBlock: "paragraph", use: [defaultBlocks.paragraph] });
const markerTypes = (d: Doc): string[] => [...d.store.runs()].flatMap((r) => r.kind === "marker" && !r.deleted ? [r.markerType] : []);

test("BASE: with a schema that has no heading, a pasted <h1> and a pasted `# x` write a heading marker", () => {
  handle = mount(root, doc(marker(pid("a", 0), "paragraph")), { schema: noHeadings });
  caretIn(root.firstElementChild!, 0);
  firePaste("x", "<h1>x</h1>");
  expect(markerTypes(handle.getDoc())).toEqual(["heading"]);
  handle.destroy();

  handle = mount(root, doc(marker(pid("a", 0), "paragraph")), { schema: noHeadings });
  caretIn(root.firstElementChild!, 0);
  firePaste("# x", "");
  expect(markerTypes(handle.getDoc())).toEqual(["heading"]);
});

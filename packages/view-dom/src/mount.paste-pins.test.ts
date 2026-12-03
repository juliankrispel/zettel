// @vitest-environment jsdom
// Paste slice 4b, step 1: what the base does at the places the `paste` list will touch, pinned
// before anything moves. Each test says what it pins; the slice's report says which ones flip.
import { test, expect, beforeEach, afterEach } from "vitest";
import { createSchema, defaultDefinitions, doc, marker, pid, text, materialize, type Doc, type Skip } from "@zettel/model";
import { mount, project } from "@zettel/test-islands/bound";
import { cellKey, table, tableIsland } from "@zettel/test-islands";
import type { MountHandle } from "./mount.js";
import { defaultViews } from "./default-views.js";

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

const forestShape = (d: Doc): string => {
  const walk = (n: any, depth: number): string => {
    const own = (n.inline ?? []).map((c: any) => c.text ?? "").join("");
    const head = "  ".repeat(depth) + (n.blockType ?? n.kind) + (own ? ` "${own}"` : "");
    return [head, ...(n.children ?? []).map((c: any) => walk(c, depth + 1))].join("\n");
  };
  return walk(project(d) as any, 0);
};

const firePaste = (plain: string, html = "", host: HTMLElement = root): void => {
  const event = new InputEvent("beforeinput", { inputType: "insertFromPaste", cancelable: true, bubbles: true });
  Object.defineProperty(event, "dataTransfer", {
    value: { getData: (type: string) => type === "text/plain" ? plain : type === "text/html" ? html : "" },
  });
  host.dispatchEvent(event);
};
const fireType = (data: string, host: HTMLElement = root): void => {
  host.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data, cancelable: true, bubbles: true }));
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

const drawn = (el: Element = root): string => {
  const copy = el.cloneNode(true) as Element;
  for (const node of copy.querySelectorAll("*")) {
    for (const name of [...node.getAttributeNames()]) if (name.startsWith("data-z") || name === "contenteditable" || name === "id") node.removeAttribute(name);
  }
  return copy.innerHTML;
};

const paraDoc = (): Doc => doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "hello"));
const listDoc = (): Doc => doc(marker(pid("a", 0), "list"), marker(pid("a", 1), "list-item", {}, pid("a", 0)), text(pid("a", 2), "aaa"));
const quoteDoc = (): Doc => doc(marker(pid("q", 0), "blockquote"), marker(pid("q", 1), "paragraph", {}, pid("q", 0)), text(pid("q", 2), "quoted"));
const cellDoc = (): Doc => {
  const row = pid("r", 0);
  const col = pid("c", 0);
  const cell = doc(marker(pid("m", 0), "paragraph"), text(pid("x", 0), "cell"));
  return doc(marker(pid("p", 0), "paragraph"), tableIsland(pid("t", 0), [row], [col], { [cellKey(row, col)]: cell }));
};

// ---------------------------------------------------------------- undo

// Flipped by slice 4b: on the base the typing joined the paste's step.
test("typing right after a plain paste starts its own undo step", () => {
  handle = mount(root, paraDoc());
  caretIn(root.querySelector("p")!, 5);
  firePaste(" world");
  fireType("!");
  expect(materialize(handle.getDoc())).toBe(" hello world!");
  handle.undo();
  expect(materialize(handle.getDoc())).toBe(" hello world");
  handle.undo();
  expect(materialize(handle.getDoc())).toBe(" hello");
});

test("typing right after a rich paste starts its own undo step", () => {
  handle = mount(root, paraDoc());
  caretIn(root.querySelector("p")!, 5);
  firePaste("bold", "<b>bold</b>");
  fireType("!");
  expect(drawn()).toBe("<p>hello<strong>bold!</strong></p>");
  handle.undo();
  expect(drawn()).toBe("<p>hello<strong>bold</strong></p>");
  handle.undo();
  expect(materialize(handle.getDoc())).toBe(" hello");
});

// ---------------------------------------------------------------- an empty clipboard

test("PIN: an empty clipboard is an unsupported-input skip and a bail", () => {
  handle = mount(root, paraDoc(), { onSkip: (skip) => skips.push(skip) });
  caretIn(root.querySelector("p")!, 5);
  firePaste("");
  expect(materialize(handle.getDoc())).toBe(" hello");
  expect(skips.map((s) => s.code)).toEqual(["unsupported-input"]);
  expect(handle.bailed()).toBe(1);
});

test("PIN: empty text beside HTML that is not rich is the same skip and bail", () => {
  handle = mount(root, paraDoc(), { onSkip: (skip) => skips.push(skip) });
  caretIn(root.querySelector("p")!, 5);
  firePaste("", "<span></span>");
  expect(materialize(handle.getDoc())).toBe(" hello");
  expect(skips.map((s) => s.code)).toEqual(["unsupported-input"]);
  expect(handle.bailed()).toBe(1);
});

// ---------------------------------------------------------------- plain lines in other blocks

test("PIN: lines pasted in a top-level heading become text blocks", () => {
  handle = mount(root, doc(marker(pid("a", 0), "heading"), text(pid("a", 1), "Title")));
  caretIn(root.querySelector("h1")!, 5);
  firePaste("\none\ntwo");
  expect(forestShape(handle.getDoc())).toBe('root\n  heading "Title"\n  paragraph "one"\n  paragraph "two"');
});

test("PIN: lines pasted in a code block become text blocks", () => {
  handle = mount(root, doc(marker(pid("a", 0), "code"), text(pid("a", 1), "x")));
  caretIn(root.querySelector("pre")!, 1);
  firePaste("\none\ntwo");
  expect(forestShape(handle.getDoc())).toBe('root\n  code "x"\n  paragraph "one"\n  paragraph "two"');
});

// ---------------------------------------------------------------- a range over a hidden block

// Flipped by slice 4b: the handlers are not asked over a hidden block, so the plain text lands,
// carved around it. On the base the paste landed rich, with a stray empty paragraph.
test("a rich paste over a range covering a hidden block lands as its plain text, the hidden block untouched", () => {
  handle = mount(root, doc(
    marker(pid("a", 0), "paragraph"), text(pid("a", 1), "hello"),
    marker(pid("h", 0), "heading"), text(pid("h", 1), "hidden"),
    marker(pid("b", 0), "paragraph"), text(pid("b", 1), "world"),
  ), { showBlock: (type) => type !== "heading" });
  const ps = root.querySelectorAll("p");
  const range = document.createRange();
  range.setStart(ps[0]!.firstChild!, 2);
  range.setEnd(ps[1]!.firstChild!, 3);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
  firePaste("X", "<p><b>X</b></p>");
  expect(forestShape(handle.getDoc())).toBe('root\n  paragraph "heX"\n  heading "hidden"\n  paragraph "ld"');
  expect(drawn()).toBe("<p>heX</p><p>ld</p>");
});

// ---------------------------------------------------------------- markdown through bare mount

// Flipped by slice 4b: bare `mount` reads no Markdown, so these land as their literal text. The
// base results are pinned through `createEditor` in @zettel/editor's markdown-paste.test.ts.
test("markdown pasted in a list item through bare mount lands as its literal text", () => {
  handle = mount(root, listDoc());
  caretIn(root.querySelector("li")!, 3);
  firePaste("**b** one\n\n- two\n- three");
  expect(drawn()).toBe("<ul><li>aaa**b** one</li><li><br></li><li>- two</li><li>- three</li></ul>");
});

test("markdown pasted in a quote through bare mount lands as its literal text", () => {
  handle = mount(root, quoteDoc());
  caretIn(root.querySelector("blockquote p")!, 6);
  firePaste("# T\n\n**b**");
  expect(drawn()).toBe("<blockquote><p>quoted# T</p><p><br></p><p>**b**</p></blockquote>");
});

test("markdown pasted in a table cell through bare mount lands as its literal text", () => {
  handle = mount(root, cellDoc(), { views: [...defaultViews, table], schema: createSchema({ name: "pins", version: 1, textBlock: "paragraph", use: [defaultDefinitions, table.definition] }) });
  const td = root.querySelector<HTMLElement>("td")!;
  caretIn(td.querySelector("p")!, 4);
  firePaste("**b**\n\n- one\n- two", "", td);
  expect(drawn(td)).toBe("<p>cell**b**</p><p><br></p><p>- one</p><p>- two</p>");
});

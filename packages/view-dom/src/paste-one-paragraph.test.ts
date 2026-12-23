// @vitest-environment jsdom
// A paste of exactly one paragraph lands in the line as text, as plain text does, keeping its marks
// (Julian 2026-12-23, 'Join one paragraph'): mid-line, a pasted <p> split the line in three
// ("he", "X", "llo"). Copying a whole paragraph from a page or another editor puts one <p> on the
// clipboard. Two or more paragraphs stay blocks.
import { afterEach, expect, test } from "vitest";
import { doc, marker, pid, text, type Doc } from "@zettel/model";
import { mount, project } from "@zettel/test-islands/bound";
import { kit } from "@zettel/kit";
import type { MountHandle } from "./mount.js";

let handle: MountHandle | undefined;
let root: HTMLElement;
afterEach(() => {
  handle?.destroy();
  root.remove();
});

const lineOf = (n: any): string => {
  const own = (n.inline ?? []).map((c: any) => c.text ?? "").join("");
  const kids = (n.children ?? []).map(lineOf);
  return (n.blockType ?? n.kind) + (own ? ` "${own}"` : "") + (kids.length ? ` [${kids.join(", ")}]` : "");
};
const shapeOf = (d: Doc): string => ((project(d) as any).children ?? []).map(lineOf).join(", ");

// Pastes `html` (its plain text `plain`) into "hello" at `at`; the shape, and the bold drawn.
const paste = (html: string, plain: string, at: number): string => {
  root = document.body.appendChild(document.createElement("div"));
  handle = mount(root, doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "hello"), marker(pid("b", 0), "paragraph"), text(pid("b", 1), "next")), { views: kit.views });
  const t = root.querySelector("p")!.firstChild as Text;
  window.getSelection()!.setBaseAndExtent(t, at, t, at);
  const event = new InputEvent("beforeinput", { inputType: "insertFromPaste", cancelable: true, bubbles: true });
  Object.defineProperty(event, "dataTransfer", { value: { getData: (type: string) => type === "text/plain" ? plain : type === "text/html" ? html : "" } });
  root.dispatchEvent(event);
  const bold = [...root.querySelectorAll("strong")].map((el) => el.textContent);
  const out = `${shapeOf(handle.getDoc())}${bold.length ? ` || bold: ${bold.join(", ")}` : ""}`;
  handle.destroy();
  handle = undefined;
  root.remove();
  root = document.body.appendChild(document.createElement("div"));
  return out;
};

test("one pasted paragraph lands in the line as text: at its start, in its middle, at its end", () => {
  expect([0, 2, 5].map((at) => paste("<p>X</p>", "X", at))).toEqual([
    'paragraph "Xhello", paragraph "next"',
    'paragraph "heXllo", paragraph "next"',
    'paragraph "helloX", paragraph "next"',
  ]);
});
test("one pasted paragraph keeps its marks in the line", () => {
  expect(paste("<p>a <strong>X</strong></p>", "a X", 2)).toBe('paragraph "hea Xllo", paragraph "next" || bold: X');
});
test("in one pasted paragraph, the source's newlines and indents are one space each, as HTML draws them", () => {
  expect(paste("<p>\n  one\n  <strong>two\n    three</strong> four\n</p>", "one two three four", 2))
    .toBe('paragraph "heone two three fourllo", paragraph "next" || bold: two three');
});
// A paragraph triple-clicked on a page and copied, measured 2026-12-23 (styles left out): its
// wrapper and the <br> that says the copy ended at the paragraph's end do not make it a block.
// The spaces either side of a mark are non-breaking (U+00A0) in both engines' HTML, and stay so.
test("a paragraph triple-clicked on a page lands in the line as text, as Chromium and WebKit copy it", () => {
  const joined = 'paragraph "heOutside\u00a0bold\u00a0words.llo", paragraph "next" || bold: bold';
  expect(paste(`<div id="outside"><p>Outside<span>\u00a0</span><b>bold</b><span>\u00a0</span>words.</p></div><br class="Apple-interchange-newline">`, "Outside bold words.\n\n", 2)).toBe(joined);
  expect(paste(`<!DOCTYPE html><head><meta charset="UTF-8"></head><div id="outside"><p>Outside<span class="Apple-converted-space">\u00a0</span><b>bold</b><span class="Apple-converted-space">\u00a0</span>words.</p></div><br class="Apple-interchange-newline">`, "Outside bold words.\n", 2)).toBe(joined);
});
// Hand-written in the shape Google Docs puts on the clipboard, not measured.
test("one paragraph in an inline wrapper, in Google Docs' shape, lands in the line as text", () => {
  expect(paste(`<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1"><p dir="ltr"><span>X</span></p></b>`, "X", 2)).toBe('paragraph "heXllo", paragraph "next"');
});
test("one paragraph in a page's <section> or <article> lands in the line as text", () => {
  expect(paste("<section><p>X</p></section>", "X", 2)).toBe('paragraph "heXllo", paragraph "next"');
  expect(paste("<article><p>X</p></article>", "X", 2)).toBe('paragraph "heXllo", paragraph "next"');
});
test("one empty pasted paragraph adds no empty line: it is its plain text", () => {
  expect(paste("<p></p>", "", 2)).toBe('paragraph "hello", paragraph "next"');
  expect(paste("<p> </p>", "\n", 2)).toBe('paragraph "he", paragraph "llo", paragraph "next"');
});
test("one pasted paragraph whose white-space keeps newlines has lines: it stays blocks", () => {
  expect(paste(`<p style="white-space: pre-wrap">a\nb</p>`, "a\nb", 2)).toBe('paragraph "he", paragraph "a", paragraph "b", paragraph "llo", paragraph "next"');
});
test("two pasted paragraphs stay blocks, in a wrapper or not", () => {
  expect(paste("<p>X</p><p>Y</p>", "X\nY", 2)).toBe('paragraph "he", paragraph "X", paragraph "Y", paragraph "llo", paragraph "next"');
  expect(paste(`<div><p>X</p><p>Y</p></div><br class="Apple-interchange-newline">`, "X\nY\n", 2)).toBe('paragraph "he", paragraph "X", paragraph "Y", paragraph "llo", paragraph "next"');
});
test("one pasted heading, or a paragraph holding a line break, stays a block", () => {
  expect(paste("<h2>X</h2>", "X", 2)).toBe('paragraph "he", heading-2 "X", paragraph "llo", paragraph "next"');
  expect(paste("<p>X<br>Y</p>", "X\nY", 2)).toBe('paragraph "he", paragraph "X", paragraph "Y", paragraph "llo", paragraph "next"');
});

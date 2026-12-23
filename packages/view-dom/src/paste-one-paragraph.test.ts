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

test.fails("one pasted paragraph lands in the line as text: at its start, in its middle, at its end", () => {
  expect([0, 2, 5].map((at) => paste("<p>X</p>", "X", at))).toEqual([
    'paragraph "Xhello", paragraph "next"',
    'paragraph "heXllo", paragraph "next"',
    'paragraph "helloX", paragraph "next"',
  ]);
});
test.fails("one pasted paragraph keeps its marks in the line", () => {
  expect(paste("<p>a <strong>X</strong></p>", "a X", 2)).toBe('paragraph "hea Xllo", paragraph "next" || bold: X');
});
test("two pasted paragraphs stay blocks", () => {
  expect(paste("<p>X</p><p>Y</p>", "X\nY", 2)).toBe('paragraph "he", paragraph "X", paragraph "Y", paragraph "llo", paragraph "next"');
});
test("one pasted heading, or a paragraph holding a line break, stays a block", () => {
  expect(paste("<h2>X</h2>", "X", 2)).toBe('paragraph "he", heading-2 "X", paragraph "llo", paragraph "next"');
  expect(paste("<p>X<br>Y</p>", "X\nY", 2)).toBe('paragraph "he", paragraph "X", paragraph "Y", paragraph "llo", paragraph "next"');
});

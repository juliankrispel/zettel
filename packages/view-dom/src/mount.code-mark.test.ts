// @vitest-environment jsdom
// M2.5 Task 8, core half — the `code` mark becomes toggleable through the same
// MountHandle seam bold and italic use. Task 3 added the mark to the render and
// containment vocabulary and deliberately left the toggle alone, naming it this
// task's scope; this is that scope.
//
// Harness note, learned the hard way: selection must walk TEXT NODES (a marked
// range's text lives inside its wrapper element, so `p.firstChild` is the <code>,
// not the text), and pending marks are consumed by the TYPING path — a real
// `insertText` beforeinput — never by the programmatic `insertText()` API, which
// does not consume them for bold either. Both harnesses are copied from
// mount.pending.test.ts rather than reinvented.
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, pid, materialize, attributesAt } from "@zettel/model";
import { marks as defaultMarks } from "@zettel/kit";
import type { MountHandle } from "./mount.js";
import { carriedMarks, mount } from "@zettel/test-islands/bound";
import { toggleMark } from "./commands.js";

const oneBlockDoc = (str: string) => doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), str));

let root: HTMLElement;
let handle: MountHandle | undefined;

beforeEach(() => {
  root = document.createElement("div");
  document.body.appendChild(root);
});

afterEach(() => {
  handle?.destroy();
  handle = undefined;
  root.remove();
});

const domPointAt = (p: Element, charOffset: number): { node: Node; offset: number } => {
  const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
  let remaining = charOffset;
  let node = walker.nextNode();
  let last: Text | null = null;
  while (node) {
    const t = node as unknown as Text;
    if (remaining <= t.data.length) return { node: t, offset: remaining };
    remaining -= t.data.length;
    last = t;
    node = walker.nextNode();
  }
  if (last) return { node: last, offset: last.data.length };
  throw new Error("expected the <p> to have a text child");
};

const selectRange = (from: number, to: number): void => {
  const p = root.querySelector("p");
  if (!p) throw new Error("expected a rendered <p>");
  const start = domPointAt(p, from);
  const end = domPointAt(p, to);
  const range = document.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  const sel = window.getSelection();
  if (!sel) throw new Error("no window Selection available");
  sel.removeAllRanges();
  sel.addRange(range);
};

const type = (data: string): void => {
  root.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data, cancelable: true, bubbles: true }));
};

test("toggleMark('code') over a range marks it, and the DOM gets a <code>", () => {
  handle = mount(root, oneBlockDoc("hello"));
  selectRange(0, 5); // "hello" -> model [1,6)
  handle.run(toggleMark(defaultMarks.code));
  const d = handle.getDoc();
  expect(attributesAt(d, 1)["code"]).toBe(true);
  expect(attributesAt(d, 5)["code"]).toBe(true);
  expect(root.querySelectorAll("code").length).toBe(1);
  expect(root.querySelector("code")!.textContent).toBe("hello");
  expect(materialize(d)).toBe(" hello"); // the text itself is untouched
});

test("toggleMark('code') twice removes it — the same add/remove contract as bold", () => {
  handle = mount(root, oneBlockDoc("hello"));
  selectRange(0, 5);
  handle.run(toggleMark(defaultMarks.code));
  expect(root.querySelectorAll("code").length).toBe(1);
  selectRange(0, 5); // re-select through the <code> wrapper's own text node
  handle.run(toggleMark(defaultMarks.code));
  expect(attributesAt(handle.getDoc(), 1)["code"]).toBeUndefined();
  expect(root.querySelectorAll("code").length).toBe(0);
});

test("code and bold coexist on one range, nested <strong><code>", () => {
  handle = mount(root, oneBlockDoc("hello"));
  selectRange(0, 5);
  handle.run(toggleMark(defaultMarks.bold));
  selectRange(0, 5);
  handle.run(toggleMark(defaultMarks.code));
  const strong = root.querySelector("strong");
  expect(strong).not.toBeNull();
  expect(strong!.querySelector("code")).not.toBeNull();
  expect(strong!.textContent).toBe("hello");
});

test("a COLLAPSED toggleMark('code') arms the pending mark, so the next TYPED character is code", () => {
  // Cmd+E with nothing selected has to behave like Cmd+B with nothing selected:
  // arm the mark, then the characters typed next carry it. Without this the
  // gesture is usable only by selecting first, which is not how a code span gets
  // written in practice — you turn it on, type the identifier, turn it off.
  handle = mount(root, oneBlockDoc("ab"));
  selectRange(2, 2); // collapsed caret after "ab" -> model offset 3
  handle.run(toggleMark(defaultMarks.code));
  expect(materialize(handle.getDoc())).toBe(" ab"); // Doc-purity: pending touches nothing yet
  type("x");
  expect(materialize(handle.getDoc())).toBe(" abx");
  expect(attributesAt(handle.getDoc(), 3)["code"]).toBe(true);
  expect(attributesAt(handle.getDoc(), 1)["code"]).toBeUndefined(); // only the typed run
});

test("markAt reports a pending code toggle, so a toolbar can light up", () => {
  handle = mount(root, oneBlockDoc("hello"));
  selectRange(2, 2);
  handle.run(toggleMark(defaultMarks.code));
  expect(carriedMarks(handle.state()).code).toBe(true);
});

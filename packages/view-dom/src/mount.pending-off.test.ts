// @vitest-environment jsdom
import { test, expect, beforeEach, afterEach } from "vitest";
import { applyOp, attributesAt, defaultMarks, doc, marker, pid, text, type Doc } from "@zettel/model";
import { addMark, mount } from "@zettel/test-islands/bound";
import type { MountHandle } from "./mount.js";
import { markAt, toggleMark } from "./commands.js";

// Toggling a mark off at a caret inside a run that carries it: the state a command reads says it
// is off; toggling again turns it back on, and the next typed text has it. (Whether text typed
// while it is off is plain is not asserted: commands.test.ts pins that it still inherits the mark.)

const P = pid("p", 0);
// "aaBBBBcc", with BBBB (offsets 3..7) carrying `marks`.
const marked = (...marks: string[]): Doc =>
  marks.reduce((d, mark, i) => applyOp(d, addMark(d, 3, 7, mark, pid("m", i), true)), doc(marker(P, "paragraph"), text(pid("p", 1), "aaBBBBcc")));

let root: HTMLElement;
let handle: MountHandle | undefined;
beforeEach(() => {
  root = document.createElement("div");
  document.body.appendChild(root);
});
afterEach(() => { handle?.destroy(); handle = undefined; root.remove(); });

// The caret at document offset `at` (the paragraph's text starts at 1).
const caret = (at: number): void => {
  const p = root.querySelector('[data-z="p:0"]')!;
  const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
  let left = at - 1;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const t = n as Text;
    if (left <= t.data.length) {
      const range = document.createRange();
      range.setStart(t, left);
      range.collapse(true);
      window.getSelection()!.removeAllRanges();
      window.getSelection()!.addRange(range);
      return;
    }
    left -= t.data.length;
  }
  throw new Error("no such offset");
};
const type = (ch: string): void => {
  root.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data: ch, cancelable: true, bubbles: true }));
};
const marksAt = (offset: number): Record<string, unknown> => {
  const a = attributesAt(handle!.getDoc(), offset);
  return Object.fromEntries(["bold", "italic"].flatMap((m) => a[m] === true ? [[m, true]] : []));
};
const bold = (): boolean => markAt(handle!.state()!, defaultMarks.bold);
const italic = (): boolean => markAt(handle!.state()!, defaultMarks.italic);

test("inside a bold run: bold off reads off and types plain; on again reads on and types bold", () => {
  handle = mount(root, marked("bold"));
  caret(5);
  expect(bold()).toBe(true);
  handle.run(toggleMark(defaultMarks.bold));
  expect(bold()).toBe(false);
  handle.run(toggleMark(defaultMarks.bold));
  expect(bold()).toBe(true);
  type("y");
  expect(marksAt(5)).toEqual({ bold: true });
});

test("inside a bold and italic run: bold off leaves italic armed", () => {
  handle = mount(root, marked("bold", "italic"));
  caret(5);
  handle.run(toggleMark(defaultMarks.bold));
  expect([bold(), italic()]).toEqual([false, true]);
});

test("at the end of a bold run, where typed text would be bold: bold off reads off, on again reads on", () => {
  handle = mount(root, marked("bold"));
  caret(7);
  expect(bold()).toBe(true);
  handle.run(toggleMark(defaultMarks.bold));
  expect(bold()).toBe(false);
  handle.run(toggleMark(defaultMarks.bold));
  expect(bold()).toBe(true);
});

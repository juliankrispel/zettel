// @vitest-environment jsdom
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, pid, materialize } from "@zettel/model";
import type { MountHandle } from "./mount.js";
import { mount } from "@zettel/test-islands/bound";

// This file closes a coverage gap flagged by the Task-1 review: every other
// view-dom test exercises intentOf/planEdit directly (input.test.ts) or drives
// mount() without ever dispatching a real DOM beforeinput event
// (mount.projector.test.ts). Nothing in the suite actually fires a browser
// InputEvent at mount's onInput listener -- so the pre-valve collapsed-range
// adaptation mount.ts does to caret,caret before calling intentOf/planEdit was
// completely untested. That adaptation silently broke Backspace/Delete: for
// the delete family, intentOf(inputType, data, caret, caret) produces
// {kind:"delete", lo:caret, hi:caret}, and planEdit's delete case returns null
// whenever hi-lo===0 -- but mount had already called e.preventDefault()
// because `intent` itself was non-null, so the browser's native delete was
// suppressed too. Net effect: pressing Backspace does nothing, silently.
//
// Fixture: a single paragraph block containing "ab".
const oneBlockDoc = () => doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "ab"));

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

// Places a real, collapsed DOM Selection at `charOffset` within the "ab" text
// node rendered inside the mounted <p>, then dispatches a real, cancelable,
// bubbling beforeinput InputEvent at rootEl -- exactly what a browser fires
// before it would otherwise mutate contenteditable content. jsdom's
// InputEvent does not populate getTargetRanges() (returns []), which is fine:
// that's precisely the pre-valve collapsed-range path this test targets
// (Task 2's getTargetRanges valve is a separate, later task).
const fireBeforeInput = (charOffset: number, inputType: string, data: string | null = null): void => {
  const p = root.querySelector("p");
  if (!p) throw new Error("expected a rendered <p>");
  const textNode = p.firstChild;
  if (!textNode) throw new Error("expected the <p> to have a text child");
  const range = document.createRange();
  range.setStart(textNode, charOffset);
  range.collapse(true);
  const sel = window.getSelection();
  if (!sel) throw new Error("no window Selection available");
  sel.removeAllRanges();
  sel.addRange(range);

  const event = new InputEvent("beforeinput", { inputType, data, cancelable: true, bubbles: true });
  root.dispatchEvent(event);
};

test("insertText via a real dispatched beforeinput inserts the typed character", () => {
  handle = mount(root, oneBlockDoc());
  fireBeforeInput(1, "insertText", "X"); // caret between 'a' and 'b'
  expect(materialize(handle.getDoc())).toBe(" aXb");
});

// THE REGRESSION WITNESS. Before the fix: mount adapts the collapsed caret to
// intentOf("deleteContentBackward", null, caret, caret) -- lo===hi -- so
// planEdit's delete case (del === hi-lo === 0) returns null. mount still
// called e.preventDefault() for that event (intent was non-null), so nothing
// happens at all: not the controlled model edit, not the browser's native
// delete either. This assertion fails against the pre-fix mount.ts (doc stays
// " ab", uncounted) -- that's the recorded RED.
test("REGRESSION: Backspace (deleteContentBackward) via a real dispatched beforeinput removes one character", () => {
  handle = mount(root, oneBlockDoc());
  fireBeforeInput(2, "deleteContentBackward"); // caret after "ab"
  expect(materialize(handle.getDoc())).toBe(" a");
});

test("Forward-delete (deleteContentForward) via a real dispatched beforeinput removes one character", () => {
  handle = mount(root, oneBlockDoc());
  fireBeforeInput(0, "deleteContentForward"); // caret before "ab"
  expect(materialize(handle.getDoc())).toBe(" b");
});

test("Forward-delete at the very end of the doc is a genuine no-op, not a lost keystroke", () => {
  handle = mount(root, oneBlockDoc());
  // caret after "ab" (domOffset 2 in the "ab" text node = model offset 3 =
  // positionCount(doc)) -- there is nothing after it to delete. planEdit's
  // hi > count guard returns null; mount must leave the browser's default
  // uncontrolled here rather than preventDefault-and-do-nothing.
  fireBeforeInput(2, "deleteContentForward");
  expect(materialize(handle.getDoc())).toBe(" ab");
});

test("Enter (insertParagraph) via a real dispatched beforeinput splits the block", () => {
  handle = mount(root, oneBlockDoc());
  fireBeforeInput(1, "insertParagraph"); // caret between 'a' and 'b'
  expect(materialize(handle.getDoc())).toBe(" a b"); // two blocks now: "a" then "b"
});

// Task 2: jsdom's InputEvent has no getTargetRanges method at all (not even one
// that returns []), so every event dispatched through fireBeforeInput above hits
// the valve's fallback arm (chooseRange, valve.ts) and is counted by fallbacks().
// This is the expected, correct behavior for jsdom -- the real getTargetRanges
// plumbing is exercised against a real browser in the Task 5 Playwright e2e, not
// here.
test("fallbacks() counts every event routed through the getSelection fallback (jsdom never reports target ranges)", () => {
  handle = mount(root, oneBlockDoc());
  fireBeforeInput(1, "insertText", "X");
  expect(handle.fallbacks()).toBe(1);
  expect(handle.multiRange()).toBe(0);
  fireBeforeInput(2, "deleteContentBackward");
  expect(handle.fallbacks()).toBe(2);
});

// Places a real, NON-collapsed DOM Selection spanning [startOffset, endOffset) in
// the "ab" text node, then dispatches beforeinput -- exercising the valve's
// fallback arm with a genuine selection span (not a synthesized collapsed caret).
const fireBeforeInputWithSelection = (
  startOffset: number,
  endOffset: number,
  inputType: string,
  data: string | null = null,
): void => {
  const p = root.querySelector("p");
  if (!p) throw new Error("expected a rendered <p>");
  const textNode = p.firstChild;
  if (!textNode) throw new Error("expected the <p> to have a text child");
  const range = document.createRange();
  range.setStart(textNode, startOffset);
  range.setEnd(textNode, endOffset);
  const sel = window.getSelection();
  if (!sel) throw new Error("no window Selection available");
  sel.removeAllRanges();
  sel.addRange(range);

  const event = new InputEvent("beforeinput", { inputType, data, cancelable: true, bubbles: true });
  root.dispatchEvent(event);
};

// THE non-collapsed-selection witness (Task 2's headline capability): with a
// real, non-collapsed Selection, getTargetRanges()'s empty-array fallback still
// resolves to the FULL selected span (lo=1, hi=3 -- the whole "ab"), not a
// synthesized 1-char span -- the fallback-arm degradation in mount.ts only
// kicks in when lo === hi (a collapsed selection), so a genuine selection is
// deleted in full via the ordinary delete path.
test("non-collapsed selection: deleteContentBackward removes the entire selected span, not just 1 character", () => {
  handle = mount(root, oneBlockDoc()); // " ab" -- marker + "ab"
  fireBeforeInputWithSelection(0, 2, "deleteContentBackward"); // select "ab" entirely
  expect(materialize(handle.getDoc())).toBe(" "); // just the marker's literal space left
  expect(handle.fallbacks()).toBe(1); // still routed through the fallback arm (jsdom)
});

// Same non-collapsed-selection path, but for plain typing: a selected span gets
// replaced (type-over), not just the caret position getting an insert.
test("non-collapsed selection: insertText types over the entire selected span", () => {
  handle = mount(root, oneBlockDoc()); // " ab"
  fireBeforeInputWithSelection(0, 2, "insertText", "Z"); // select "ab" entirely, type "Z"
  expect(materialize(handle.getDoc())).toBe(" Z");
});

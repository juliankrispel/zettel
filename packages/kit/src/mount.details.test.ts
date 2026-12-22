// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test } from "vitest";
import { doc, marker, pid, text } from "@zettel/model";
import type { MountHandle } from "@zettel/view-dom";
import { mount } from "@zettel/test-islands/bound";
import { wrapInDetails } from "./index.js";

const detailsDoc = () => {
  const details = pid("a", 0);
  return doc(
    marker(details, "details"), text(pid("a", 1), "Why"),
    marker(pid("a", 10), "paragraph", {}, details), text(pid("a", 11), "One"),
    marker(pid("a", 20), "paragraph", {}, details), text(pid("a", 21), "Two"),
    marker(pid("a", 30), "paragraph"), text(pid("a", 31), "After"),
  );
};

let root: HTMLElement;
let handle: MountHandle | undefined;

beforeEach(() => {
  root = document.body.appendChild(document.createElement("div"));
  handle = mount(root, detailsDoc());
  root.querySelector("details")!.open = true;
});

afterEach(() => {
  handle?.destroy();
  document.body.replaceChildren();
  window.getSelection()?.removeAllRanges();
});

const caretIn = (el: Element, offset: number): void => {
  const range = document.createRange();
  range.setStart(el.firstChild!, offset);
  range.collapse(true);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
};

const beforeInput = (inputType: string, data: string | null = null): InputEvent => {
  const event = new InputEvent("beforeinput", { inputType, data, cancelable: true, bubbles: true });
  root.dispatchEvent(event);
  return event;
};

// The summary's first child is the view-owned toggle, so its text is not `firstChild`.
const summaryText = (summary: Element): Text => {
  for (const node of summary.childNodes) if (node.nodeType === Node.TEXT_NODE) return node as Text;
  throw new Error("summary has no text node");
};

const caretInText = (node: Text, offset: number): void => {
  const range = document.createRange();
  range.setStart(node, offset);
  range.collapse(true);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
};

test("typing in the summary reconciles around the toggle: same toggle first, same text node", () => {
  const summary = root.querySelector("summary")!;
  const toggle = summary.querySelector("[data-z-details-toggle]")!;
  const textBefore = summaryText(summary);
  caretInText(textBefore, "Why".length);
  beforeInput("insertText", "x");

  const summaryAfter = root.querySelector("summary")!;
  expect(summaryAfter.textContent).toBe("Whyx");
  expect(summaryAfter.firstElementChild).toBe(toggle);
  expect(summaryText(summaryAfter)).toBe(textBefore);
});

test("beforeinput aimed at the toggle is left to the control", () => {
  const summary = root.querySelector("summary")!;
  caretInText(summaryText(summary), 1);
  const toggle = summary.querySelector("[data-z-details-toggle]")!;
  const before = handle!.getDoc();
  const event = new InputEvent("beforeinput", { inputType: "insertText", data: "x", cancelable: true, bubbles: true });
  toggle.dispatchEvent(event);

  expect(event.defaultPrevented).toBe(false);
  expect(handle!.getDoc()).toBe(before);
});

test("Cmd/Ctrl+B aimed at the toggle is left to the control", () => {
  const summary = root.querySelector("summary")!;
  caretInText(summaryText(summary), 1);
  const toggle = summary.querySelector("[data-z-details-toggle]")!;
  const before = handle!.getDoc();
  const event = new KeyboardEvent("keydown", { key: "b", metaKey: true, ctrlKey: true, cancelable: true, bubbles: true });
  toggle.dispatchEvent(event);

  expect(event.defaultPrevented).toBe(false);
  expect(handle!.getDoc()).toBe(before);
});

test("summary text edits without toggling; its explicit control toggles", () => {
  const details = root.querySelector("details")!;
  const summary = details.querySelector("summary")!;
  const toggle = summary.querySelector<HTMLButtonElement>("[data-z-details-toggle]")!;
  details.open = false;

  summary.click();
  expect(details.open).toBe(false);
  toggle.click();
  expect(details.open).toBe(true);
});

test("Enter in a details body creates a sibling paragraph inside it", () => {
  const second = root.querySelectorAll("details > p")[1]!;
  caretIn(second, second.textContent!.length);
  beforeInput("insertParagraph");
  beforeInput("insertText", "Three");

  expect([...root.querySelectorAll("details > p")].map((p) => p.textContent)).toEqual(["One", "Two", "Three"]);
  expect([...root.querySelectorAll(":scope > p")].map((p) => p.textContent)).toEqual(["After"]);
});

test("Backspace after details removes only the current block boundary", () => {
  const after = root.querySelector(":scope > p")!;
  caretIn(after, 0);
  const event = new KeyboardEvent("keydown", { key: "Backspace", cancelable: true, bubbles: true });
  root.dispatchEvent(event);

  expect(event.defaultPrevented).toBe(true);
  expect(root.querySelectorAll(":scope > p")).toHaveLength(0);
  expect([...root.querySelectorAll("details > p")].map((p) => p.textContent)).toEqual(["One", "TwoAfter"]);
  expect(window.getSelection()!.anchorNode).toBe(root.querySelectorAll("details > p")[1]!.firstChild);
  expect(window.getSelection()!.anchorOffset).toBe("Two".length);
});

test("Collapse selection can nest details inside details", () => {
  const children = root.querySelectorAll("details > p");
  const range = document.createRange();
  range.setStart(children[0]!.firstChild!, 0);
  range.setEnd(children[1]!.firstChild!, children[1]!.textContent!.length);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);

  handle!.run(wrapInDetails);

  const outer = root.querySelector("details")!;
  const inner = outer.querySelector(":scope > details")!;
  expect(inner).not.toBeNull();
  expect([...inner.querySelectorAll(":scope > p")].map((p) => p.textContent)).toEqual(["One", "Two"]);
  expect(root.querySelectorAll(":scope > details")).toHaveLength(1);
});

// A selection that covers a closed details' hidden body opens it, so what a key would delete is in
// view (Julian 2026-12-22, bug D, 'Open it when covered'): Shift+Down from the summary ran over the
// hidden body in every engine, and typing deleted it unseen.
const closedWithRange = (anchor: [Node, number], focus: [Node, number]): HTMLDetailsElement => {
  const details = root.querySelector("details")!;
  details.open = false;
  window.getSelection()!.setBaseAndExtent(...anchor, ...focus);
  document.dispatchEvent(new Event("selectionchange"));
  return details;
};
const textOf = (s: string): Text => {
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let t = walk.nextNode(); t !== null; t = walk.nextNode()) if (t.textContent === s) return t as Text;
  throw new Error(`no text ${s}`);
};
test.fails("a range from a closed details' summary over its body to the line after opens it", () => {
  expect(closedWithRange([textOf("Why"), 3], [textOf("After"), 2]).open).toBe(true);
});
test.fails("a range from the line after back into a closed details' summary opens it", () => {
  expect(closedWithRange([textOf("After"), 0], [textOf("Why"), 1]).open).toBe(true);
});
test("a caret placed in a closed details' body opens it", () => {
  expect(closedWithRange([textOf("One"), 1], [textOf("One"), 1]).open).toBe(true);
});
test("a range inside a closed details' summary, or a caret after it, keeps it closed", () => {
  expect(closedWithRange([textOf("Why"), 0], [textOf("Why"), 3]).open).toBe(false);
  expect(closedWithRange([textOf("After"), 1], [textOf("After"), 1]).open).toBe(false);
});

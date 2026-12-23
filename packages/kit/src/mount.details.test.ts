// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test } from "vitest";
import { applyOp, doc, marker, pid, text } from "@zettel/model";
import type { MountHandle } from "@zettel/view-dom";
import { addMark, mount } from "@zettel/test-islands/bound";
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

// A selection a key runs over a closed details' hidden body opens it, so what a key would delete is
// in view (Julian 2026-12-22, bug D, 'Open it when covered', 'Keyboard ranges only'): Shift+Down
// from the summary ran over the hidden body in every engine, and typing deleted it unseen. A range
// the mouse made opens it anchored in the body, as on main, or once the mouse is released over the
// body and out of the details (Julian 2026-12-22, 'Open when the drag ends'): a drag across it
// deleted the body unseen in every engine. Mount's double-click handling, on the editor's own
// mouseup, runs first. "mouse" presses a key first, so the mouse press is what is undone; it
// records whether the details was open while the mouse was down, then releases it.
let openWhilePressed = false;
const closedWithRange = (by: "key" | "mouse", anchor: [Node, number], focus: [Node, number]): HTMLDetailsElement => {
  const details = root.querySelector("details")!;
  details.open = false;
  root.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", shiftKey: true, bubbles: true }));
  if (by === "mouse") root.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  window.getSelection()!.setBaseAndExtent(...anchor, ...focus);
  document.dispatchEvent(new Event("selectionchange"));
  openWhilePressed = details.open;
  if (by === "mouse") root.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  return details;
};
const textOf = (s: string): Text => {
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let t = walk.nextNode(); t !== null; t = walk.nextNode()) if (t.textContent === s) return t as Text;
  throw new Error(`no text ${s}`);
};
test("a range a key ran from a closed details' summary over its body to the line after opens it", () => {
  expect(closedWithRange("key", [textOf("Why"), 3], [textOf("After"), 2]).open).toBe(true);
});
test("a range a key ran from the line after back into a closed details' summary opens it", () => {
  expect(closedWithRange("key", [textOf("After"), 0], [textOf("Why"), 1]).open).toBe(true);
});
test("a range the mouse made over a closed details' body and out of it opens it once the mouse is released", () => {
  const down = closedWithRange("mouse", [textOf("Why"), 3], [textOf("After"), 2]).open;
  expect([openWhilePressed, down]).toEqual([false, true]);
  const up = closedWithRange("mouse", [textOf("After"), 2], [textOf("Why"), 1]).open;
  expect([openWhilePressed, up]).toEqual([false, true]);
});
test("the toggle closes and opens a details while a range covers it: its own press is not a drag", () => {
  const details = root.querySelector("details")!;
  const toggle = details.querySelector("[data-z-details-toggle]")!;
  window.getSelection()!.setBaseAndExtent(textOf("Why"), 0, textOf("After"), 2);
  const press = (): boolean => {
    for (const type of ["mousedown", "mouseup", "click"]) toggle.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true }));
    return details.open;
  };
  expect([press(), press()]).toEqual([false, true]);
});
test("a press that did not make the range, such as another details' toggle, does not open a details it covers", () => {
  handle?.destroy();
  const d = (p: string, after: string) => [
    marker(pid(p, 0), "details"), text(pid(p, 1), `${p}sum`),
    marker(pid(p, 10), "paragraph", {}, pid(p, 0)), text(pid(p, 11), `${p}body`),
    marker(pid(p, 20), "paragraph"), text(pid(p, 21), after),
  ];
  handle = mount(root, doc(...d("x", "Mid"), ...d("y", "End")));
  const [first, second] = [...root.querySelectorAll("details")];
  window.getSelection()!.setBaseAndExtent(textOf("xsum"), 1, textOf("End"), 1);
  const toggle = second!.querySelector("[data-z-details-toggle]")!;
  for (const type of ["mousedown", "mouseup", "click"]) toggle.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true }));
  expect([first!.open, second!.open]).toEqual([false, true]);
});
test("a range covering a closed details' body that no key or drag made keeps it closed", () => {
  const details = root.querySelector("details")!;
  details.open = false;
  root.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  root.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  window.getSelection()!.setBaseAndExtent(textOf("Why"), 3, textOf("After"), 2);
  document.dispatchEvent(new Event("selectionchange"));
  expect(details.open).toBe(false);
});
test("a range the mouse made from a closed details' summary into its body, not out of it, keeps it closed", () => {
  expect(closedWithRange("mouse", [textOf("Why"), 3], [textOf("One"), 0]).open).toBe(false);
  expect(closedWithRange("mouse", [textOf("Why"), 0], [textOf("Why"), 3]).open).toBe(false);
});
test("a caret placed in a closed details' body opens it, after a key or the mouse", () => {
  expect(closedWithRange("key", [textOf("One"), 1], [textOf("One"), 1]).open).toBe(true);
  expect(closedWithRange("mouse", [textOf("One"), 1], [textOf("One"), 1]).open).toBe(true);
});
test("a range the mouse made anchored in a closed details' body opens it, as on main", () => {
  expect(closedWithRange("mouse", [textOf("One"), 0], [textOf("Two"), 3]).open).toBe(true);
});
test("a range inside a closed details' summary, or a caret after it, keeps it closed", () => {
  expect(closedWithRange("key", [textOf("Why"), 0], [textOf("Why"), 3]).open).toBe(false);
  expect(closedWithRange("key", [textOf("After"), 1], [textOf("After"), 1]).open).toBe(false);
});

// The editor writes an emptied summary's caret just before its line filler, after the toggle
// (hunt 3, item I; Julian 2026-12-23, 'Wrong-block typing first'). Before the toggle, WebKit typed
// the next letter at the end of the block above: it takes no caret before a contenteditable=false.
test("deleting all of a summary's text leaves the caret after its toggle, before its filler", () => {
  const summary = root.querySelector("summary")!;
  const t = summaryText(summary);
  window.getSelection()!.setBaseAndExtent(t, 0, t, t.length);
  beforeInput("deleteContentBackward");
  const s = window.getSelection()!;
  const after = root.querySelector("summary")!;
  const at = after.childNodes[s.anchorOffset];
  expect([after.textContent, s.isCollapsed, s.anchorNode === after, at?.nodeName, at?.previousSibling === after.querySelector("[data-z-details-toggle]")]).toEqual(["", true, true, "BR", true]);
});
// An empty line with nothing drawn before its filler keeps the caret at its start, as before.
test("an emptied paragraph's caret stays at its start, before its filler", () => {
  const p = [...root.querySelectorAll("p")].at(-1)!;
  const t = p.firstChild as Text;
  window.getSelection()!.setBaseAndExtent(t, 0, t, t.length);
  beforeInput("deleteContentBackward");
  const s = window.getSelection()!;
  const after = [...root.querySelectorAll("p")].at(-1)!;
  expect([after.textContent, s.anchorNode === after, s.anchorOffset, after.childNodes[0]?.nodeName]).toEqual(["", true, 0, "BR"]);
});

// A point on the summary itself, by child index, reads as the gap it names: (summary, 1), after the
// toggle and before the text, is the summary's start (hunt 3; Julian 2026-12-23, 'Fix the Chromium
// caret placement next'). Chromium leaves ArrowLeft from the text's start there, and the letter landed
// at the summary's end: the point read as the end of a mark wrapper.
test("a caret on the summary after its toggle types at the summary's start", () => {
  const summary = root.querySelector("summary")!;
  window.getSelection()!.setBaseAndExtent(summary, 1, summary, 1);
  beforeInput("insertText", "x");
  expect(root.querySelector("summary")!.textContent).toBe("xWhy");
});
// Before the toggle and after the text, the same point reads as before: the start and the end.
test("a caret on the summary before its toggle, or after its text, types at its start or its end", () => {
  const out: string[] = [];
  for (const at of ["start", "end"] as const) {
    handle?.destroy();
    root.replaceChildren();
    handle = mount(root, detailsDoc());
    const summary = root.querySelector("summary")!;
    const offset = at === "start" ? 0 : summary.childNodes.length;
    window.getSelection()!.setBaseAndExtent(summary, offset, summary, offset);
    beforeInput("insertText", "x");
    out.push(root.querySelector("summary")!.textContent!);
  }
  expect(out).toEqual(["xWhy", "Whyx"]);
});
// With "hy" bold, the summary holds the toggle, "W" and a <strong>: (summary, 2) is between "W" and
// the bold run, (summary, 3) after it.
test("a caret on a summary with a bold run, by child index, types in the gap that index names", () => {
  const out: string[] = [];
  for (const offset of [2, 3]) {
    handle?.destroy();
    root.replaceChildren();
    const d = detailsDoc();
    handle = mount(root, applyOp(d, addMark(d, 2, 4, "bold", pid("m", 1), true)));
    const summary = root.querySelector("summary")!;
    window.getSelection()!.setBaseAndExtent(summary, offset, summary, offset);
    beforeInput("insertText", "x");
    out.push(`${[...summary.childNodes].map((n) => n.nodeName).join(",")} -> ${root.querySelector("summary")!.textContent}`);
  }
  expect(out).toEqual(["BUTTON,#text,STRONG -> Wxhy", "BUTTON,#text,STRONG -> Whyx"]);
});

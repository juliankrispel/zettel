// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test } from "vitest";
import { applyOp, doc, marker, pid, text } from "@zettel/model";
import type { MountHandle } from "@zettel/view-dom";
import { addMark, mount } from "@zettel/test-islands/bound";
import { figure, figureIsland, testSchema } from "@zettel/test-islands";
import { kit, wrapInDetails } from "./index.js";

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

// The editor writes an emptied summary's caret just before its line filler (hunt 3, item I; Julian
// 2026-12-23, 'Wrong-block typing first'). The toggle follows the filler (Julian 2026-12-25, 'Toggle
// after the text'): drawn first, WebKit typed before it into the block above, and Firefox's arrows
// passed over the summary's line.
test("deleting all of a summary's text leaves the caret before its filler, the toggle after it", () => {
  const summary = root.querySelector("summary")!;
  const t = summaryText(summary);
  window.getSelection()!.setBaseAndExtent(t, 0, t, t.length);
  beforeInput("deleteContentBackward");
  const s = window.getSelection()!;
  const after = root.querySelector("summary")!;
  const at = after.childNodes[s.anchorOffset];
  expect([after.textContent, s.isCollapsed, s.anchorNode === after, s.anchorOffset, at?.nodeName, at?.nextSibling === after.querySelector("[data-z-details-toggle]")]).toEqual(["", true, true, 0, "BR", true]);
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

// A point on the summary itself, by child index, reads as the gap it names (hunt 3; Julian
// 2026-12-23, 'Fix the Chromium caret placement next'): with the toggle after the text, (summary, 1)
// is after the text and before the toggle, the summary's end.
test("a caret on the summary after its text, before its toggle, types at the summary's end", () => {
  const summary = root.querySelector("summary")!;
  window.getSelection()!.setBaseAndExtent(summary, 1, summary, 1);
  beforeInput("insertText", "x");
  expect(root.querySelector("summary")!.textContent).toBe("Whyx");
});
// Before the text and after the toggle, the same point reads as the start and the end.
test("a caret on the summary before its text, or after its toggle, types at its start or its end", () => {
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
// With "hy" bold, the summary holds "W", a <strong> and the toggle: (summary, 1) is between "W" and
// the bold run, (summary, 2) after it.
test("a caret on a summary with a bold run, by child index, types in the gap that index names", () => {
  const out: string[] = [];
  for (const offset of [1, 2]) {
    handle?.destroy();
    root.replaceChildren();
    const d = detailsDoc();
    handle = mount(root, applyOp(d, addMark(d, 2, 4, "bold", pid("m", 1), true)));
    const summary = root.querySelector("summary")!;
    window.getSelection()!.setBaseAndExtent(summary, offset, summary, offset);
    beforeInput("insertText", "x");
    out.push(`${[...summary.childNodes].map((n) => n.nodeName).join(",")} -> ${root.querySelector("summary")!.textContent}`);
  }
  expect(out).toEqual(["#text,STRONG,BUTTON -> Wxhy", "#text,STRONG,BUTTON -> Whyx"]);
});

// Delete at a summary's end joins the body's first line onto it. With the toggle after the text,
// Chromium's target range runs from the text's end to just before the toggle: nothing the model
// holds. That delete did nothing; it deletes as if the browser had given no range (Julian
// 2026-12-25, 'Toggle after the text').
test("Delete at a summary's end with Chromium's range up to the toggle joins the body's first line, as with no range", () => {
  const out: string[] = [];
  for (const aimed of [false, true]) {
    handle?.destroy();
    root.replaceChildren();
    handle = mount(root, detailsDoc());
    const summary = root.querySelector("summary")!;
    const t = summary.firstChild as Text;
    window.getSelection()!.collapse(t, t.length);
    const e = new InputEvent("beforeinput", { inputType: "deleteContentForward", cancelable: true, bubbles: true });
    if (aimed) Object.defineProperty(e, "getTargetRanges", { value: () => [{ startContainer: t, startOffset: t.length, endContainer: summary, endOffset: 1, collapsed: false }] });
    root.dispatchEvent(e);
    out.push(`${root.querySelector("summary")!.textContent} | ${[...root.querySelectorAll("details > p")].map((p) => p.textContent).join(",")}`);
  }
  expect(out).toEqual(["WhyOne | Two", "WhyOne | Two"]);
});
// Only a range that spans something in the DOM deletes as with no range: a collapsed one, as
// Chromium gives Meta+Backspace at a line's start, still deletes nothing, as before.
test("a collapsed target range for a line delete at the body's first line start deletes nothing", () => {
  const p = root.querySelector("details > p")!;
  const t = p.firstChild as Text;
  window.getSelection()!.collapse(t, 0);
  const e = new InputEvent("beforeinput", { inputType: "deleteSoftLineBackward", cancelable: true, bubbles: true });
  Object.defineProperty(e, "getTargetRanges", { value: () => [{ startContainer: t, startOffset: 0, endContainer: t, endOffset: 0, collapsed: true }] });
  root.dispatchEvent(e);
  expect(`${root.querySelector("summary")!.textContent} | ${[...root.querySelectorAll("details > p")].map((q) => q.textContent).join(",")}`).toBe("Why | One,Two");
});

// ArrowRight at the summary's end and ArrowLeft at the body's start cross between them in one press.
// Chromium stopped before and after the toggle drawn after the summary's text, two presses that
// moved nothing (Julian 2026-12-25, 'Kit binds the two arrows', 'Bind it, open or closed').
const key = (k: string, shift = false, alt = false): KeyboardEvent => {
  const e = new KeyboardEvent("keydown", { key: k, shiftKey: shift, altKey: alt, cancelable: true, bubbles: true });
  root.dispatchEvent(e);
  return e;
};
const caretAt = (): string => {
  const s = window.getSelection()!;
  const block = (s.anchorNode instanceof Element ? s.anchorNode : s.anchorNode!.parentElement)!.closest("summary, p")!;
  return `${block.tagName}:${block.textContent}@${handle!.selectionOffsets()!.from}`;
};
test("ArrowRight at the summary's end goes to the body's first line start, and ArrowLeft there comes back", () => {
  const summary = root.querySelector("summary")!;
  const t = summary.firstChild as Text;
  window.getSelection()!.collapse(t, t.length);
  const out = [`${key("ArrowRight").defaultPrevented}`, caretAt()];
  out.push(`${key("ArrowLeft").defaultPrevented}`, caretAt());
  expect(out).toEqual(["true", "P:One@5", "true", "SUMMARY:Why@4"]);
});
test("the arrows are left to the browser mid-summary, mid-line and at the second body line, with Alt, and from a details with no body", () => {
  const out: boolean[] = [];
  const summary = root.querySelector("summary")!;
  window.getSelection()!.collapse(summary.firstChild!, 1);
  out.push(key("ArrowRight").defaultPrevented);
  window.getSelection()!.collapse(summary.firstChild!, 3);
  out.push(!root.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", altKey: true, cancelable: true, bubbles: true })));
  window.getSelection()!.collapse(root.querySelectorAll("details > p")[0]!.firstChild!, 1);
  out.push(key("ArrowLeft").defaultPrevented);
  window.getSelection()!.collapse(root.querySelectorAll("details > p")[1]!.firstChild!, 0);
  out.push(key("ArrowLeft").defaultPrevented);
  handle?.destroy();
  root.replaceChildren();
  handle = mount(root, doc(marker(pid("a", 0), "details"), text(pid("a", 1), "Why"), marker(pid("a", 30), "paragraph"), text(pid("a", 31), "After")));
  const t = root.querySelector("summary")!.firstChild as Text;
  window.getSelection()!.collapse(t, t.length);
  out.push(key("ArrowRight").defaultPrevented, root.querySelector("details")!.open);
  expect(out).toEqual([false, false, false, false, false, false]);
});
// Chromium puts no caret in a closed body, so the details opens on the key, before the caret moves.
test("ArrowRight or Shift+ArrowRight at a closed summary's end opens the details; mid-summary or with Alt it stays closed", () => {
  const details = root.querySelector("details")!;
  const t = root.querySelector("summary")!.firstChild as Text;
  const out: boolean[] = [];
  for (const [at, mods] of [[1, {}], [t.length, { altKey: true }], [t.length, { shiftKey: true }], [t.length, {}]] as const) {
    details.open = false;
    window.getSelection()!.collapse(root.querySelector("summary")!.firstChild!, at);
    root.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", ...mods, cancelable: true, bubbles: true }));
    out.push(details.open);
  }
  expect(out).toEqual([false, false, true, true]);
});

// A body that starts with a block with no line of its own, a list or a quote around blocks: the
// arrows cross to and from the first line inside it, and a closed details opens on the way in.
test("over a list or a quote, ArrowRight at a closed summary's end opens it and goes to the first line inside, and ArrowLeft there comes back", () => {
  const D = pid("a", 0), Q = pid("q", 0);
  const bodies = {
    list: [marker(Q, "list", {}, D), marker(pid("q", 10), "list-item", {}, Q), text(pid("q", 11), "Item")],
    quote: [marker(Q, "blockquote", {}, D), marker(pid("q", 10), "paragraph", {}, Q), text(pid("q", 11), "Item")],
  };
  const out: string[] = [];
  for (const body of Object.values(bodies)) {
    handle?.destroy();
    root.replaceChildren();
    handle = mount(root, doc(marker(D, "details"), text(pid("a", 1), "Why"), ...body, marker(pid("b", 0), "paragraph"), text(pid("b", 1), "After")));
    const w = root.querySelector("summary")!.firstChild as Text;
    window.getSelection()!.collapse(w, w.length);
    const prevented = key("ArrowRight").defaultPrevented;
    out.push(`${prevented} ${root.querySelector("details")!.open} @${handle.selectionOffsets()!.from}`);
    out.push(`${key("ArrowLeft").defaultPrevented} @${handle.selectionOffsets()!.from}`);
  }
  // summary marker 0, "Why" 1-3, end 4; the outer marker 4, the inner 5, "Item" from 6.
  expect(out).toEqual(["true true @6", "true @4", "true true @6", "true @4"]);
});

// The first line inside a list is its first item's, even when that item holds a sub-list.
test("over a list whose first item holds a sub-list, ArrowRight goes to that item's start, not the sub-list's", () => {
  const D = pid("a", 0), L = pid("l", 0), I = pid("i", 0), M = pid("m", 0);
  handle?.destroy();
  root.replaceChildren();
  handle = mount(root, doc(marker(D, "details"), text(pid("a", 1), "Why"), marker(L, "list", {}, D), marker(I, "list-item", {}, L), text(pid("i", 1), "Item"), marker(M, "list", {}, I), marker(pid("j", 0), "list-item", {}, M), text(pid("j", 1), "Sub")));
  const w = root.querySelector("summary")!.firstChild as Text;
  window.getSelection()!.collapse(w, w.length);
  key("ArrowRight");
  // summary 0, "Why" 1-3, end 4; list 4, item 5, "Item" from 6.
  expect(handle.selectionOffsets()).toEqual({ from: 6, to: 6 });
});
// The view opens only for a plain ArrowRight at a collapsed caret, not while composing, and the
// toggle's labels follow the details' own toggle event.
test("a range to the closed summary's end, or a composing ArrowRight, leaves it closed; a toggle event updates the labels", () => {
  const details = root.querySelector("details")!;
  const t = root.querySelector("summary")!.firstChild as Text;
  details.open = false;
  // Anchored at the summary's end, focus at its start: a collapsed caret there would open it.
  window.getSelection()!.setBaseAndExtent(t, t.length, t, 0);
  key("ArrowRight");
  const ranged = details.open;
  window.getSelection()!.collapse(t, t.length);
  root.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", isComposing: true, cancelable: true, bubbles: true }));
  const composing = details.open;
  details.open = true;
  details.dispatchEvent(new Event("toggle"));
  expect([ranged, composing, details.querySelector("[data-z-details-toggle]")!.getAttribute("aria-expanded")]).toEqual([false, false, "true"]);
});
// A list item or a summary draws a line of its own even when emptied, as its view names its text's
// host: the arrows stop on it, where a list or a quote around blocks passes to its first child.
test("ArrowRight stops on an emptied first item or nested summary, a quote's own text, and before a figure; ArrowLeft there comes back", () => {
  const D = pid("a", 0);
  const bodies = {
    item: [marker(pid("l", 0), "list", {}, D), marker(pid("i", 0), "list-item", {}, pid("l", 0)), marker(pid("m", 0), "list", {}, pid("i", 0)), marker(pid("j", 0), "list-item", {}, pid("m", 0)), text(pid("j", 1), "Sub")],
    summary: [marker(pid("n", 0), "details", {}, D), marker(pid("n", 10), "paragraph", {}, pid("n", 0)), text(pid("n", 11), "Inner")],
    quote: [marker(pid("q", 0), "blockquote", {}, D), text(pid("q", 1), "Q"), marker(pid("q", 10), "paragraph", {}, pid("q", 0)), text(pid("q", 11), "Quoted")],
    figure: [marker(pid("g", 0), "paragraph", {}, D), figureIsland(pid("f", 0), doc(marker(pid("fm", 0), "paragraph"), text(pid("fm", 1), "image")), doc(marker(pid("fc", 0), "paragraph")))],
  };
  const out: string[] = [];
  for (const body of Object.values(bodies)) {
    handle?.destroy();
    root.replaceChildren();
    handle = mount(root, doc(marker(D, "details"), text(pid("a", 1), "Why"), ...body, marker(pid("z", 0), "paragraph"), text(pid("z", 1), "After")));
    const w = root.querySelector("summary")!.firstChild as Text;
    window.getSelection()!.collapse(w, w.length);
    key("ArrowRight");
    out.push(`@${handle.selectionOffsets()!.from}`);
    key("ArrowLeft");
    out.push(`@${handle.selectionOffsets()!.from}`);
  }
  // "Why" ends at 4. The item: list 4, item 5, its empty line 6. The summary: details 4, its empty
  // line 5. The quote: quote 4, its own text from 5. The figure: paragraph 4, its start 5.
  expect(out).toEqual(["@6", "@4", "@5", "@4", "@5", "@4", "@5", "@4"]);
});

// WebKit's target range from a closed summary's end runs past the hidden body to the next block:
// it deleted the body's first line and pulled the next block's text into the summary. Delete there
// joins the body's first line onto the summary, as when open, whatever the browser aims at (Julian
// 2026-12-25, 'Join, as when open').
test("Delete at a closed summary's end with WebKit's range past the body joins the body's first line, as when open", () => {
  const details = root.querySelector("details")!;
  details.open = false;
  const t = root.querySelector("summary")!.firstChild as Text;
  window.getSelection()!.collapse(t, t.length);
  const after = [...root.querySelectorAll("p")].at(-1)!;
  const e = new InputEvent("beforeinput", { inputType: "deleteContentForward", cancelable: true, bubbles: true });
  Object.defineProperty(e, "getTargetRanges", { value: () => [{ startContainer: t, startOffset: t.length, endContainer: after, endOffset: 0, collapsed: false }] });
  root.dispatchEvent(e);
  expect(`${root.querySelector("summary")!.textContent} | ${[...root.querySelectorAll("details > p")].map((p) => p.textContent).join(",")} | ${after.textContent}`).toBe("WhyOne | Two | After");
});
// Before a body that starts with an empty quote around blocks, Delete at the summary's end pulls the
// quote's first line up into it, as before; and Delete at the end of any other line still deletes
// what the browser aims at.
test("Delete at a summary's end before an empty quote pulls its first line up; at a paragraph's end the browser's range decides", () => {
  const D = pid("a", 0), Q = pid("q", 0);
  handle?.destroy();
  root.replaceChildren();
  handle = mount(root, doc(marker(D, "details"), text(pid("a", 1), "Why"), marker(Q, "blockquote", {}, D), marker(pid("q", 10), "paragraph", {}, Q), text(pid("q", 11), "Quoted"), marker(pid("q", 20), "paragraph", {}, Q), text(pid("q", 21), "More")));
  const w = root.querySelector("summary")!.firstChild as Text;
  window.getSelection()!.collapse(w, w.length);
  root.dispatchEvent(new InputEvent("beforeinput", { inputType: "deleteContentForward", cancelable: true, bubbles: true }));
  const quote = root.querySelector("blockquote")!;
  const pulled = `${root.querySelector("summary")!.textContent} | ${quote.firstChild!.textContent} | ${quote.querySelectorAll("p").length}`;
  handle.destroy();
  root.replaceChildren();
  handle = mount(root, detailsDoc());
  const [one, , after] = [...root.querySelectorAll("p")];
  const t = one!.firstChild as Text;
  window.getSelection()!.collapse(t, t.length);
  const e = new InputEvent("beforeinput", { inputType: "deleteContentForward", cancelable: true, bubbles: true });
  Object.defineProperty(e, "getTargetRanges", { value: () => [{ startContainer: t, startOffset: t.length, endContainer: after!.firstChild!, endOffset: 0, collapsed: false }] });
  root.dispatchEvent(e);
  expect([pulled, [...root.querySelectorAll("p")].map((p) => p.textContent).join(",")]).toEqual(["Why | Quoted | 1", "OneAfter"]);
});

// A word or line delete no key claimed, as Ctrl+K on a Mac, with WebKit's range from a closed
// summary's end deleted the hidden body and the block after it. At the summary's end it joins as
// Delete does (Julian 2026-12-25, 'Fix it on jsdom evidence').
test("a forward word or line delete at a closed summary's end with WebKit's range joins the body's first line", () => {
  const out: string[] = [];
  for (const inputType of ["deleteWordForward", "deleteSoftLineForward", "deleteHardLineForward"]) {
    handle?.destroy();
    root.replaceChildren();
    handle = mount(root, detailsDoc());
    const t = root.querySelector("summary")!.firstChild as Text;
    window.getSelection()!.collapse(t, t.length);
    const after = [...root.querySelectorAll("p")].at(-1)!;
    const e = new InputEvent("beforeinput", { inputType, cancelable: true, bubbles: true });
    Object.defineProperty(e, "getTargetRanges", { value: () => [{ startContainer: t, startOffset: t.length, endContainer: after, endOffset: 0, collapsed: false }] });
    root.dispatchEvent(e);
    out.push(`${root.querySelector("summary")!.textContent} | ${[...root.querySelectorAll("p")].map((p) => p.textContent).join(",")}`);
  }
  expect(out).toEqual(Array(3).fill("WhyOne | Two,After"));
});
// A backward word or line delete no key claimed (iOS's held delete, say) at the start of the block
// after a closed details, with the range from the summary's end, deleted the hidden body. It joins
// as Backspace does there (Julian 2026-12-25, 'Bind them to the join').
test("a backward word or line delete just after a closed details with the range from its summary joins the line onto the body's last", () => {
  const out: string[] = [];
  for (const inputType of ["deleteWordBackward", "deleteSoftLineBackward", "deleteHardLineBackward"]) {
    handle?.destroy();
    root.replaceChildren();
    handle = mount(root, detailsDoc());
    root.querySelector("details")!.open = false;
    const s = root.querySelector("summary")!.firstChild as Text;
    const a = [...root.querySelectorAll("p")].at(-1)!.firstChild as Text;
    window.getSelection()!.collapse(a, 0);
    const e = new InputEvent("beforeinput", { inputType, cancelable: true, bubbles: true });
    Object.defineProperty(e, "getTargetRanges", { value: () => [{ startContainer: s, startOffset: s.length, endContainer: a, endOffset: 0, collapsed: false }] });
    root.dispatchEvent(e);
    out.push(`${root.querySelector("summary")!.textContent} | ${[...root.querySelectorAll("p")].map((p) => p.textContent).join(",")}`);
  }
  expect(out).toEqual(Array(3).fill("Why | One,TwoAfter"));
});

// A delete no key claimed (Control+D, say) at the end of the line just before a closed details, or
// at its summary's start, with the browser's range across the seam, joined the summary's text onto
// that line and left the details' summary empty (measured: Control+D in Chromium and WebKit). It
// changes nothing, as the keys do there (Julian 2026-12-25, 'Refuse it as the key does').
test("a keyless delete across a closed details' edge changes nothing, as the keys do", () => {
  const d = () => doc(marker(pid("p", 0), "paragraph"), text(pid("p", 1), "Before"), marker(pid("a", 0), "details"), text(pid("a", 1), "Why"), marker(pid("b", 0), "paragraph", {}, pid("a", 0)), text(pid("b", 1), "One"));
  const out: string[] = [];
  for (const inputType of ["deleteContentForward", "deleteWordForward", "deleteSoftLineForward", "deleteHardLineForward", "deleteContentBackward", "deleteWordBackward", "deleteSoftLineBackward", "deleteHardLineBackward"]) {
    handle?.destroy();
    root.replaceChildren();
    handle = mount(root, d());
    root.querySelector("details")!.open = false;
    const before = root.querySelector("p")!.firstChild as Text;
    const why = root.querySelector("summary")!.firstChild as Text;
    if (inputType.endsWith("Forward")) window.getSelection()!.collapse(before, before.length);
    else window.getSelection()!.collapse(why, 0);
    const e = new InputEvent("beforeinput", { inputType, cancelable: true, bubbles: true });
    Object.defineProperty(e, "getTargetRanges", { value: () => [{ startContainer: before, startOffset: before.length, endContainer: why, endOffset: 0, collapsed: false }] });
    root.dispatchEvent(e);
    out.push(`${root.querySelector("p")!.textContent} | ${root.querySelector("summary")!.textContent}`);
  }
  expect(out).toEqual(Array(8).fill("Before | Why"));
});
// Before a details whose summary is empty, the refusal is asked first, as the key's is: the pull-up
// would join the body's first line into the summary.
test("a keyless Delete at the end of a line before a details with an empty summary changes nothing, as the key does", () => {
  handle?.destroy();
  root.replaceChildren();
  handle = mount(root, doc(marker(pid("p", 0), "paragraph"), text(pid("p", 1), "Before"), marker(pid("a", 0), "details"), marker(pid("b", 0), "paragraph", {}, pid("a", 0)), text(pid("b", 1), "One")));
  const before = root.querySelector("p")!.firstChild as Text;
  window.getSelection()!.collapse(before, before.length);
  root.dispatchEvent(new InputEvent("beforeinput", { inputType: "deleteContentForward", cancelable: true, bubbles: true }));
  expect([...root.querySelectorAll("p, summary")].map((n) => `${n.tagName}:${n.textContent}`)).toEqual(["P:Before", "SUMMARY:", "P:One"]);
});

// Firefox's ArrowDown from an open summary left the details for the block after it; the caret goes
// to the body's first line at the x it had (Julian 2026-12-25, 'Correct it when it skips'). jsdom
// has no layout: the browser's move is set by hand, and the point lookup is stubbed.
test("ArrowDown from an open summary: a caret that left the details goes to the body; one still inside, a closed details or Shift is left alone", async () => {
  const details = root.querySelector("details")!;
  const why = root.querySelector("summary")!.firstChild as Text;
  const one = root.querySelector("details > p")!.firstChild as Text;
  const after = [...root.querySelectorAll("p")].at(-1)!.firstChild as Text;
  Object.defineProperty(document, "caretPositionFromPoint", { configurable: true, value: () => ({ offsetNode: one, offset: 2 }) });
  const press = async (moveTo: [Text, number], shift = false): Promise<string> => {
    window.getSelection()!.collapse(why, 1);
    root.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", shiftKey: shift, cancelable: true, bubbles: true }));
    window.getSelection()!.collapse(...moveTo);
    await new Promise((r) => setTimeout(r));
    const s = window.getSelection()!;
    return `${s.anchorNode!.textContent}@${s.anchorOffset}`;
  };
  try {
    const out = [await press([after, 0]), await press([why, 3]), await press([after, 0], true)];
    details.open = false;
    out.push(await press([after, 0]));
    expect(out).toEqual(["One@2", "Why@3", "After@0", "After@0"]);
  } finally {
    delete (document as { caretPositionFromPoint?: unknown }).caretPositionFromPoint;
  }
});
// A point lookup that lands outside the body, a layout the line's x misses, leaves the caret where
// the browser put it.
test("ArrowDown from an open summary: a point outside the body leaves the caret where the browser put it", async () => {
  const why = root.querySelector("summary")!.firstChild as Text;
  const after = [...root.querySelectorAll("p")].at(-1)!.firstChild as Text;
  Object.defineProperty(document, "caretPositionFromPoint", { configurable: true, value: () => ({ offsetNode: why, offset: 0 }) });
  try {
    window.getSelection()!.collapse(why, 1);
    root.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", cancelable: true, bubbles: true }));
    window.getSelection()!.collapse(after, 2);
    await new Promise((r) => setTimeout(r));
    const s = window.getSelection()!;
    expect(`${s.anchorNode!.textContent}@${s.anchorOffset}`).toBe("After@2");
  } finally {
    delete (document as { caretPositionFromPoint?: unknown }).caretPositionFromPoint;
  }
});
// With nothing after the details, Firefox's ArrowDown from the summary's last line leaves the caret
// at the summary's end; it goes to the body (Julian 2026-12-25, 'Last line, not in body'). From a
// wrapped summary's first line, a caret the browser kept in the summary is left alone. The lines
// are stubbed: the summary's at tops 0 and 20, the caret's at the top given, at x 10, the only x the point lookup answers One@2 for.
test("ArrowDown from an open summary's last line: a caret kept out of the body goes to it; from an earlier line it is left alone", async () => {
  const why = root.querySelector("summary")!.firstChild as Text;
  const one = root.querySelector("details > p")!.firstChild as Text;
  let top = 0;
  const line = (t: number) => ({ top: t, bottom: t + 16, left: 10, height: 16 });
  Object.defineProperty(document, "caretPositionFromPoint", { configurable: true, value: (x: number) => ({ offsetNode: one, offset: x === 10 ? 2 : 0 }) });
  Object.defineProperty(Range.prototype, "getClientRects", { configurable: true, value(this: Range) { return this.collapsed ? [line(top)] : [line(0), line(20)]; } });
  const press = async (from: number, moveTo: [Text, number] = [why, 3]): Promise<string> => {
    top = from;
    window.getSelection()!.collapse(why, 1);
    root.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", cancelable: true, bubbles: true }));
    window.getSelection()!.collapse(...moveTo);
    await new Promise((r) => setTimeout(r));
    const s = window.getSelection()!;
    return `${s.anchorNode!.textContent}@${s.anchorOffset}`;
  };
  try {
    // The last: a caret the browser put in the body stays where it put it.
    expect([await press(20), await press(0), await press(20, [one, 1])]).toEqual(["One@2", "Why@3", "One@1"]);
  } finally {
    delete (document as { caretPositionFromPoint?: unknown }).caretPositionFromPoint;
    delete (Range.prototype as { getClientRects?: unknown }).getClientRects;
  }
});
// Firefox's ArrowUp from the line after a details passed over all of it, open or closed; the caret
// goes to the body's last line, or the summary when closed (Julian 2026-12-25, 'Fix it here too').
// The browser's move is set by hand: to a line above the editor, or within the line after.
test("ArrowUp from the line after a details: a caret that passed over it goes to the body's last line, or the closed summary; one that stayed below, or Shift, is left alone", async () => {
  const details = root.querySelector("details")!;
  const why = root.querySelector("summary")!.firstChild as Text;
  const two = [...root.querySelectorAll("details > p")].at(-1)!.firstChild as Text;
  const after = [...root.querySelectorAll("p")].at(-1)!.firstChild as Text;
  const above = document.body.insertBefore(document.createElement("p"), root).appendChild(document.createTextNode("Above"));
  Object.defineProperty(document, "caretPositionFromPoint", { configurable: true, value: () => (details.open ? { offsetNode: two, offset: 2 } : { offsetNode: why, offset: 1 }) });
  const press = async (moveTo: [Text, number], shift = false): Promise<string> => {
    window.getSelection()!.collapse(after, 1);
    root.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", shiftKey: shift, cancelable: true, bubbles: true }));
    window.getSelection()!.collapse(...moveTo);
    await new Promise((r) => setTimeout(r));
    const s = window.getSelection()!;
    return `${s.anchorNode!.textContent}@${s.anchorOffset}`;
  };
  try {
    const out = [await press([above, 1]), await press([after, 0]), await press([above, 1], true)];
    details.open = false;
    out.push(await press([above, 1]));
    expect(out).toEqual(["Two@2", "After@0", "Above@1", "Why@1"]);
  } finally {
    delete (document as { caretPositionFromPoint?: unknown }).caretPositionFromPoint;
  }
});
// From the first line after the details, a caret the browser kept there goes up too, to the body's
// last line. The lines are stubbed: "Two" wraps at tops 40 and 60, "After" is at 80 with the
// caret; the point lookup answers Two@2 only on the line at 60.
test("ArrowUp from the first line after a details: a caret the browser kept there goes to the body's last line", async () => {
  const two = [...root.querySelectorAll("details > p")].at(-1)!.firstChild as Text;
  const after = [...root.querySelectorAll("p")].at(-1)!.firstChild as Text;
  const line = (t: number) => ({ top: t, bottom: t + 16, left: 10, height: 16 });
  Object.defineProperty(document, "caretPositionFromPoint", { configurable: true, value: (_x: number, y: number) => ({ offsetNode: two, offset: y === 68 ? 2 : 0 }) });
  Object.defineProperty(Range.prototype, "getClientRects", { configurable: true, value(this: Range) { return this.collapsed || this.startContainer.textContent === "After" ? [line(80)] : this.startContainer.textContent === "Two" ? [line(40), line(60)] : [line(0)]; } });
  try {
    window.getSelection()!.collapse(after, 1);
    root.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", cancelable: true, bubbles: true }));
    window.getSelection()!.collapse(after, 0);
    await new Promise((r) => setTimeout(r));
    const s = window.getSelection()!;
    expect(`${s.anchorNode!.textContent}@${s.anchorOffset}`).toBe("Two@2");
  } finally {
    delete (document as { caretPositionFromPoint?: unknown }).caretPositionFromPoint;
    delete (Range.prototype as { getClientRects?: unknown }).getClientRects;
  }
});
// A body ending in a closed details: its hidden body has no line, though Chromium and Firefox
// measure one below its summary; going up, the caret goes to the inner summary. Stubbed: "Inner"
// at 40, its hidden "Body" at 60, "After" at 80 with the caret; the point lookup answers Inner@1
// on the line at 40.
test("ArrowUp past a body ending in a closed details goes to that details' summary, not its hidden body", async () => {
  handle?.destroy();
  root.replaceChildren();
  const outer = pid("a", 0), inner = pid("a", 10);
  handle = mount(root, doc(
    marker(outer, "details"), text(pid("a", 1), "Why"),
    marker(inner, "details", {}, outer), text(pid("a", 11), "Inner"),
    marker(pid("a", 20), "paragraph", {}, inner), text(pid("a", 21), "Body"),
    marker(pid("a", 30), "paragraph"), text(pid("a", 31), "After"),
  ));
  root.querySelector("details")!.open = true;
  const innerText = root.querySelector("details details summary")!.firstChild as Text;
  const body = root.querySelector("details details p")!.firstChild as Text;
  const after = root.querySelector(":scope > p")!.firstChild as Text;
  const above = document.body.insertBefore(document.createElement("p"), root).appendChild(document.createTextNode("Above"));
  const line = (t: number) => ({ top: t, bottom: t + 16, left: 10, height: 16 });
  const tops: Record<string, number> = { Why: 0, Inner: 40, Body: 60, After: 80 };
  Object.defineProperty(document, "caretPositionFromPoint", { configurable: true, value: (_x: number, y: number) => (y === 48 ? { offsetNode: innerText, offset: 1 } : { offsetNode: body, offset: 0 }) });
  Object.defineProperty(Range.prototype, "getClientRects", { configurable: true, value(this: Range) { return [line(this.collapsed ? 80 : tops[this.startContainer.textContent!] ?? 0)]; } });
  try {
    window.getSelection()!.collapse(after, 1);
    root.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", cancelable: true, bubbles: true }));
    window.getSelection()!.collapse(above, 2);
    await new Promise((r) => setTimeout(r));
    const s = window.getSelection()!;
    expect(`${s.anchorNode!.textContent}@${s.anchorOffset}`).toBe("Inner@1");
  } finally {
    delete (document as { caretPositionFromPoint?: unknown }).caretPositionFromPoint;
    delete (Range.prototype as { getClientRects?: unknown }).getClientRects;
  }
});
// A caret that can't be measured (jsdom has no layout, Firefox none after a click past a summary's
// text) is on the edge line when no text lies between it and the edge: at the summary's text end
// going down, at the start of the line after going up. One the browser kept there is corrected.
test("ArrowDown from a summary's text end and ArrowUp from the start of the line after, unmeasured: a caret the browser kept there goes into the details", async () => {
  const summary = root.querySelector("summary")!;
  const why = summary.firstChild as Text;
  const one = root.querySelector("details > p")!.firstChild as Text;
  const two = [...root.querySelectorAll("details > p")].at(-1)!.firstChild as Text;
  const after = [...root.querySelectorAll("p")].at(-1)!.firstChild as Text;
  // Lines are measured, the caret isn't: it is taken to be at its line's end (x 40) going down, its
  // start (x 10) going up; the point lookup answers 2 at the end, 1 at the start.
  Object.defineProperty(Range.prototype, "getClientRects", { configurable: true, value(this: Range) { return this.collapsed ? [] : [{ top: 0, bottom: 16, left: 10, right: 40, height: 16 }]; } });
  const press = async (key: string, from: [Node, number], to: Text, moveTo?: [Text, number]): Promise<string> => {
    Object.defineProperty(document, "caretPositionFromPoint", { configurable: true, value: (x: number) => ({ offsetNode: to, offset: x === 40 ? 2 : x === 10 ? 1 : 0 }) });
    window.getSelection()!.collapse(...from);
    root.dispatchEvent(new KeyboardEvent("keydown", { key, cancelable: true, bubbles: true }));
    if (moveTo !== undefined) window.getSelection()!.collapse(...moveTo);
    await new Promise((r) => setTimeout(r));
    const s = window.getSelection()!;
    return `${s.anchorNode!.textContent}@${s.anchorOffset}`;
  };
  try {
    // The last: from mid-summary, not at the edge, a caret that passed over takes the summary's
    // left (jsdom's 0), not its line's end.
    expect([
      await press("ArrowDown", [why, 3], one), await press("ArrowDown", [summary, summary.childNodes.length], one),
      await press("ArrowUp", [after, 0], two), await press("ArrowDown", [why, 2], one),
      await press("ArrowDown", [why, 1], one, [after, 0]),
    ]).toEqual(["One@2", "One@2", "Two@1", "Why@2", "One@0"]);
  } finally {
    delete (document as { caretPositionFromPoint?: unknown }).caretPositionFromPoint;
    delete (Range.prototype as { getClientRects?: unknown }).getClientRects;
  }
});
// A press on the toggle took the keyboard focus (Chromium, Firefox: the button; WebKit: the
// summary): typing went nowhere while the caret still showed in the text, and Space or Enter shut
// the details again. Its mousedown is cancelled, so the focus stays in the editor; the click still
// opens it (Julian 2026-12-25, 'Toggle press keeps focus').
test("A press on the details toggle takes no focus, and its click still opens the details", () => {
  const details = root.querySelector("details")!;
  details.open = false;
  const toggle = root.querySelector<HTMLElement>("[data-z-details-toggle]")!;
  const press = new MouseEvent("mousedown", { cancelable: true, bubbles: true });
  toggle.dispatchEvent(press);
  toggle.click();
  expect([press.defaultPrevented, details.open]).toEqual([true, true]);
});
// Shut by its toggle, a details whose body held the caret or an end of a range left the selection
// in hidden text: Chromium's Backspace then deleted the whole hidden line, and a range's deleted
// hidden text in every engine. The selection goes to the summary's end (Julian 2026-12-25, 'Move
// it to the summary end'); one wholly in the summary, or opening, is left as it was.
test("Shutting a details by its toggle moves a selection touching its body to the summary's end; one in the summary stays", () => {
  const why = root.querySelector("summary")!.firstChild as Text;
  const one = root.querySelector("details > p")!.firstChild as Text;
  const toggle = root.querySelector<HTMLElement>("[data-z-details-toggle]")!;
  const shut = (anchor: [Text, number], focus: [Text, number] = anchor, open = true): string => {
    root.querySelector("details")!.open = open;
    window.getSelection()!.setBaseAndExtent(...anchor, ...focus);
    toggle.click();
    const s = window.getSelection()!;
    return `${s.anchorNode!.textContent}@${s.anchorOffset}${s.isCollapsed ? "" : `-${s.focusNode!.textContent}@${s.focusOffset}`}`;
  };
  // The last: opening a closed details leaves a selection in its body where it was.
  expect([shut([one, 2]), shut([one, 1], [why, 1]), shut([why, 1], [one, 1]), shut([why, 1]), shut([why, 0], [why, 2]), shut([one, 2], [one, 2], false)])
    .toEqual(["Why@3", "Why@3", "Why@3", "Why@1", "Why@0-Why@2", "One@2"]);
});
// A details the kit didn't draw, elsewhere on the page, is the page's: its arrows are left alone.
test("ArrowDown and ArrowUp past a details the kit didn't draw are left to the browser", async () => {
  const page = document.createElement("div");
  page.contentEditable = "true";
  page.innerHTML = "<p>Top</p><details open><summary>Page</summary><p>Inside</p></details><p>Out</p>";
  document.body.append(page);
  const top = page.querySelector("p")!.firstChild as Text;
  const summary = page.querySelector("summary")!.firstChild as Text;
  const inside = page.querySelector("details > p")!.firstChild as Text;
  const out = page.querySelector(":scope > p:last-child")!.firstChild as Text;
  Object.defineProperty(document, "caretPositionFromPoint", { configurable: true, value: () => ({ offsetNode: inside, offset: 2 }) });
  const press = async (key: string, from: [Text, number], moveTo: [Text, number]): Promise<string> => {
    window.getSelection()!.collapse(...from);
    page.dispatchEvent(new KeyboardEvent("keydown", { key, cancelable: true, bubbles: true }));
    window.getSelection()!.collapse(...moveTo);
    await new Promise((r) => setTimeout(r));
    const s = window.getSelection()!;
    return `${s.anchorNode!.textContent}@${s.anchorOffset}`;
  };
  try {
    expect([await press("ArrowDown", [summary, 1], [out, 1]), await press("ArrowUp", [out, 1], [top, 1])]).toEqual(["Out@1", "Top@1"]);
  } finally {
    delete (document as { caretPositionFromPoint?: unknown }).caretPositionFromPoint;
    page.remove();
  }
});

// Shift with the arrows across the toggle extends as the plain arrows move: Chromium's first press
// past the summary's end selected nothing (measured 2026-12-25; Julian, 'Bind Shift only').
test("Shift+ArrowRight at the summary's end extends to the body's first line start, and Shift+ArrowLeft there extends back", () => {
  const why = root.querySelector("summary")!.firstChild as Text;
  const one = root.querySelector("details > p")!.firstChild as Text;
  const out: string[] = [];
  const range = () => JSON.stringify(handle!.selectionOffsets());
  window.getSelection()!.collapse(why, why.length);
  out.push(`${key("ArrowRight", true).defaultPrevented} ${range()}`);
  window.getSelection()!.setBaseAndExtent(why, 1, why, why.length);
  out.push(`${key("ArrowRight", true).defaultPrevented} ${range()}`);
  window.getSelection()!.collapse(one, 0);
  out.push(`${key("ArrowLeft", true).defaultPrevented} ${range()}`);
  window.getSelection()!.setBaseAndExtent(one, 2, one, 0);
  out.push(`${key("ArrowLeft", true).defaultPrevented} ${range()}`);
  window.getSelection()!.collapse(why, 1);
  out.push(`${key("ArrowRight", true).defaultPrevented}`);
  window.getSelection()!.setBaseAndExtent(why, why.length, why, 1);
  out.push(`${key("ArrowRight", true).defaultPrevented}`);
  // "Why" ends at 4, "One" starts at 5.
  expect(out).toEqual(['true {"from":4,"to":5}', 'true {"from":2,"to":5}', 'true {"from":4,"to":5,"backward":true}', 'true {"from":4,"to":7,"backward":true}', "false", "false"]);
});
test("Shift+ArrowRight with a range whose focus is a closed summary's end opens the details; one whose focus is mid-summary does not", () => {
  const details = root.querySelector("details")!;
  const t = root.querySelector("summary")!.firstChild as Text;
  const out: boolean[] = [];
  for (const [anchor, focus] of [[t.length, 1], [1, t.length]] as const) {
    details.open = false;
    window.getSelection()!.setBaseAndExtent(t, anchor, t, focus);
    key("ArrowRight", true);
    out.push(details.open);
  }
  expect(out).toEqual([false, true]);
});
test("plain ArrowRight or ArrowLeft with a range at the seam is left to the browser, which collapses it", () => {
  const why = root.querySelector("summary")!.firstChild as Text;
  const one = root.querySelector("details > p")!.firstChild as Text;
  window.getSelection()!.setBaseAndExtent(why, 1, why, why.length);
  const out = [key("ArrowRight").defaultPrevented];
  window.getSelection()!.setBaseAndExtent(one, 2, one, 0);
  out.push(key("ArrowLeft").defaultPrevented);
  expect(out).toEqual([false, false]);
});
test("Shift back across the seam returns the selection to a caret: from the summary's end and from the body's start", () => {
  const why = root.querySelector("summary")!.firstChild as Text;
  const one = root.querySelector("details > p")!.firstChild as Text;
  window.getSelection()!.setBaseAndExtent(why, why.length, one, 0);
  const out = [`${key("ArrowLeft", true).defaultPrevented} ${JSON.stringify(handle!.selectionOffsets())}`];
  window.getSelection()!.setBaseAndExtent(one, 0, why, why.length);
  out.push(`${key("ArrowRight", true).defaultPrevented} ${JSON.stringify(handle!.selectionOffsets())}`);
  // "Why" ends at 4, "One" starts at 5.
  expect(out).toEqual(['true {"from":4,"to":4}', 'true {"from":5,"to":5}']);
});

// Past the seam Chromium cannot move a Shift selection's focus at all, so the kit steps it one
// character per press, across line edges (Julian 2026-12-25, 'Kit steps the focus too').
test("while a Shift selection spans the summary and its body, Shift+ArrowRight and Shift+ArrowLeft step its focus a character, across line edges", () => {
  const why = root.querySelector("summary")!.firstChild as Text;
  const one = root.querySelector("details > p")!.firstChild as Text;
  const at = () => JSON.stringify(handle!.selectionOffsets());
  window.getSelection()!.setBaseAndExtent(why, why.length, one, 0);
  const out: string[] = [];
  for (let i = 0; i < 4; i++) out.push(`${key("ArrowRight", true).defaultPrevented} ${at()}`);
  window.getSelection()!.setBaseAndExtent(one, 0, why, why.length);
  for (let i = 0; i < 2; i++) out.push(`${key("ArrowLeft", true).defaultPrevented} ${at()}`);
  // "Why" 1-4, "One" 5-8, "Two" from 9.
  expect(out).toEqual([
    'true {"from":4,"to":6}', 'true {"from":4,"to":7}', 'true {"from":4,"to":8}', 'true {"from":4,"to":9}',
    'true {"from":3,"to":5,"backward":true}', 'true {"from":2,"to":5,"backward":true}',
  ]);
});
test("the focus steps a whole grapheme, and a selection inside one block, or not touching a summary, is left to the browser", () => {
  handle?.destroy();
  root.replaceChildren();
  const D = pid("a", 0);
  handle = mount(root, doc(marker(D, "details"), text(pid("a", 1), "Why"), marker(pid("a", 10), "paragraph", {}, D), text(pid("a", 11), "a👍🏽b"), marker(pid("a", 30), "paragraph"), text(pid("a", 31), "After")));
  root.querySelector("details")!.open = true;
  const why = root.querySelector("summary")!.firstChild as Text;
  const body = root.querySelector("details > p")!.firstChild as Text;
  const after = [...root.querySelectorAll("p")].at(-1)!.firstChild as Text;
  window.getSelection()!.setBaseAndExtent(why, why.length, body, 1);
  const out = [`${key("ArrowRight", true).defaultPrevented} ${JSON.stringify(handle!.selectionOffsets())}`];
  out.push(`${key("ArrowLeft", true).defaultPrevented} ${JSON.stringify(handle!.selectionOffsets())}`);
  window.getSelection()!.setBaseAndExtent(why, 0, why, 2);
  out.push(`${key("ArrowRight", true).defaultPrevented}`);
  window.getSelection()!.setBaseAndExtent(body, 0, after, 1);
  out.push(`${key("ArrowRight", true).defaultPrevented}`);
  // "Why" 1-4, "a👍🏽b" 5-11: the thumb and its skin tone are 4 code units, from 6 to 10.
  expect(out).toEqual(['true {"from":4,"to":10}', 'true {"from":4,"to":6}', "false", "false"]);
});
test("the focus steps over an island as one character", () => {
  handle?.destroy();
  root.replaceChildren();
  const D = pid("a", 0);
  handle = mount(root, doc(marker(D, "details"), text(pid("a", 1), "Why"), marker(pid("g", 0), "paragraph", {}, D), text(pid("g", 1), "x"), figureIsland(pid("f", 0), doc(marker(pid("fm", 0), "paragraph"), text(pid("fm", 1), "image")), doc(marker(pid("fc", 0), "paragraph")))));
  root.querySelector("details")!.open = true;
  const why = root.querySelector("summary")!.firstChild as Text;
  const x = root.querySelector("details > p")!.firstChild as Text;
  window.getSelection()!.setBaseAndExtent(why, why.length, x, 0);
  const out = [0, 1].map(() => `${key("ArrowRight", true).defaultPrevented} ${JSON.stringify(handle!.selectionOffsets())}`);
  // "Why" 1-4, "x" 5-6, the figure at 6.
  expect(out).toEqual(['true {"from":4,"to":6}', 'true {"from":4,"to":7}']);
});
test("the focus steps over a list's container to its first item's line, and back to the line before", () => {
  handle?.destroy();
  root.replaceChildren();
  const D = pid("a", 0), L = pid("l", 0);
  handle = mount(root, doc(marker(D, "details"), text(pid("a", 1), "Why"), marker(pid("a", 10), "paragraph", {}, D), text(pid("a", 11), "One"), marker(L, "list"), marker(pid("l", 10), "list-item", {}, L), text(pid("l", 11), "Item")));
  root.querySelector("details")!.open = true;
  const why = root.querySelector("summary")!.firstChild as Text;
  const one = root.querySelector("details > p")!.firstChild as Text;
  window.getSelection()!.setBaseAndExtent(why, why.length, one, one.length);
  const out = (["ArrowRight", "ArrowLeft"] as const).map((k) => `${key(k, true).defaultPrevented} ${JSON.stringify(handle!.selectionOffsets())}`);
  // "Why" 1-4, "One" 5-8, the list 8, its item 9, "Item" from 10.
  expect(out).toEqual(['true {"from":4,"to":10}', 'true {"from":4,"to":8}']);
});
test("a Shift selection from the line above through the summary into the body steps its focus too, and one that only reaches the summary, from its element point too", () => {
  handle?.destroy();
  root.replaceChildren();
  const D = pid("a", 0);
  handle = mount(root, doc(marker(pid("p", 0), "paragraph"), text(pid("p", 1), "Above"), marker(D, "details"), text(pid("a", 1), "Why"), marker(pid("a", 10), "paragraph", {}, D), text(pid("a", 11), "One")));
  root.querySelector("details")!.open = true;
  const above = root.querySelector("p")!.firstChild as Text;
  const why = root.querySelector("summary")!.firstChild as Text;
  const one = root.querySelector("details > p")!.firstChild as Text;
  window.getSelection()!.setBaseAndExtent(above, 2, one, 0);
  const out = [`${key("ArrowRight", true).defaultPrevented} ${JSON.stringify(handle!.selectionOffsets())}`];
  window.getSelection()!.setBaseAndExtent(above, 2, why, 1);
  out.push(`${key("ArrowRight", true).defaultPrevented} ${JSON.stringify(handle!.selectionOffsets())}`);
  out.push(`${key("ArrowLeft", true).defaultPrevented} ${JSON.stringify(handle!.selectionOffsets())}`);
  out.push(`${key("ArrowLeft", true).defaultPrevented} ${JSON.stringify(handle!.selectionOffsets())}`);
  // Chromium's Shift+ArrowRight from the line above leaves the focus on the summary element itself.
  window.getSelection()!.setBaseAndExtent(above, 5, root.querySelector("summary")!, 0);
  out.push(`${key("ArrowRight", true).defaultPrevented} ${JSON.stringify(handle!.selectionOffsets())}`);
  // At the summary's end the focus goes on to the body's first line.
  window.getSelection()!.setBaseAndExtent(above, 2, why, why.length);
  out.push(`${key("ArrowRight", true).defaultPrevented} ${JSON.stringify(handle!.selectionOffsets())}`);
  // Anchored in the summary with the focus in the line above, a step each way.
  window.getSelection()!.setBaseAndExtent(why, 1, above, 4);
  out.push(`${key("ArrowRight", true).defaultPrevented} ${JSON.stringify(handle!.selectionOffsets())}`);
  out.push(`${key("ArrowLeft", true).defaultPrevented} ${JSON.stringify(handle!.selectionOffsets())}`);
  // From a caret, the step over the summary's edge is the kit's too, landing where the browsers' did.
  window.getSelection()!.collapse(above, above.length);
  out.push(`${key("ArrowRight", true).defaultPrevented} ${JSON.stringify(handle!.selectionOffsets())}`);
  window.getSelection()!.collapse(why, 0);
  out.push(`${key("ArrowLeft", true).defaultPrevented} ${JSON.stringify(handle!.selectionOffsets())}`);
  // "Above" 1-6, "Why" 7-10, "One" from 11.
  expect(out).toEqual(['true {"from":3,"to":12}', 'true {"from":3,"to":9}', 'true {"from":3,"to":8}', 'true {"from":3,"to":7}', 'true {"from":6,"to":8}', 'true {"from":3,"to":11}', 'true {"from":6,"to":8,"backward":true}', 'true {"from":5,"to":8,"backward":true}', 'true {"from":6,"to":7}', 'true {"from":6,"to":7,"backward":true}']);
});
// Shift+Alt+ArrowRight and Shift+Alt+ArrowLeft, macOS's word keys, step the focus a word over a
// summary's edge: Chromium's jumped past the details or stuck on the summary (Julian 2026-12-26,
// 'Chromium word keys').
test("Shift+Alt+ArrowRight and Shift+Alt+ArrowLeft step the focus a word into, through and out of a summary; a step that crosses no summary's edge is the browser's", () => {
  handle?.destroy();
  root.replaceChildren();
  const D = pid("a", 0);
  handle = mount(root, doc(marker(pid("p", 0), "paragraph"), text(pid("p", 1), "Above two"), marker(D, "details"), text(pid("a", 1), "Why not"), marker(pid("a", 10), "paragraph", {}, D), text(pid("a", 11), "One two.")));
  root.querySelector("details")!.open = true;
  const above = root.querySelector("p")!.firstChild as Text;
  const why = root.querySelector("summary")!.firstChild as Text;
  const one = root.querySelector("details > p")!.firstChild as Text;
  const at = (k: string) => `${key(k, true, true).defaultPrevented} ${JSON.stringify(handle!.selectionOffsets())}`;
  window.getSelection()!.collapse(above, above.length);
  const out = [at("ArrowRight"), at("ArrowRight"), at("ArrowRight"), at("ArrowLeft"), at("ArrowLeft"), at("ArrowLeft")];
  // Within the body's first line the browser's own; from its start the summary's last word.
  window.getSelection()!.collapse(one, 6);
  out.push(`${key("ArrowLeft", true, true).defaultPrevented}`);
  window.getSelection()!.setBaseAndExtent(one, 6, one, 0);
  out.push(at("ArrowLeft"));
  // A selection inside the summary alone is the browser's.
  window.getSelection()!.setBaseAndExtent(why, 0, why, 3);
  out.push(`${key("ArrowRight", true, true).defaultPrevented}`);
  // From a caret at the summary's start the line above's last word; past the last word, the last line's end.
  window.getSelection()!.collapse(why, 0);
  out.push(at("ArrowLeft"));
  window.getSelection()!.setBaseAndExtent(above, above.length, one, 7);
  out.push(at("ArrowRight"));
  // Anchored in the body with the focus at the summary's end, the step back into the anchor's line.
  window.getSelection()!.setBaseAndExtent(one, 7, why, why.length);
  out.push(at("ArrowRight"));
  // "Above two" 1-10, "Why not" 11-18, "One two." from 19.
  expect(out).toEqual([
    'true {"from":10,"to":14}', 'true {"from":10,"to":18}', 'true {"from":10,"to":22}',
    'true {"from":10,"to":19}', 'true {"from":10,"to":15}', 'true {"from":10,"to":11}',
    "false", 'true {"from":15,"to":25,"backward":true}', "false", 'true {"from":7,"to":11,"backward":true}', 'true {"from":10,"to":27}', 'true {"from":22,"to":26,"backward":true}',
  ]);
});
// Chromium's Shift+click can't extend a selection between a details' parts: its summary, its body
// and outside it (measured 2026-12-26). Such a press is the kit's in every engine; one within a part
// stays the browser's (Julian 2026-12-26, 'Only across details parts').
test("a Shift+click from one part of a details to another, its summary, its body or outside it, extends the selection to the point pressed; one within a part, the toggle's, or a double press is the browser's (a plain press: the plain drag test)", () => {
  const why = root.querySelector("summary")!.firstChild as Text;
  const [one, two] = [...root.querySelectorAll("details > p")].map((p) => p.firstChild as Text) as [Text, Text];
  const after = root.querySelector("details ~ p")!.firstChild as Text;
  const elsewhere = document.body.appendChild(document.createElement("div"));
  elsewhere.setAttribute("contenteditable", "true");
  // Another editor: a details drawn as the kit draws one, and the page's own, with text before it.
  elsewhere.innerHTML = '<details open><summary>Another editor<button data-z-details-toggle contenteditable="false"></button></summary></details><p>Page text</p><details open><summary>Page summary</summary><p>Page body</p></details>';
  const pageText = elsewhere.querySelector("details + p")!.firstChild as Text;
  const pageBody = elsewhere.querySelector("details + p + details p")!.firstChild as Text;
  const toggle = root.querySelector("[data-z-details-toggle]")!;
  let target: { offsetNode: Node; offset: number } = { offsetNode: why, offset: 1 };
  Object.defineProperty(document, "caretPositionFromPoint", { configurable: true, value: () => target });
  const press = (from: [Text, number], to: Node, offset: number, init: MouseEventInit = {}, on: Element = root): string => {
    window.getSelection()!.collapse(...from);
    target = { offsetNode: to, offset };
    const e = new MouseEvent("mousedown", { bubbles: true, cancelable: true, shiftKey: true, detail: 1, clientX: 5, clientY: 5, ...init });
    on.dispatchEvent(e);
    root.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, shiftKey: true, detail: 1 }));
    return `${e.defaultPrevented} ${JSON.stringify(handle!.selectionOffsets())}`;
  };
  try {
    const out = [
      press([after, 2], why, 1), press([one, 1], after, 3), press([why, 1], one, 2), press([one, 1], why, 2),
      press([one, 1], two, 2), press([after, 1], after, 4),
      // A press on the toggle, which Chromium's lookup finds in the summary, is the toggle's own (it
      // cancels the press so it takes no focus): the selection stays.
      press([after, 2], toggle, 0), press([after, 2], root.querySelector("summary")!, 1, {}, toggle), press([after, 2], why, 1, { detail: 2 }), press([after, 2], why, 1, { button: 2 }),
      press([after, 2], why, 1, { metaKey: true }), press([after, 2], elsewhere.querySelector("summary")!.firstChild!, 2), press([pageText, 2], pageBody, 2),
    ];
    // With a range from outside into the body, a press back outside is the kit's, and the anchor stays.
    window.getSelection()!.setBaseAndExtent(after, 2, one, 1);
    target = { offsetNode: after, offset: 4 };
    const back = new MouseEvent("mousedown", { bubbles: true, cancelable: true, shiftKey: true, detail: 1, clientX: 5, clientY: 5 });
    root.dispatchEvent(back);
    out.push(`${back.defaultPrevented} ${JSON.stringify(handle!.selectionOffsets())}`);
    // A press in the focus's part, the body, is the kit's while the anchor is outside it.
    window.getSelection()!.setBaseAndExtent(after, 2, one, 1);
    target = { offsetNode: two, offset: 2 };
    const on = new MouseEvent("mousedown", { bubbles: true, cancelable: true, shiftKey: true, detail: 1, clientX: 5, clientY: 5 });
    root.dispatchEvent(on);
    out.push(`${on.defaultPrevented} ${JSON.stringify(handle!.selectionOffsets())}`);
    expect(out).toEqual(['true {"from":2,"to":15,"backward":true}', 'true {"from":6,"to":16}', 'true {"from":2,"to":7}', 'true {"from":3,"to":6,"backward":true}', 'false {"from":6,"to":6}', 'false {"from":14,"to":14}', 'false {"from":15,"to":15}', 'true {"from":15,"to":15}', 'false {"from":15,"to":15}', 'false {"from":15,"to":15}', 'false {"from":15,"to":15}', 'false {"from":15,"to":15}', "false null", 'true {"from":15,"to":17}', 'true {"from":11,"to":15,"backward":true}']);
  } finally {
    delete (document as { caretPositionFromPoint?: unknown }).caretPositionFromPoint;
  }
});
// A Shift press the kit takes cancels the browser's drag, so the kit follows the mouse while the
// button is held: each move takes the focus to the point under it, in the editor and on its text,
// and the anchor stays. The release ends it, and so does a move with the button up, as after a
// release outside the window (Julian 2026-12-27, 'Follow presses it took'). A press it left to the
// browser is followed by nothing of the kit's.
test("after a Shift press the kit took, the focus follows the mouse until the button is released", () => {
  const why = root.querySelector("summary")!.firstChild as Text;
  const [one, two] = [...root.querySelectorAll("details > p")].map((p) => p.firstChild as Text) as [Text, Text];
  const after = root.querySelector("details ~ p")!.firstChild as Text;
  const elsewhere = document.body.appendChild(document.createElement("div"));
  elsewhere.setAttribute("contenteditable", "true");
  elsewhere.innerHTML = "<p>Other</p>";
  const toggle = root.querySelector("[data-z-details-toggle]")!;
  let target: { offsetNode: Node; offset: number } = { offsetNode: why, offset: 1 };
  Object.defineProperty(document, "caretPositionFromPoint", { configurable: true, value: () => target });
  const at = (): string => JSON.stringify(handle!.selectionOffsets());
  const down = (to: Node, offset: number): void => {
    target = { offsetNode: to, offset };
    root.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, shiftKey: true, detail: 1, buttons: 1 }));
  };
  const move = (to: Node, offset: number, buttons = 1): string => {
    target = { offsetNode: to, offset };
    root.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, cancelable: true, shiftKey: true, buttons }));
    return at();
  };
  const up = (): void => { root.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, shiftKey: true, detail: 1 })); };
  try {
    window.getSelection()!.collapse(after, 2);
    down(one, 1);
    // Onto the body's next line, the summary, back past the anchor; over the toggle or another editor
    // the focus stays.
    const out = [at(), move(two, 2), move(why, 1), move(after, 4), move(toggle, 0), move(elsewhere.querySelector("p")!.firstChild!, 2)];
    up();
    out.push(move(one, 1));
    // A move with the button up ends it too.
    window.getSelection()!.collapse(after, 2);
    down(one, 1);
    out.push(move(two, 2, 0), move(why, 1));
    up();
    // A press the browser keeps, within the selection's parts, is followed by nothing of the kit's.
    window.getSelection()!.collapse(after, 2);
    down(after, 4);
    out.push(move(one, 1));
    up();
    expect(out).toEqual([
      '{"from":6,"to":15,"backward":true}', '{"from":11,"to":15,"backward":true}', '{"from":2,"to":15,"backward":true}', '{"from":15,"to":17}', '{"from":15,"to":17}', '{"from":15,"to":17}',
      '{"from":15,"to":17}',
      '{"from":6,"to":15,"backward":true}', '{"from":6,"to":15,"backward":true}',
      '{"from":15,"to":15}',
    ]);
  } finally {
    elsewhere.remove();
    delete (document as { caretPositionFromPoint?: unknown }).caretPositionFromPoint;
  }
});
// Chromium's own drag can't end in another part of a details than it started, on a bare page too:
// from the body onto the summary or the code block it stopped at the body's start, from the code
// block into the body it selected nothing, from the summary into the body it stayed in the summary
// (measured 2026-12-27). While the button is held after a plain press, a move onto a point in
// another part than the anchor takes the focus there, and so does the release, in every engine;
// within the anchor's part the drag stays the browser's (Julian 2026-12-27, 'Follow moves, fix on
// release'). Chromium undoes the moves from outside into the body and from the summary into it;
// the release puts each right.
test("a plain drag from one part of a details to another takes the focus to the point under the mouse, and to the release point", () => {
  const why = root.querySelector("summary")!.firstChild as Text;
  const two = root.querySelectorAll("details > p")[1]!.firstChild as Text;
  const after = root.querySelector("details ~ p")!.firstChild as Text;
  const elsewhere = document.body.appendChild(document.createElement("div"));
  elsewhere.setAttribute("contenteditable", "true");
  elsewhere.innerHTML = "<p>Other</p>";
  const toggle = root.querySelector("[data-z-details-toggle]")!;
  let target: { offsetNode: Node; offset: number } = { offsetNode: why, offset: 1 };
  Object.defineProperty(document, "caretPositionFromPoint", { configurable: true, value: () => target });
  const at = (): string => JSON.stringify(handle!.selectionOffsets());
  // The browser puts the caret on the press; jsdom doesn't, so it is set first.
  const down = (from: [Text, number], on: Element = root, init: MouseEventInit = {}): boolean => {
    window.getSelection()!.collapse(...from);
    const e = new MouseEvent("mousedown", { bubbles: true, cancelable: true, detail: 1, buttons: 1, ...init });
    on.dispatchEvent(e);
    return e.defaultPrevented;
  };
  const move = (to: Node, offset: number, buttons = 1): string => {
    target = { offsetNode: to, offset };
    root.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, cancelable: true, buttons }));
    return at();
  };
  const up = (to: Node, offset: number): string => {
    target = { offsetNode: to, offset };
    root.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, detail: 1 }));
    return at();
  };
  try {
    // From the summary: into the body; back in the summary it is the browser's (which jsdom's
    // doesn't move); over the toggle and another editor it stays; released past the details.
    const out = [String(down([why, 1])), move(two, 2), move(why, 3), move(toggle, 0), move(elsewhere.querySelector("p")!.firstChild!, 2), up(after, 4)];
    // After the release, and after a move with the button up, moves are the browser's.
    out.push(move(two, 2));
    down([why, 1]);
    out.push(move(two, 2, 0), move(two, 2), up(two, 2));
    // A press on the toggle starts nothing of the kit's; nor does a release within the anchor's part.
    down([after, 2], toggle);
    out.push(move(two, 2), up(two, 2));
    down([after, 2]);
    out.push(up(after, 4));
    // A double press starts nothing of the kit's (the browser's drag goes by words).
    down([why, 1], root, { detail: 2 });
    out.push(move(two, 2));
    up(why, 1);
    // A press ends the drag before it, whose release was lost: a Shift press the kit took, then a
    // plain one, whose move within the summary stays the browser's.
    target = { offsetNode: why, offset: 1 };
    down([after, 2], root, { shiftKey: true });
    down([why, 1]);
    out.push(move(why, 3));
    up(why, 1);
    // A press inside the selection is the browser's: it may drag the text, and the anchor is the old
    // range's (Firefox's moves then changed what was dragged, measured 2026-12-27).
    const one = root.querySelector("details > p")!.firstChild as Text;
    window.getSelection()!.setBaseAndExtent(why, 1, two, 3);
    target = { offsetNode: one, offset: 1 };
    root.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, detail: 1, buttons: 1 }));
    out.push(move(two, 2), up(two, 2));
    expect(out).toEqual([
      "false", '{"from":2,"to":11}', '{"from":2,"to":11}', '{"from":2,"to":11}', '{"from":2,"to":11}', '{"from":2,"to":17}',
      '{"from":2,"to":17}',
      '{"from":2,"to":2}', '{"from":2,"to":2}', '{"from":2,"to":2}',
      '{"from":15,"to":15}', '{"from":15,"to":15}',
      '{"from":15,"to":15}',
      '{"from":2,"to":2}', '{"from":2,"to":2}',
      '{"from":2,"to":12}', '{"from":2,"to":12}',
    ]);
  } finally {
    elsewhere.remove();
    delete (document as { caretPositionFromPoint?: unknown }).caretPositionFromPoint;
  }
});
// Firefox's lookup answers a closed details' hidden body below its summary, and its own drag puts
// the focus there: the drag ends at the start of the first drawn text after that details instead,
// as Chromium's and WebKit's do (Julian 2026-12-27, 'Keep opening, fix Firefox's end').
test("a drag whose point or focus is in a closed details' hidden body ends at the text after it", () => {
  const details = root.querySelector("details")!;
  details.open = false;
  const two = root.querySelectorAll("details > p")[1]!.firstChild as Text;
  const after = root.querySelector("details ~ p")!.firstChild as Text;
  // A view's button before the next block's text, as the callout's tone: its label is no one's text.
  const tone = document.createElement("button");
  tone.textContent = "warn";
  after.before(tone);
  // Firefox's lookup finds the hidden "Two", or, just below the details, nothing.
  let found: { offsetNode: Node; offset: number } | null = { offsetNode: two, offset: 3 };
  Object.defineProperty(document, "caretPositionFromPoint", { configurable: true, value: () => found });
  const at = (): string => `${JSON.stringify(handle!.selectionOffsets())} ${window.getSelection()!.focusNode!.textContent} ${details.open ? "open" : "shut"}`;
  const fire = (type: string): void => { root.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, detail: 1, buttons: type === "mouseup" ? 0 : 1, clientX: 5, clientY: 5 })); };
  try {
    const out: string[] = [];
    // Pressed in "After", the browser's drag takes the focus into the hidden "Two".
    window.getSelection()!.collapse(after, 2);
    fire("mousedown");
    window.getSelection()!.extend(two, 3);
    fire("mousemove");
    out.push(at());
    fire("mouseup");
    out.push(at());
    found = null;
    window.getSelection()!.collapse(after, 2);
    fire("mousedown");
    window.getSelection()!.extend(two, 3);
    fire("mouseup");
    out.push(at());
    expect(out).toEqual(['{"from":13,"to":15,"backward":true} After shut', '{"from":13,"to":15,"backward":true} After shut', '{"from":13,"to":15,"backward":true} After shut']);
  } finally {
    delete (document as { caretPositionFromPoint?: unknown }).caretPositionFromPoint;
  }
});
// Past a closed details, a drag ends at the start of the next block, an empty one's line too, and
// with no block after it at the end of its summary's text (Julian 2026-12-27, 'End of the summary
// text'); the details opens only if the selection covers it (d9824c1). Firefox's lookup there finds nothing and its drag puts the focus in
// the hidden body (measured 2026-12-27, probe 27).
test("a drag past a closed details ends at the next block's start, or with none at the summary's end", () => {
  const layouts = {
    empty: () => doc(
      marker(pid("a", 30), "paragraph"), text(pid("a", 31), "Before"),
      marker(pid("a", 0), "details"), text(pid("a", 1), "Why"),
      marker(pid("a", 10), "paragraph", {}, pid("a", 0)), text(pid("a", 11), "One"),
      marker(pid("a", 20), "paragraph"),
      marker(pid("a", 40), "paragraph"), text(pid("a", 41), "After"),
    ),
    last: () => doc(
      marker(pid("a", 30), "paragraph"), text(pid("a", 31), "Before"),
      marker(pid("a", 0), "details"), text(pid("a", 1), "Why"),
      marker(pid("a", 10), "paragraph", {}, pid("a", 0)), text(pid("a", 11), "One"),
    ),
    // A closed details in a closed body: what follows it there is hidden too.
    nested: () => doc(
      marker(pid("a", 30), "paragraph"), text(pid("a", 31), "Before"),
      marker(pid("a", 50), "details"), text(pid("a", 51), "Out"),
      marker(pid("a", 0), "details", {}, pid("a", 50)), text(pid("a", 1), "Why"),
      marker(pid("a", 10), "paragraph", {}, pid("a", 0)), text(pid("a", 11), "One"),
      marker(pid("a", 60), "paragraph", {}, pid("a", 50)), text(pid("a", 61), "Rest"),
      marker(pid("a", 40), "paragraph"), text(pid("a", 41), "After"),
    ),
  };
  const out: string[] = [];
  // Page text after the editor, which is no place for its selection.
  document.body.append(Object.assign(document.createElement("p"), { textContent: "Elsewhere" }));
  for (const name of ["empty", "last", "nested"] as const) {
    handle?.destroy();
    root.replaceChildren();
    handle = mount(root, layouts[name]());
    for (const d of root.querySelectorAll("details")) d.open = false;
    const details = root.querySelector<HTMLDetailsElement>("details details") ?? root.querySelector("details")!;
    const one = details.querySelector(":scope > p")!.firstChild as Text;
    const before = root.querySelector("p")!.firstChild as Text;
    Object.defineProperty(document, "caretPositionFromPoint", { configurable: true, value: () => null });
    const fire = (type: string): void => { root.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, detail: 1, buttons: type === "mouseup" ? 0 : 1, clientX: 5, clientY: 5 })); };
    const s = window.getSelection()!;
    s.collapse(before, 1);
    fire("mousedown");
    s.extend(one, 3);
    fire("mouseup");
    const at = (n: Node | null, o: number) => `${n instanceof Text ? n.data : n?.nodeName}@${o}`;
    out.push(`${name}: ${at(s.anchorNode, s.anchorOffset)} -> ${at(s.focusNode, s.focusOffset)} ${details.open ? "open" : "shut"}`);
  }
  delete (document as { caretPositionFromPoint?: unknown }).caretPositionFromPoint;
  expect(out).toEqual(["empty: Before@1 -> P@0 open", "last: Before@1 -> Why@3 shut", "nested: Before@1 -> After@0 open"]);
});
// Where a drag lands: on the toggle it ends at the end of the summary's text, which the toggle is
// drawn after (Julian 2026-12-27, 'End of the summary text'): Chromium's lookup there answers the
// summary, Firefox's the toggle, WebKit's nothing, and WebKit's own drag put the focus in the toggle.
// Past a line's end, where the lookup answers an element (Chromium's the editor, WebKit's the
// details, measured 2026-12-27), it ends on that line's text. So does a Shift press there.
test("a drag released on the toggle ends at the end of the summary's text, and one past a line's end on that line's text", () => {
  const why = root.querySelector("summary")!.firstChild as Text;
  const two = root.querySelectorAll("details > p")[1]!.firstChild as Text;
  const after = root.querySelector("details ~ p")!.firstChild as Text;
  const details = root.querySelector("details")!;
  const toggle = root.querySelector("[data-z-details-toggle]")!;
  // Stubbed layout: "Two" is the line from y 40 to 56, x 10 to 40, 10px a character, and "One" a
  // line from y 20 to 36 at x 50 to 80; off "Two"'s x the lookup answers the details.
  const one = root.querySelector("details > p")!.firstChild as Text;
  Object.defineProperty(document, "caretPositionFromPoint", { configurable: true, value: (x: number) => (x < 10 || x > 40 ? { offsetNode: details, offset: 2 } : { offsetNode: two, offset: Math.min(3, Math.round((x - 10) / 10)) }) });
  Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => details });
  Object.defineProperty(Range.prototype, "getClientRects", { configurable: true, value(this: Range) { return this.startContainer === two ? [{ top: 40, bottom: 56, left: 10, right: 40, height: 16 }] : this.startContainer === one ? [{ top: 20, bottom: 36, left: 50, right: 80, height: 16 }] : []; } });
  const at = (): string => JSON.stringify(handle!.selectionOffsets());
  const fire = (type: string, on: Element, init: MouseEventInit = {}): boolean => {
    const e = new MouseEvent(type, { bubbles: true, cancelable: true, detail: 1, buttons: type === "mouseup" ? 0 : 1, clientX: 600, clientY: 48, ...init });
    on.dispatchEvent(e);
    return e.defaultPrevented;
  };
  try {
    const out: string[] = [];
    // From after the details onto the toggle, then released there.
    window.getSelection()!.collapse(after, 2);
    fire("mousedown", root);
    fire("mousemove", toggle);
    out.push(at());
    fire("mouseup", toggle);
    out.push(at());
    // From after the details to the right of "Two", then released there.
    window.getSelection()!.collapse(after, 2);
    fire("mousedown", root);
    fire("mousemove", root);
    out.push(at());
    fire("mouseup", root);
    out.push(at());
    // Released left of "Two": its start, the line under the mouse, not "One".
    window.getSelection()!.collapse(after, 2);
    fire("mousedown", root);
    fire("mouseup", root, { clientX: 5 });
    out.push(at());
    // A Shift press to the right of "Two".
    window.getSelection()!.collapse(after, 2);
    out.push(`${fire("mousedown", root, { shiftKey: true })} ${at()}`);
    fire("mouseup", root);
    expect(out).toEqual(['{"from":4,"to":15,"backward":true}', '{"from":4,"to":15,"backward":true}', '{"from":12,"to":15,"backward":true}', '{"from":12,"to":15,"backward":true}', '{"from":9,"to":15,"backward":true}', 'true {"from":12,"to":15,"backward":true}']);
  } finally {
    delete (document as { caretPositionFromPoint?: unknown }).caretPositionFromPoint;
    delete (document as { elementFromPoint?: unknown }).elementFromPoint;
    delete (Range.prototype as { getClientRects?: unknown }).getClientRects;
  }
});
// Shift+ArrowUp/Down are the kit's while the selection, or the line it goes to, touches a details
// the kit drew: Chromium's own left the focus in place past a summary. Stubbed layout: each text a
// line 20px apart, 10px a character from x 10; the point lookup answers the line at y with the
// offset at x. A press the kit left to the browser reads "(browser's)".
const vertical = async (open: boolean, run: (t: Record<string, Text>, press: (k: "ArrowDown" | "ArrowUp") => Promise<string>) => Promise<void>, linked = false): Promise<void> => {
  handle?.destroy();
  root.replaceChildren();
  const D = pid("a", 0);
  const d = doc(
    marker(pid("p", 0), "paragraph"), text(pid("p", 1), "Above"),
    marker(D, "details"), text(pid("a", 1), "Why"),
    marker(pid("a", 10), "paragraph", {}, D), text(pid("a", 11), "Longer one"),
    marker(pid("a", 20), "paragraph", {}, D), text(pid("a", 21), "Two"),
    marker(pid("a", 30), "paragraph", {}, D), text(pid("a", 31), "Longer three"),
    marker(pid("q", 0), "paragraph"), text(pid("q", 1), "After"),
    marker(pid("r", 0), "paragraph"), text(pid("r", 1), "Last"),
  );
  // A link over the summary's "Why", bold over its "y": one <a> holding "Wh" and a <strong>.
  const b = linked ? applyOp(d, addMark(d, 7, 10, "link", pid("m", 1), "https://x")) : d;
  handle = mount(root, linked ? applyOp(b, addMark(b, 9, 10, "bold", pid("m", 2), true)) : d);
  root.querySelector("details")!.open = open;
  const t: Record<string, Text> = {};
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n !== null; n = walk.nextNode()) if (n.textContent !== "") t[n.textContent!] = n as Text;
  const order = Object.keys(t);
  const line = (n: Node, left: number) => ({ top: order.indexOf(n.textContent!) * 20, bottom: order.indexOf(n.textContent!) * 20 + 16, left, height: 16 });
  Object.defineProperty(Range.prototype, "getClientRects", { configurable: true, value(this: Range) { return this.startContainer instanceof Text ? [line(this.startContainer, this.collapsed ? 10 + 10 * this.startOffset : 10)] : []; } });
  Object.defineProperty(document, "caretPositionFromPoint", { configurable: true, value: (x: number, y: number) => { const n = t[order[(y - 8) / 20]!]!; return { offsetNode: n, offset: Math.min(n.length, (x - 10) / 10) }; } });
  const press = async (k: "ArrowDown" | "ArrowUp"): Promise<string> => {
    const e = new KeyboardEvent("keydown", { key: k, shiftKey: true, cancelable: true, bubbles: true });
    root.dispatchEvent(e);
    const s = window.getSelection()!;
    return `${s.focusNode!.textContent}@${s.focusOffset}${e.defaultPrevented ? "" : " (browser's)"}`;
  };
  try {
    await run(t, press);
  } finally {
    delete (document as { caretPositionFromPoint?: unknown }).caretPositionFromPoint;
    delete (Range.prototype as { getClientRects?: unknown }).getClientRects;
  }
};
test("Shift+ArrowDown and Shift+ArrowUp over a details move the focus a line per press, either way, at the column they began at", async () => {
  await vertical(true, async (t, press) => {
    window.getSelection()!.setBaseAndExtent(t.Why!, 1, t["Longer one"]!, 8);
    const down = [await press("ArrowDown"), await press("ArrowDown"), await press("ArrowDown")];
    window.getSelection()!.setBaseAndExtent(t.Last!, 2, t.After!, 2);
    const up = [await press("ArrowUp"), await press("ArrowUp")];
    const anchor = window.getSelection()!.anchorNode!.textContent;
    // Turning back goes back a line per press, as Chromium's own did not.
    window.getSelection()!.setBaseAndExtent(t.Why!, 1, t["Longer one"]!, 2);
    const back = [await press("ArrowDown"), await press("ArrowUp"), await press("ArrowUp")];
    // From a caret on the line above, into the summary.
    window.getSelection()!.collapse(t.Above!, 2);
    const into = await press("ArrowDown");
    // Shrinking out of the details: only the focus was in it.
    window.getSelection()!.setBaseAndExtent(t.Last!, 1, t["Longer three"]!, 2);
    const out = await press("ArrowDown");
    // Without Shift, the selection becomes a caret a line past its focus; outside a details it is the browser's.
    const plain = (k: string): string => {
      const e = new KeyboardEvent("keydown", { key: k, cancelable: true, bubbles: true });
      root.dispatchEvent(e);
      const s = window.getSelection()!;
      return `${s.focusNode!.textContent}@${s.focusOffset}${s.isCollapsed ? "" : " (range)"}${e.defaultPrevented ? "" : " (browser's)"}`;
    };
    window.getSelection()!.setBaseAndExtent(t.Why!, 1, t["Longer one"]!, 2);
    const caretDown = plain("ArrowDown");
    window.getSelection()!.setBaseAndExtent(t.Last!, 1, t.After!, 2);
    const caretUp = plain("ArrowUp");
    window.getSelection()!.setBaseAndExtent(t.Last!, 1, t.Last!, 3);
    const elsewhere = plain("ArrowUp");
    expect([caretDown, caretUp, elsewhere]).toEqual(["Two@2", "Longer three@2", "Last@3 (range) (browser's)"]);
    expect({ down, up, anchor, back, into, out }).toEqual({ down: ["Two@3", "Longer three@8", "After@5"], up: ["Longer three@2", "Two@2"], anchor: "Last", back: ["Two@2", "Longer one@2", "Why@2"], into: "Why@2", out: "After@2" });
  });
});
test("a closed body is passed over; a selection touching no details and the first line are the browser's, a point outside the editor the line's end", async () => {
  await vertical(false, async (t, press) => {
    window.getSelection()!.setBaseAndExtent(t.Above!, 1, t.Why!, 2);
    const closed = await press("ArrowDown");
    window.getSelection()!.setBaseAndExtent(t.After!, 0, t.After!, 2);
    const outside = await press("ArrowDown");
    window.getSelection()!.collapse(t.Above!, 1);
    const first = await press("ArrowUp");
    // A point the lookup finds outside the editor, as another editor beside it, is the line's own end.
    const other = document.body.appendChild(document.createElement("p"));
    other.setAttribute("contenteditable", "true");
    const page = other.appendChild(document.createTextNode("Page"));
    Object.defineProperty(document, "caretPositionFromPoint", { configurable: true, value: () => ({ offsetNode: page, offset: 2 }) });
    window.getSelection()!.setBaseAndExtent(t.Above!, 1, t.Why!, 2);
    const beside = await press("ArrowDown");
    // A page's own editable details, with no toggle the kit drew, is the page's.
    const own = document.body.appendChild(document.createElement("div"));
    own.setAttribute("contenteditable", "true");
    // Its texts are ones the stub measures, a line apart; the lookup answers its body.
    own.innerHTML = "<details open><summary>Why</summary><p>Two</p></details>";
    const ownText = own.querySelector("summary")!.firstChild!;
    Object.defineProperty(document, "caretPositionFromPoint", { configurable: true, value: () => ({ offsetNode: own.querySelector("p")!.firstChild, offset: 1 }) });
    window.getSelection()!.setBaseAndExtent(ownText, 0, ownText, 2);
    const e = new KeyboardEvent("keydown", { key: "ArrowDown", shiftKey: true, cancelable: true, bubbles: true });
    own.dispatchEvent(e);
    expect([closed, outside, first, beside, e.defaultPrevented]).toEqual(["After@2", "After@2 (browser's)", "Above@1 (browser's)", "After@5", false]);
  });
});
// Every line 1000px above, or below, the screen until a scroll brings them in: the point lookup finds nothing off it.
test("Shift+ArrowDown with the next line off the screen scrolls the next line into view and goes to it", async () => {
  for (const off of [-1000, 1000]) {
    await vertical(true, async (t, press) => {
      const order = Object.keys(t);
      let scrolled = 0;
      const top = (n: Node) => order.indexOf(n.textContent!) * 20 + off + scrolled;
      const own = ["getBoundingClientRect", "scrollIntoView"].map((k) => [k, Object.getOwnPropertyDescriptor(Element.prototype, k)] as const);
      Object.defineProperty(Range.prototype, "getClientRects", { configurable: true, value(this: Range) { return [{ top: top(this.startContainer), bottom: top(this.startContainer) + 16, height: 16, left: this.collapsed ? 10 + 10 * this.startOffset : 10 }]; } });
      Object.defineProperty(Element.prototype, "getBoundingClientRect", { configurable: true, value: () => ({ top: off + scrolled }) });
      Object.defineProperty(Element.prototype, "scrollIntoView", { configurable: true, value: () => { scrolled = -off; } });
      Object.defineProperty(document, "caretPositionFromPoint", { configurable: true, value: (x: number, y: number) => { if (y < 0 || y > window.innerHeight) return null; const n = t[order[(y - 8 - off - scrolled) / 20]!]!; return { offsetNode: n, offset: Math.min(n.length, (x - 10) / 10) }; } });
      try {
        window.getSelection()!.setBaseAndExtent(t.Why!, 1, t["Longer one"]!, 2);
        expect([await press("ArrowDown"), scrolled]).toEqual(["Two@2", -off]);
      } finally {
        for (const [k, d] of own) {
          if (d === undefined) delete (Element.prototype as unknown as Record<string, unknown>)[k];
          else Object.defineProperty(Element.prototype, k, d);
        }
      }
    });
  }
});
// "Longer one" wraps: its last line at 50, below its first at 40; the point lookup answers @9 there.
test("Shift+ArrowUp goes to the last line of a wrapped line above", async () => {
  await vertical(true, async (t, press) => {
    const base = Object.getOwnPropertyDescriptor(Range.prototype, "getClientRects")!.value as (this: Range) => DOMRect[];
    Object.defineProperty(Range.prototype, "getClientRects", { configurable: true, value(this: Range) { return !this.collapsed && this.startContainer === t["Longer one"] ? [{ top: 40, height: 8, left: 10 }, { top: 50, height: 8, left: 10 }] : base.call(this); } });
    Object.defineProperty(document, "caretPositionFromPoint", { configurable: true, value: (_x: number, y: number) => ({ offsetNode: t["Longer one"], offset: y === 54 ? 9 : 1 }) });
    window.getSelection()!.setBaseAndExtent(t.After!, 1, t.Two!, 1);
    expect(await press("ArrowUp")).toBe("Longer one@9");
  });
});
// Without Shift, a selection becomes a caret on the line above its start or below its end, whichever
// end its focus is (Julian 2026-12-26, 'Start up, end down').
test("a plain ArrowUp goes up from a selection's start and a plain ArrowDown down from its end", async () => {
  await vertical(true, async (t) => {
    const plain = (k: string): string => {
      const e = new KeyboardEvent("keydown", { key: k, cancelable: true, bubbles: true });
      root.dispatchEvent(e);
      const s = window.getSelection()!;
      return `${s.focusNode!.textContent}@${s.focusOffset}${s.isCollapsed ? "" : " (range)"}${e.defaultPrevented ? "" : " (browser's)"}`;
    };
    window.getSelection()!.setBaseAndExtent(t.Why!, 1, t["Longer three"]!, 2);
    const up = plain("ArrowUp");
    window.getSelection()!.setBaseAndExtent(t["Longer three"]!, 2, t.Why!, 1);
    const down = plain("ArrowDown");
    expect([up, down]).toEqual(["Above@1", "After@2"]);
  });
});
// An empty line draws a filler <br>, its only box: it is a line, and a focus on it moves on; the doc ends
// in one, where Shift+ArrowDown stays. Stubbed layout: the texts and fillers in order, a line 20px apart.
test("Shift+ArrowDown and Shift+ArrowUp stop on an empty line in a details' body and after it", async () => {
  handle?.destroy();
  root.replaceChildren();
  const D = pid("a", 0);
  handle = mount(root, doc(
    marker(pid("p", 0), "paragraph"), text(pid("p", 1), "Above"),
    marker(D, "details"), text(pid("a", 1), "Why"),
    marker(pid("a", 10), "paragraph", {}, D), text(pid("a", 11), "One"),
    marker(pid("a", 20), "paragraph", {}, D),
    marker(pid("a", 30), "paragraph", {}, D), text(pid("a", 31), "Three"),
    marker(pid("q", 0), "paragraph"),
  ));
  root.querySelector("details")!.open = true;
  const lines: Node[] = [];
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  for (let n = walk.nextNode(); n !== null; n = walk.nextNode()) if ((n.nodeType === Node.TEXT_NODE && n.textContent !== "") || n instanceof HTMLBRElement) lines.push(n);
  const rect = (n: Node, left: number) => ({ top: lines.indexOf(n) * 20, bottom: lines.indexOf(n) * 20 + 16, left, height: 16 });
  Object.defineProperty(Range.prototype, "getClientRects", { configurable: true, value(this: Range) { return lines.includes(this.startContainer) && !(this.startContainer instanceof HTMLBRElement) ? [rect(this.startContainer, this.collapsed ? 10 + 10 * this.startOffset : 10)] : []; } });
  Object.defineProperty(HTMLBRElement.prototype, "getClientRects", { configurable: true, value(this: HTMLBRElement) { return [rect(this, 10)]; } });
  Object.defineProperty(document, "caretPositionFromPoint", { configurable: true, value: (x: number, y: number) => {
    const n = lines[(y - 8) / 20]!;
    return n instanceof HTMLBRElement ? { offsetNode: n.parentElement, offset: 0 } : { offsetNode: n, offset: Math.min((n as Text).length, (x - 10) / 10) };
  } });
  const press = (k: string): string => {
    const e = new KeyboardEvent("keydown", { key: k, shiftKey: true, cancelable: true, bubbles: true });
    root.dispatchEvent(e);
    const s = window.getSelection()!;
    return `${s.focusNode!.textContent || s.focusNode!.nodeName}@${s.focusOffset}${e.defaultPrevented ? "" : " (browser's)"}`;
  };
  try {
    window.getSelection()!.collapse(lines[0]!, 1);
    const down = [press("ArrowDown"), press("ArrowDown"), press("ArrowDown"), press("ArrowDown"), press("ArrowDown"), press("ArrowDown")];
    const up = [press("ArrowUp"), press("ArrowUp"), press("ArrowUp")];
    expect({ down, up }).toEqual({ down: ["Why@1", "One@1", "P@0", "Three@1", "P@0", "P@0"], up: ["Three@1", "P@0", "One@1"] });
  } finally {
    delete (document as { caretPositionFromPoint?: unknown }).caretPositionFromPoint;
    delete (Range.prototype as { getClientRects?: unknown }).getClientRects;
    delete (HTMLBRElement.prototype as { getClientRects?: unknown }).getClientRects;
  }
});
// A figure's caption is an editable region of its own, inside the island's chrome: the step walks the
// whole editor from it, and passes over the read-only media slot (measured 2026-12-26: Chromium's
// focus in a caption or table cell jumped back to the details or onto the callout's label).
test("Shift+ArrowDown and Shift+ArrowUp pass over a figure's media and walk on from its caption", async () => {
  handle?.destroy();
  root.replaceChildren();
  const D = pid("a", 0);
  handle = mount(root, doc(
    marker(D, "details"), text(pid("a", 1), "Why"),
    marker(pid("a", 10), "paragraph", {}, D), text(pid("a", 11), "One"),
    marker(pid("g", 0), "paragraph"), figureIsland(pid("f", 0), doc(marker(pid("fm", 0), "paragraph"), text(pid("fm", 1), "image")), doc(marker(pid("fc", 0), "paragraph"), text(pid("fc", 1), "Cap"))),
    marker(pid("r", 0), "paragraph"), text(pid("r", 1), "Last"),
  ), { views: [...kit.views, figure], schema: testSchema });
  root.querySelector("details")!.open = true;
  const lines: Text[] = [];
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n !== null; n = walk.nextNode()) if (n.textContent !== "") lines.push(n as Text);
  const rect = (n: Node, left: number) => ({ top: lines.indexOf(n as Text) * 20, bottom: lines.indexOf(n as Text) * 20 + 16, left, height: 16 });
  Object.defineProperty(Range.prototype, "getClientRects", { configurable: true, value(this: Range) { return lines.includes(this.startContainer as Text) ? [rect(this.startContainer, this.collapsed ? 10 + 10 * this.startOffset : 10)] : []; } });
  Object.defineProperty(document, "caretPositionFromPoint", { configurable: true, value: (x: number, y: number) => { const n = lines[(y - 8) / 20]!; return { offsetNode: n, offset: Math.min(n.length, (x - 10) / 10) }; } });
  const press = (k: string): string => {
    const e = new KeyboardEvent("keydown", { key: k, shiftKey: true, cancelable: true, bubbles: true });
    root.dispatchEvent(e);
    const s = window.getSelection()!;
    return `${s.focusNode!.textContent}@${s.focusOffset}${e.defaultPrevented ? "" : " (browser's)"}`;
  };
  const at = (s: string) => lines.find((n) => n.textContent === s)!;
  try {
    window.getSelection()!.collapse(at("Why"), 1);
    const down = [press("ArrowDown"), press("ArrowDown"), press("ArrowDown")];
    window.getSelection()!.setBaseAndExtent(at("Why"), 1, at("Cap"), 1);
    const up = press("ArrowUp");
    // The lookup answering the media's text is no point to go to: the line's own text, at its end.
    Object.defineProperty(document, "caretPositionFromPoint", { configurable: true, value: () => ({ offsetNode: at("image"), offset: 1 }) });
    window.getSelection()!.setBaseAndExtent(at("Why"), 1, at("One"), 1);
    const chrome = press("ArrowDown");
    // A point between blocks, as Chromium's beside a summary's toggle, is the line's start when the
    // column is left of the line's text: Cap drawn from x 100.
    Object.defineProperty(document, "caretPositionFromPoint", { configurable: true, value: () => ({ offsetNode: root, offset: 1 }) });
    const base = Object.getOwnPropertyDescriptor(Range.prototype, "getClientRects")!.value as (this: Range) => DOMRect[];
    Object.defineProperty(Range.prototype, "getClientRects", { configurable: true, value(this: Range) { return base.call(this).map((r) => (this.startContainer === at("Cap") ? { ...r, left: 100 } : r)); } });
    window.getSelection()!.setBaseAndExtent(at("Why"), 1, at("One"), 1);
    const between = press("ArrowDown");
    expect({ down, up, chrome, between }).toEqual({ down: ["One@1", "Cap@1", "Last@1"], up: "One@1", chrome: "Cap@3", between: "Cap@0" });
  } finally {
    delete (document as { caretPositionFromPoint?: unknown }).caretPositionFromPoint;
    delete (Range.prototype as { getClientRects?: unknown }).getClientRects;
  }
});
// On the last line or the first, a selection over a details goes to that line's end or start.
test("Shift+ArrowDown on the last line and Shift+ArrowUp on the first, over a details, go to the line's end and start", async () => {
  await vertical(true, async (t, press) => {
    window.getSelection()!.setBaseAndExtent(t.Why!, 1, t.Last!, 2);
    const last = await press("ArrowDown");
    window.getSelection()!.setBaseAndExtent(t.Last!, 1, t.Above!, 3);
    const first = await press("ArrowUp");
    const e = new KeyboardEvent("keydown", { key: "ArrowDown", cancelable: true, bubbles: true });
    window.getSelection()!.setBaseAndExtent(t.Why!, 1, t.Last!, 2);
    root.dispatchEvent(e);
    const s = window.getSelection()!;
    const plain = `${s.focusNode!.textContent}@${s.focusOffset} ${s.isCollapsed} ${e.defaultPrevented}`;
    // "After" and "Last" drawn on one line, as a mark splits a line's text: its end is Last's.
    const base = Object.getOwnPropertyDescriptor(Range.prototype, "getClientRects")!.value as (this: Range) => DOMRect[];
    Object.defineProperty(Range.prototype, "getClientRects", { configurable: true, value(this: Range) {
      if (this.startContainer !== t.Last) return base.call(this);
      const r = document.createRange();
      r.setStart(t.After!, Math.min(this.startOffset, 5));
      if (!this.collapsed) r.setEnd(t.After!, 5);
      return base.call(r);
    } });
    window.getSelection()!.setBaseAndExtent(t.Why!, 1, t.After!, 2);
    const split = await press("ArrowDown");
    expect([last, first, plain, split]).toEqual(["Last@4", "Above@0", "Last@4 true true", "Last@4"]);
  });
});
// A focus between nodes, as Chromium's Shift+ArrowRight leaves at a summary's start, measures
// nothing: it is measured as the text beside it.
test("Shift+ArrowDown and Shift+ArrowUp from a focus between nodes go from the text beside it", async () => {
  await vertical(true, async (t, press) => {
    const summary = root.querySelector("summary")!;
    window.getSelection()!.setBaseAndExtent(t.Above!, 1, summary, 0);
    const start = await press("ArrowDown");
    const after = t.Two!.parentElement!;
    window.getSelection()!.setBaseAndExtent(t.Last!, 1, after, 1);
    const end = await press("ArrowUp");
    expect([start, end]).toEqual(["Longer one@0", "Longer one@3"]);
  });
});
test("Shift+ArrowDown from a focus before or after a summary's link goes from the link's first or last text", async () => {
  await vertical(true, async (_t, press) => {
    const summary = root.querySelector("summary")!;
    const drawn = [...summary.childNodes].map((c) => c.nodeName).join(" ");
    window.getSelection()!.setBaseAndExtent(root.querySelector("p")!.firstChild!, 1, summary, 0);
    const start = await press("ArrowDown");
    window.getSelection()!.setBaseAndExtent(root.querySelector("p")!.firstChild!, 1, summary, 1);
    const end = await press("ArrowDown");
    // The stub draws each text on its own line: "Wh", then "y", then "Longer one".
    expect([drawn, start, end]).toEqual(["A BUTTON", "y@0", "Longer one@1"]);
  }, true);
});

// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { applyOp, doc, marker, pid, text } from "@zettel/model";
import type { MountHandle } from "@zettel/view-dom";
import { addMark, mount } from "@zettel/test-islands/bound";
import { figureIsland } from "@zettel/test-islands";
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

const detailsEl = (scope: ParentNode = root): HTMLElement => scope.querySelector<HTMLElement>("[data-z-details]")!;
const summaryEl = (scope: ParentNode = root): HTMLElement => scope.querySelector<HTMLElement>("[data-z-details-summary]")!;
const toggleEl = (scope: ParentNode = root): HTMLButtonElement => scope.querySelector<HTMLButtonElement>("[data-z-details-toggle]")!;
const isOpen = (el: Element): boolean => el.hasAttribute("data-open");
const setOpenAttr = (el: Element, open: boolean): void => { el.toggleAttribute("data-open", open); };

beforeEach(() => {
  root = document.body.appendChild(document.createElement("div"));
  handle = mount(root, detailsDoc());
  setOpenAttr(detailsEl(), true);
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

test("typing in the summary reconciles around the sibling toggle: same toggle, same text node", () => {
  const summary = summaryEl();
  const toggle = toggleEl();
  const textBefore = summaryText(summary);
  caretInText(textBefore, "Why".length);
  beforeInput("insertText", "x");

  const summaryAfter = summaryEl();
  expect(summaryAfter.textContent).toBe("Whyx");
  expect(summaryAfter.nextElementSibling).toBe(toggle);
  expect(summaryText(summaryAfter)).toBe(textBefore);
});

test("beforeinput aimed at the toggle is left to the control", () => {
  const summary = summaryEl();
  caretInText(summaryText(summary), 1);
  const toggle = toggleEl();
  const before = handle!.getDoc();
  const event = new InputEvent("beforeinput", { inputType: "insertText", data: "x", cancelable: true, bubbles: true });
  toggle.dispatchEvent(event);

  expect(event.defaultPrevented).toBe(false);
  expect(handle!.getDoc()).toBe(before);
});

test("Cmd/Ctrl+B aimed at the toggle is left to the control", () => {
  const summary = summaryEl();
  caretInText(summaryText(summary), 1);
  const toggle = toggleEl();
  const before = handle!.getDoc();
  const event = new KeyboardEvent("keydown", { key: "b", metaKey: true, ctrlKey: true, cancelable: true, bubbles: true });
  toggle.dispatchEvent(event);

  expect(event.defaultPrevented).toBe(false);
  expect(handle!.getDoc()).toBe(before);
});

test("summary text edits without toggling; its explicit control toggles", () => {
  const details = detailsEl();
  const summary = summaryEl(details);
  const toggle = toggleEl(details);
  setOpenAttr(details, false);

  summary.click();
  expect(isOpen(details)).toBe(false);
  toggle.click();
  expect(isOpen(details)).toBe(true);
});

test("Enter in a details body creates a sibling paragraph inside it", () => {
  const second = root.querySelectorAll("[data-z-details] > p")[1]!;
  caretIn(second, second.textContent!.length);
  beforeInput("insertParagraph");
  beforeInput("insertText", "Three");

  expect([...root.querySelectorAll("[data-z-details] > p")].map((p) => p.textContent)).toEqual(["One", "Two", "Three"]);
  expect([...root.querySelectorAll(":scope > p")].map((p) => p.textContent)).toEqual(["After"]);
});

test("Backspace after details removes only the current block boundary", () => {
  const after = root.querySelector(":scope > p")!;
  caretIn(after, 0);
  const event = new KeyboardEvent("keydown", { key: "Backspace", cancelable: true, bubbles: true });
  root.dispatchEvent(event);

  expect(event.defaultPrevented).toBe(true);
  expect(root.querySelectorAll(":scope > p")).toHaveLength(0);
  expect([...root.querySelectorAll("[data-z-details] > p")].map((p) => p.textContent)).toEqual(["One", "TwoAfter"]);
  expect(window.getSelection()!.anchorNode).toBe(root.querySelectorAll("[data-z-details] > p")[1]!.firstChild);
  expect(window.getSelection()!.anchorOffset).toBe("Two".length);
});

test("Collapse selection can nest details inside details", () => {
  const children = root.querySelectorAll("[data-z-details] > p");
  const range = document.createRange();
  range.setStart(children[0]!.firstChild!, 0);
  range.setEnd(children[1]!.firstChild!, children[1]!.textContent!.length);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);

  handle!.run(wrapInDetails);

  const outer = detailsEl();
  const inner = outer.querySelector(":scope > [data-z-details]")!;
  expect(inner).not.toBeNull();
  expect([...inner.querySelectorAll(":scope > p")].map((p) => p.textContent)).toEqual(["One", "Two"]);
  expect(root.querySelectorAll(":scope > [data-z-details]")).toHaveLength(1);
});

// A selection a key runs over a closed details' hidden body opens it, so what a key would delete is
// in view; a drag across it opens once the mouse is released.
let openWhilePressed = false;
const closedWithRange = (by: "key" | "mouse", anchor: [Node, number], focus: [Node, number]): HTMLElement => {
  const details = detailsEl();
  setOpenAttr(details, false);
  root.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", shiftKey: true, bubbles: true }));
  if (by === "mouse") root.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  window.getSelection()!.setBaseAndExtent(...anchor, ...focus);
  document.dispatchEvent(new Event("selectionchange"));
  openWhilePressed = isOpen(details);
  if (by === "mouse") root.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  return details;
};
const textOf = (s: string): Text => {
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let t = walk.nextNode(); t !== null; t = walk.nextNode()) if (t.textContent === s) return t as Text;
  throw new Error(`no text ${s}`);
};
test("a range a key ran from a closed details' summary over its body to the line after opens it", () => {
  expect(isOpen(closedWithRange("key", [textOf("Why"), 3], [textOf("After"), 2]))).toBe(true);
});
test("a range a key ran from the line after back into a closed details' summary opens it", () => {
  expect(isOpen(closedWithRange("key", [textOf("After"), 0], [textOf("Why"), 1]))).toBe(true);
});
test("a range the mouse made over a closed details' body and out of it opens it once the mouse is released", () => {
  const down = isOpen(closedWithRange("mouse", [textOf("Why"), 3], [textOf("After"), 2]));
  expect([openWhilePressed, down]).toEqual([false, true]);
  const up = isOpen(closedWithRange("mouse", [textOf("After"), 2], [textOf("Why"), 1]));
  expect([openWhilePressed, up]).toEqual([false, true]);
});
test("the toggle closes and opens a details while a range covers it: its own press is not a drag", () => {
  const details = detailsEl();
  const toggle = toggleEl(details);
  window.getSelection()!.setBaseAndExtent(textOf("Why"), 0, textOf("After"), 2);
  const press = (): boolean => {
    for (const type of ["mousedown", "mouseup", "click"]) toggle.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true }));
    return isOpen(details);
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
  const [first, second] = [...root.querySelectorAll("[data-z-details]")];
  window.getSelection()!.setBaseAndExtent(textOf("xsum"), 1, textOf("End"), 1);
  const toggle = toggleEl(second!);
  for (const type of ["mousedown", "mouseup", "click"]) toggle.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true }));
  expect([isOpen(first!), isOpen(second!)]).toEqual([false, true]);
});
test("a range covering a closed details' body that no key or drag made keeps it closed", () => {
  const details = detailsEl();
  setOpenAttr(details, false);
  root.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  root.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  window.getSelection()!.setBaseAndExtent(textOf("Why"), 3, textOf("After"), 2);
  document.dispatchEvent(new Event("selectionchange"));
  expect(isOpen(details)).toBe(false);
});
test("a range the mouse made from a closed details' summary into its body, not out of it, keeps it closed", () => {
  expect(isOpen(closedWithRange("mouse", [textOf("Why"), 3], [textOf("One"), 0]))).toBe(false);
  expect(isOpen(closedWithRange("mouse", [textOf("Why"), 0], [textOf("Why"), 3]))).toBe(false);
});
test("a caret placed in a closed details' body opens it, after a key or the mouse", () => {
  expect(isOpen(closedWithRange("key", [textOf("One"), 1], [textOf("One"), 1]))).toBe(true);
  expect(isOpen(closedWithRange("mouse", [textOf("One"), 1], [textOf("One"), 1]))).toBe(true);
});
test("a range the mouse made anchored in a closed details' body opens it", () => {
  expect(isOpen(closedWithRange("mouse", [textOf("One"), 0], [textOf("Two"), 3]))).toBe(true);
});
test("a range inside a closed details' summary, or a caret after it, keeps it closed", () => {
  expect(isOpen(closedWithRange("key", [textOf("Why"), 0], [textOf("Why"), 3]))).toBe(false);
  expect(isOpen(closedWithRange("key", [textOf("After"), 1], [textOf("After"), 1]))).toBe(false);
});

test("deleting all of a summary's text leaves the caret before its filler, with the toggle as its next sibling", () => {
  const summary = summaryEl();
  const t = summaryText(summary);
  window.getSelection()!.setBaseAndExtent(t, 0, t, t.length);
  beforeInput("deleteContentBackward");
  const s = window.getSelection()!;
  const after = summaryEl();
  const at = after.childNodes[s.anchorOffset];
  expect([after.textContent, s.isCollapsed, s.anchorNode === after, s.anchorOffset, at?.nodeName, after.nextElementSibling === toggleEl()]).toEqual(["", true, true, 0, "BR", true]);
});

test("an emptied paragraph's caret stays at its start, before its filler", () => {
  const p = [...root.querySelectorAll("p")].at(-1)!;
  const t = p.firstChild as Text;
  window.getSelection()!.setBaseAndExtent(t, 0, t, t.length);
  beforeInput("deleteContentBackward");
  const s = window.getSelection()!;
  const after = [...root.querySelectorAll("p")].at(-1)!;
  expect([after.textContent, s.anchorNode === after, s.anchorOffset, after.childNodes[0]?.nodeName]).toEqual(["", true, 0, "BR"]);
});

test("a caret on the summary after its text types at the summary's end", () => {
  const summary = summaryEl();
  window.getSelection()!.setBaseAndExtent(summary, 1, summary, 1);
  beforeInput("insertText", "x");
  expect(summaryEl().textContent).toBe("Whyx");
});

test("a caret on the summary before or after its text types at its start or its end", () => {
  const out: string[] = [];
  for (const at of ["start", "end"] as const) {
    handle?.destroy();
    root.replaceChildren();
    handle = mount(root, detailsDoc());
    const summary = summaryEl();
    const offset = at === "start" ? 0 : summary.childNodes.length;
    window.getSelection()!.setBaseAndExtent(summary, offset, summary, offset);
    beforeInput("insertText", "x");
    out.push(summaryEl().textContent!);
  }
  expect(out).toEqual(["xWhy", "Whyx"]);
});

test("a caret on a summary with a bold run, by child index, types in the gap that index names", () => {
  const out: string[] = [];
  for (const offset of [1, 2]) {
    handle?.destroy();
    root.replaceChildren();
    const d = detailsDoc();
    handle = mount(root, applyOp(d, addMark(d, 2, 4, "bold", pid("m", 1), true)));
    const summary = summaryEl();
    window.getSelection()!.setBaseAndExtent(summary, offset, summary, offset);
    beforeInput("insertText", "x");
    out.push(`${[...summary.childNodes].map((n) => n.nodeName).join(",")} -> ${summaryEl().textContent}`);
  }
  expect(out).toEqual(["#text,STRONG -> Wxhy", "#text,STRONG -> Whyx"]);
});

test("Delete at a summary's end joins the body's first line, with or without a target range to the summary end", () => {
  const out: string[] = [];
  for (const aimed of [false, true]) {
    handle?.destroy();
    root.replaceChildren();
    handle = mount(root, detailsDoc());
    const summary = summaryEl();
    const t = summary.firstChild as Text;
    window.getSelection()!.collapse(t, t.length);
    const e = new InputEvent("beforeinput", { inputType: "deleteContentForward", cancelable: true, bubbles: true });
    if (aimed) Object.defineProperty(e, "getTargetRanges", { value: () => [{ startContainer: t, startOffset: t.length, endContainer: summary, endOffset: 1, collapsed: false }] });
    root.dispatchEvent(e);
    out.push(`${summaryEl().textContent} | ${[...root.querySelectorAll("[data-z-details] > p")].map((p) => p.textContent).join(",")}`);
  }
  expect(out).toEqual(["WhyOne | Two", "WhyOne | Two"]);
});

test("a collapsed target range for a line delete at the body's first line start deletes nothing", () => {
  const p = root.querySelector("[data-z-details] > p")!;
  const t = p.firstChild as Text;
  window.getSelection()!.collapse(t, 0);
  const e = new InputEvent("beforeinput", { inputType: "deleteSoftLineBackward", cancelable: true, bubbles: true });
  Object.defineProperty(e, "getTargetRanges", { value: () => [{ startContainer: t, startOffset: 0, endContainer: t, endOffset: 0, collapsed: true }] });
  root.dispatchEvent(e);
  expect(`${summaryEl().textContent} | ${[...root.querySelectorAll("[data-z-details] > p")].map((q) => q.textContent).join(",")}`).toBe("Why | One,Two");
});

const key = (k: string, shift = false, alt = false): KeyboardEvent => {
  const e = new KeyboardEvent("keydown", { key: k, shiftKey: shift, altKey: alt, cancelable: true, bubbles: true });
  root.dispatchEvent(e);
  return e;
};
const caretAt = (): string => {
  const s = window.getSelection()!;
  const block = (s.anchorNode instanceof Element ? s.anchorNode : s.anchorNode!.parentElement)!.closest("[data-z-details-summary], p")!;
  const label = block.hasAttribute("data-z-details-summary") ? "SUMMARY" : block.tagName;
  return `${label}:${block.textContent}@${handle!.selectionOffsets()!.from}`;
};
test("ArrowRight at the summary's end goes to the body's first line start, and ArrowLeft there comes back", () => {
  const summary = summaryEl();
  const t = summary.firstChild as Text;
  window.getSelection()!.collapse(t, t.length);
  const out = [`${key("ArrowRight").defaultPrevented}`, caretAt()];
  out.push(`${key("ArrowLeft").defaultPrevented}`, caretAt());
  expect(out).toEqual(["true", "P:One@5", "true", "SUMMARY:Why@4"]);
});
test("the arrows are left to the browser mid-summary, mid-line and at the second body line, with Alt, and from a details with no body", () => {
  const out: boolean[] = [];
  const summary = summaryEl();
  window.getSelection()!.collapse(summary.firstChild!, 1);
  out.push(key("ArrowRight").defaultPrevented);
  window.getSelection()!.collapse(summary.firstChild!, 3);
  out.push(!root.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", altKey: true, cancelable: true, bubbles: true })));
  window.getSelection()!.collapse(root.querySelectorAll("[data-z-details] > p")[0]!.firstChild!, 1);
  out.push(key("ArrowLeft").defaultPrevented);
  window.getSelection()!.collapse(root.querySelectorAll("[data-z-details] > p")[1]!.firstChild!, 0);
  out.push(key("ArrowLeft").defaultPrevented);
  handle?.destroy();
  root.replaceChildren();
  handle = mount(root, doc(marker(pid("a", 0), "details"), text(pid("a", 1), "Why"), marker(pid("a", 30), "paragraph"), text(pid("a", 31), "After")));
  const t = summaryEl().firstChild as Text;
  window.getSelection()!.collapse(t, t.length);
  out.push(key("ArrowRight").defaultPrevented, isOpen(detailsEl()));
  expect(out).toEqual([false, false, false, false, false, false]);
});
test("ArrowRight or Shift+ArrowRight at a closed summary's end opens the details; mid-summary or with Alt it stays closed", () => {
  const details = detailsEl();
  const t = summaryEl().firstChild as Text;
  const out: boolean[] = [];
  for (const [at, mods] of [[1, {}], [t.length, { altKey: true }], [t.length, { shiftKey: true }], [t.length, {}]] as const) {
    setOpenAttr(details, false);
    window.getSelection()!.collapse(summaryEl().firstChild!, at);
    root.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", ...mods, cancelable: true, bubbles: true }));
    out.push(isOpen(details));
  }
  expect(out).toEqual([false, false, true, true]);
});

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
    const w = summaryEl().firstChild as Text;
    window.getSelection()!.collapse(w, w.length);
    const prevented = key("ArrowRight").defaultPrevented;
    out.push(`${prevented} ${isOpen(detailsEl())} @${handle.selectionOffsets()!.from}`);
    out.push(`${key("ArrowLeft").defaultPrevented} @${handle.selectionOffsets()!.from}`);
  }
  expect(out).toEqual(["true true @6", "true @4", "true true @6", "true @4"]);
});

test("over a list whose first item holds a sub-list, ArrowRight goes to that item's start, not the sub-list's", () => {
  const D = pid("a", 0), L = pid("l", 0), I = pid("i", 0), M = pid("m", 0);
  handle?.destroy();
  root.replaceChildren();
  handle = mount(root, doc(marker(D, "details"), text(pid("a", 1), "Why"), marker(L, "list", {}, D), marker(I, "list-item", {}, L), text(pid("i", 1), "Item"), marker(M, "list", {}, I), marker(pid("j", 0), "list-item", {}, M), text(pid("j", 1), "Sub")));
  const w = summaryEl().firstChild as Text;
  window.getSelection()!.collapse(w, w.length);
  key("ArrowRight");
  expect(handle.selectionOffsets()).toEqual({ from: 6, to: 6 });
});

test("a range to the closed summary's end, or a composing ArrowRight, leaves it closed; clicking the toggle updates aria-expanded", () => {
  const details = detailsEl();
  const t = summaryEl().firstChild as Text;
  setOpenAttr(details, false);
  window.getSelection()!.setBaseAndExtent(t, t.length, t, 0);
  key("ArrowRight");
  const ranged = isOpen(details);
  window.getSelection()!.collapse(t, t.length);
  root.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", isComposing: true, cancelable: true, bubbles: true }));
  const composing = isOpen(details);
  toggleEl(details).click();
  expect([ranged, composing, toggleEl(details).getAttribute("aria-expanded")]).toEqual([false, false, "true"]);
});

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
    const w = summaryEl().firstChild as Text;
    window.getSelection()!.collapse(w, w.length);
    key("ArrowRight");
    out.push(`@${handle.selectionOffsets()!.from}`);
    key("ArrowLeft");
    out.push(`@${handle.selectionOffsets()!.from}`);
  }
  expect(out).toEqual(["@6", "@4", "@5", "@4", "@5", "@4", "@5", "@4"]);
});

test("Delete at a closed summary's end with WebKit's range past the body joins the body's first line, as when open", () => {
  const details = detailsEl();
  setOpenAttr(details, false);
  const t = summaryEl().firstChild as Text;
  window.getSelection()!.collapse(t, t.length);
  const after = [...root.querySelectorAll("p")].at(-1)!;
  const e = new InputEvent("beforeinput", { inputType: "deleteContentForward", cancelable: true, bubbles: true });
  Object.defineProperty(e, "getTargetRanges", { value: () => [{ startContainer: t, startOffset: t.length, endContainer: after, endOffset: 0, collapsed: false }] });
  root.dispatchEvent(e);
  expect(`${summaryEl().textContent} | ${[...root.querySelectorAll("[data-z-details] > p")].map((p) => p.textContent).join(",")} | ${after.textContent}`).toBe("WhyOne | Two | After");
});

test("Delete at a summary's end before an empty quote pulls its first line up; at a paragraph's end the browser's range decides", () => {
  const D = pid("a", 0), Q = pid("q", 0);
  handle?.destroy();
  root.replaceChildren();
  handle = mount(root, doc(marker(D, "details"), text(pid("a", 1), "Why"), marker(Q, "blockquote", {}, D), marker(pid("q", 10), "paragraph", {}, Q), text(pid("q", 11), "Quoted"), marker(pid("q", 20), "paragraph", {}, Q), text(pid("q", 21), "More")));
  const w = summaryEl().firstChild as Text;
  window.getSelection()!.collapse(w, w.length);
  root.dispatchEvent(new InputEvent("beforeinput", { inputType: "deleteContentForward", cancelable: true, bubbles: true }));
  const quote = root.querySelector("blockquote")!;
  const pulled = `${summaryEl().textContent} | ${quote.firstChild!.textContent} | ${quote.querySelectorAll("p").length}`;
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

test("a forward word or line delete at a closed summary's end with WebKit's range joins the body's first line", () => {
  const out: string[] = [];
  for (const inputType of ["deleteWordForward", "deleteSoftLineForward", "deleteHardLineForward"]) {
    handle?.destroy();
    root.replaceChildren();
    handle = mount(root, detailsDoc());
    const t = summaryEl().firstChild as Text;
    window.getSelection()!.collapse(t, t.length);
    const after = [...root.querySelectorAll("p")].at(-1)!;
    const e = new InputEvent("beforeinput", { inputType, cancelable: true, bubbles: true });
    Object.defineProperty(e, "getTargetRanges", { value: () => [{ startContainer: t, startOffset: t.length, endContainer: after, endOffset: 0, collapsed: false }] });
    root.dispatchEvent(e);
    out.push(`${summaryEl().textContent} | ${[...root.querySelectorAll("p")].map((p) => p.textContent).join(",")}`);
  }
  expect(out).toEqual(Array(3).fill("WhyOne | Two,After"));
});

test("a backward word or line delete just after a closed details with the range from its summary joins the line onto the body's last", () => {
  const out: string[] = [];
  for (const inputType of ["deleteWordBackward", "deleteSoftLineBackward", "deleteHardLineBackward"]) {
    handle?.destroy();
    root.replaceChildren();
    handle = mount(root, detailsDoc());
    setOpenAttr(detailsEl(), false);
    const s = summaryEl().firstChild as Text;
    const a = [...root.querySelectorAll("p")].at(-1)!.firstChild as Text;
    window.getSelection()!.collapse(a, 0);
    const e = new InputEvent("beforeinput", { inputType, cancelable: true, bubbles: true });
    Object.defineProperty(e, "getTargetRanges", { value: () => [{ startContainer: s, startOffset: s.length, endContainer: a, endOffset: 0, collapsed: false }] });
    root.dispatchEvent(e);
    out.push(`${summaryEl().textContent} | ${[...root.querySelectorAll("p")].map((p) => p.textContent).join(",")}`);
  }
  expect(out).toEqual(Array(3).fill("Why | One,TwoAfter"));
});

test("a keyless delete across a closed details' edge changes nothing, as the keys do", () => {
  const d = () => doc(marker(pid("p", 0), "paragraph"), text(pid("p", 1), "Before"), marker(pid("a", 0), "details"), text(pid("a", 1), "Why"), marker(pid("b", 0), "paragraph", {}, pid("a", 0)), text(pid("b", 1), "One"));
  const out: string[] = [];
  for (const inputType of ["deleteContentForward", "deleteWordForward", "deleteSoftLineForward", "deleteHardLineForward", "deleteContentBackward", "deleteWordBackward", "deleteSoftLineBackward", "deleteHardLineBackward"]) {
    handle?.destroy();
    root.replaceChildren();
    handle = mount(root, d());
    setOpenAttr(detailsEl(), false);
    const before = root.querySelector("p")!.firstChild as Text;
    const why = summaryEl().firstChild as Text;
    if (inputType.endsWith("Forward")) window.getSelection()!.collapse(before, before.length);
    else window.getSelection()!.collapse(why, 0);
    const e = new InputEvent("beforeinput", { inputType, cancelable: true, bubbles: true });
    Object.defineProperty(e, "getTargetRanges", { value: () => [{ startContainer: before, startOffset: before.length, endContainer: why, endOffset: 0, collapsed: false }] });
    root.dispatchEvent(e);
    out.push(`${root.querySelector("p")!.textContent} | ${summaryEl().textContent}`);
  }
  expect(out).toEqual(Array(8).fill("Before | Why"));
});

test("a keyless Delete at the end of a line before a details with an empty summary changes nothing, as the key does", () => {
  handle?.destroy();
  root.replaceChildren();
  handle = mount(root, doc(marker(pid("p", 0), "paragraph"), text(pid("p", 1), "Before"), marker(pid("a", 0), "details"), marker(pid("b", 0), "paragraph", {}, pid("a", 0)), text(pid("b", 1), "One")));
  const before = root.querySelector("p")!.firstChild as Text;
  window.getSelection()!.collapse(before, before.length);
  root.dispatchEvent(new InputEvent("beforeinput", { inputType: "deleteContentForward", cancelable: true, bubbles: true }));
  expect([...root.querySelectorAll("p, [data-z-details-summary]")].map((n) => `${n.hasAttribute("data-z-details-summary") ? "SUMMARY" : n.tagName}:${n.textContent}`)).toEqual(["P:Before", "SUMMARY:", "P:One"]);
});

test("A press on the details toggle takes no focus, and its click still opens the details", () => {
  const details = detailsEl();
  setOpenAttr(details, false);
  const toggle = toggleEl();
  const press = new MouseEvent("mousedown", { cancelable: true, bubbles: true });
  toggle.dispatchEvent(press);
  toggle.click();
  expect([press.defaultPrevented, isOpen(details)]).toEqual([true, true]);
});

test("Shutting a details by its toggle moves a selection touching its body to the summary's end; one in the summary stays", () => {
  const why = summaryEl().firstChild as Text;
  const one = root.querySelector("[data-z-details] > p")!.firstChild as Text;
  const toggle = toggleEl();
  const shut = (anchor: [Text, number], focus: [Text, number] = anchor, open = true): string => {
    setOpenAttr(detailsEl(), open);
    window.getSelection()!.setBaseAndExtent(...anchor, ...focus);
    toggle.click();
    const s = window.getSelection()!;
    return `${s.anchorNode!.textContent}@${s.anchorOffset}${s.isCollapsed ? "" : `-${s.focusNode!.textContent}@${s.focusOffset}`}`;
  };
  expect([shut([one, 2]), shut([one, 1], [why, 1]), shut([why, 1], [one, 1]), shut([why, 1]), shut([why, 0], [why, 2]), shut([one, 2], [one, 2], false)])
    .toEqual(["Why@3", "Why@3", "Why@3", "Why@1", "Why@0-Why@2", "One@2"]);
});

test("Shift+ArrowRight at the summary's end extends to the body's first line start, and Shift+ArrowLeft there extends back", () => {
  const why = summaryEl().firstChild as Text;
  const one = root.querySelector("[data-z-details] > p")!.firstChild as Text;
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
  expect(out).toEqual(['true {"from":4,"to":5}', 'true {"from":2,"to":5}', 'true {"from":4,"to":5,"backward":true}', 'true {"from":4,"to":7,"backward":true}', "false", "false"]);
});

test("Shift+ArrowRight with a range whose focus is a closed summary's end opens the details; one whose focus is mid-summary does not", () => {
  const details = detailsEl();
  const t = summaryEl().firstChild as Text;
  const out: boolean[] = [];
  for (const [anchor, focus] of [[t.length, 1], [1, t.length]] as const) {
    setOpenAttr(details, false);
    window.getSelection()!.setBaseAndExtent(t, anchor, t, focus);
    key("ArrowRight", true);
    out.push(isOpen(details));
  }
  expect(out).toEqual([false, true]);
});

test("plain ArrowRight or ArrowLeft with a range at the seam is left to the browser, which collapses it", () => {
  const why = summaryEl().firstChild as Text;
  const one = root.querySelector("[data-z-details] > p")!.firstChild as Text;
  window.getSelection()!.setBaseAndExtent(why, 1, why, why.length);
  const out = [key("ArrowRight").defaultPrevented];
  window.getSelection()!.setBaseAndExtent(one, 2, one, 0);
  out.push(key("ArrowLeft").defaultPrevented);
  expect(out).toEqual([false, false]);
});

test("Shift back across the seam returns the selection to a caret: from the summary's end and from the body's start", () => {
  const why = summaryEl().firstChild as Text;
  const one = root.querySelector("[data-z-details] > p")!.firstChild as Text;
  window.getSelection()!.setBaseAndExtent(why, why.length, one, 0);
  const out = [`${key("ArrowLeft", true).defaultPrevented} ${JSON.stringify(handle!.selectionOffsets())}`];
  window.getSelection()!.setBaseAndExtent(one, 0, why, why.length);
  out.push(`${key("ArrowRight", true).defaultPrevented} ${JSON.stringify(handle!.selectionOffsets())}`);
  expect(out).toEqual(['true {"from":4,"to":4}', 'true {"from":5,"to":5}']);
});

test("document-level details listeners detach once the last editable details is disconnected", () => {
  handle!.destroy();
  handle = undefined;
  root.remove();
  const removeSpy = vi.spyOn(document, "removeEventListener");
  try {
    // Trigger one document event so disconnected entries are pruned and all 4 details listeners detach.
    document.dispatchEvent(new Event("selectionchange"));
    const removed = removeSpy.mock.calls.map(([type]) => type).sort();
    expect(removed).toEqual(["keydown", "mousedown", "mouseup", "selectionchange"]);
  } finally {
    removeSpy.mockRestore();
  }
});

test("copying and pasting an editable details block's DOM HTML round-trips back to a details block", () => {
  const copiedHtml = detailsEl().outerHTML;
  handle!.destroy();
  root.replaceChildren();
  handle = mount(root, doc(marker(pid("p", 0), "paragraph")));
  const p = root.querySelector("p")!;
  window.getSelection()!.collapse(p, 0);
  const paste = new InputEvent("beforeinput", { inputType: "insertFromPaste", bubbles: true, cancelable: true });
  Object.defineProperty(paste, "dataTransfer", {
    value: {
      getData: (type: string) => type === "text/html" ? copiedHtml : "Why\nOne\nTwo",
    },
  });
  root.dispatchEvent(paste);

  expect(root.querySelectorAll("[data-z-details]")).toHaveLength(1);
  expect(summaryEl().textContent).toBe("Why");
  expect([...root.querySelectorAll("[data-z-details] > p")].map((el) => el.textContent)).toEqual(["One", "Two"]);
});

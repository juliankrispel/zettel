// @vitest-environment jsdom
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, pid, apply, tx } from "@zettel/model";
import type { MountHandle } from "./mount.js";
import { addMark, mount } from "@zettel/test-islands/bound";

// LIST EDGE CASES. Each test is one defect the browser matrix found (Chromium and WebKit both);
// the model-side half is pinned here, the real clipboard and keyboard half in a host's e2e suite.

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

const firePaste = (plain: string, html = ""): void => {
  const event = new InputEvent("beforeinput", { inputType: "insertFromPaste", cancelable: true, bubbles: true });
  Object.defineProperty(event, "dataTransfer", {
    value: { getData: (type: string) => type === "text/plain" ? plain : type === "text/html" ? html : "" },
  });
  root.dispatchEvent(event);
};

const caretAt = (el: Element, offset: number): void => {
  const range = document.createRange();
  if (el.firstChild) range.setStart(el.firstChild, offset); else range.setStart(el, 0);
  range.collapse(true);
  const sel = getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
};

/** Collapsed caret `offset` characters into the text node holding `word`. */
const caretInText = (word: string, offset: number): void => {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.textContent === word) {
      const range = document.createRange();
      range.setStart(n, offset);
      range.collapse(true);
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(range);
      return;
    }
  }
  throw new Error(`no text node "${word}"`);
};

/** apple / banana / cherry, as one bullet list. */
const fruitList = () => doc(
  marker(pid("a", 0), "list"),
  marker(pid("a", 1), "list-item", {}, pid("a", 0)), text(pid("a", 2), "apple"),
  marker(pid("a", 10), "list-item", {}, pid("a", 0)), text(pid("a", 11), "banana"),
  marker(pid("a", 20), "list-item", {}, pid("a", 0)), text(pid("a", 21), "cherry"),
);

const outline = (): string[] => [...root.querySelectorAll("li, p")].map((el) => {
  const depth = (() => { let d = 0; for (let p = el.parentElement; p && p !== root; p = p.parentElement) if (p.tagName === "UL" || p.tagName === "OL") d++; return d; })();
  const own = [...el.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE || !(n instanceof HTMLElement && /^(UL|OL)$/.test(n.tagName))).map((n) => n.textContent).join("");
  return `${"  ".repeat(Math.max(0, depth - 1))}${el.tagName === "LI" ? "- " : ""}${own}`;
});

test("an HTML list whose items wrap their text in <p> keeps every word", () => {
  handle = mount(root, fruitList());
  caretAt(root.querySelectorAll("li")[2]!, 6);
  firePaste("red\ngreen", "<ul><li><p>red</p></li><li><p>green</p></li></ul>");
  // The first pasted item joins the caret's item, as the first line of a plain paste does.
  expect(outline()).toEqual(["- apple", "- banana", "- cherryred", "- green"]);
});

test("a Google Docs list (inline wrapper, li > p > span) pastes as plain bullets", () => {
  handle = mount(root, doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "Intro")));
  caretAt(root.querySelector("p")!, 5);
  firePaste("red\ngreen",
    '<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-x"><ul style="margin-top:0"><li dir="ltr" style="list-style-type:disc;"><p dir="ltr" role="presentation"><span style="font-size:11pt;font-weight:400;">red</span></p></li><li dir="ltr"><p dir="ltr" role="presentation"><span style="font-size:11pt;font-weight:400;">green</span></p></li></ul></b>');
  expect(outline()).toEqual(["Intro", "- red", "- green"]);
  expect(root.querySelector("b, strong")).toBeNull();
});

test("an HTML list pasted at the end of a middle item lands there, not after the whole list", () => {
  handle = mount(root, fruitList());
  caretAt(root.querySelectorAll("li")[1]!, 6);
  firePaste("red\ngreen", "<ul><li>red</li><li>green</li></ul>");
  const items = outline();
  expect(items.indexOf("- cherry")).toBe(items.length - 1);
  expect(items.join("|")).toMatch(/banana.*red.*green.*cherry/);
});

test("HTML paragraphs pasted into a middle item become items there", () => {
  handle = mount(root, fruitList());
  caretAt(root.querySelectorAll("li")[1]!, 6);
  firePaste("one\ntwo", "<p>one</p><p>two</p>");
  expect(outline()).toEqual(["- apple", "- bananaone", "- two", "- cherry"]);
});

const fireEnter = (): void => {
  root.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertParagraph", cancelable: true, bubbles: true }));
};
const typeText = (data: string): void => {
  root.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data, cancelable: true, bubbles: true }));
};

test("Enter on an empty item in the MIDDLE of a list splits the list around a paragraph", () => {
  handle = mount(root, fruitList());
  caretAt(root.querySelectorAll("li")[0]!, 5);
  fireEnter();
  fireEnter();
  typeText("mid");
  expect(outline()).toEqual(["- apple", "mid", "- banana", "- cherry"]);
  expect(root.querySelectorAll("ul")).toHaveLength(2);
});

test("splitting a NUMBERED list keeps the second half numbered", () => {
  handle = mount(root, doc(
    marker(pid("a", 0), "ordered-list"),
    marker(pid("a", 1), "list-item", {}, pid("a", 0)), text(pid("a", 2), "apple"),
    marker(pid("a", 10), "list-item", {}, pid("a", 0)), text(pid("a", 11), "banana"),
  ));
  caretAt(root.querySelectorAll("li")[0]!, 5);
  fireEnter();
  fireEnter();
  expect([...root.children].map((el) => el.tagName)).toEqual(["OL", "P", "OL"]);
});

test("Enter on an empty NESTED item moves it out one level, in place", () => {
  handle = mount(root, doc(
    marker(pid("a", 0), "list"),
    marker(pid("a", 1), "list-item", {}, pid("a", 0)), text(pid("a", 2), "banana"),
    marker(pid("a", 10), "list", {}, pid("a", 1)),
    marker(pid("a", 11), "list-item", {}, pid("a", 10)), text(pid("a", 12), "berry"),
    marker(pid("a", 20), "list-item", {}, pid("a", 0)), text(pid("a", 21), "cherry"),
  ));
  caretInText("berry", 5);
  fireEnter();
  fireEnter();
  typeText("out");
  expect(outline()).toEqual(["- banana", "  - berry", "- out", "- cherry"]);
});

const todoList = () => doc(
  marker(pid("a", 0), "list"),
  marker(pid("a", 1), "list-item", {}, pid("a", 0)), text(pid("a", 2), "apple"),
  marker(pid("a", 10), "list-item", {}, pid("a", 0)), text(pid("a", 11), "banana"),
);
const boxes = (): (boolean | null)[] => [...root.querySelectorAll("li")].map((li) => {
  const box = li.querySelector(":scope > input[type=checkbox], :scope > [role=checkbox]");
  return box === null ? null : ((box as HTMLInputElement).checked || box.getAttribute("aria-checked") === "true");
});

test("several lines pasted into a todo become unchecked todos", () => {
  // apple is checked, banana is not: the pasted lines take a fresh, unchecked box either way.
  let d = todoList();
  d = apply(d, tx({ origin: "fixture", peer: "m" },
    addMark(d, 1, 2, "checked", pid("m", 0), true),
    addMark(d, 7, 8, "checked", pid("m", 1), false)));
  handle = mount(root, d);
  expect(boxes()).toEqual([true, false]);
  caretInText("apple", 5);
  firePaste("one\ntwo");
  expect(outline()).toEqual(["- appleone", "- two", "- banana"]);
  expect(boxes()).toEqual([true, false, false]);
});

test("pasted lines into a list drop their leading indentation", () => {
  handle = mount(root, fruitList());
  caretInText("cherry", 6);
  firePaste("one\n\ttwo\n    three");
  expect(outline()).toEqual(["- apple", "- banana", "- cherryone", "- two", "- three"]);
});

test("copied todos keep their state even when the copy began inside an item's text", () => {
  // Pasted into a fresh EMPTY item (after Enter), which the paste replaces -- so every copied
  // item is minted with its own state rather than joining the caret's item.
  handle = mount(root, doc(
    marker(pid("a", 0), "list"),
    marker(pid("a", 1), "list-item", {}, pid("a", 0)), text(pid("a", 2), "cherry"),
    marker(pid("a", 10), "list-item", {}, pid("a", 0)),
  ));
  caretAt(root.querySelectorAll("li")[1]!, 0);
  // What a browser serializes for a selection from inside "apple" to the end of "banana": the
  // <li>s with their attributes, apple's box left out (the selection began after it).
  firePaste("apple\nbanana",
    '<ul><li class="z-task-list-item" data-z-checked="false">apple</li><li class="z-task-list-item" data-z-checked="true"><input type="checkbox" checked>banana</li></ul>');
  expect(outline()).toEqual(["- cherry", "- apple", "- banana"]);
  expect(boxes()).toEqual([null, false, true]);
});

test("a rendered todo writes its state where a copy can see it", () => {
  let d = todoList();
  d = apply(d, tx({ origin: "fixture", peer: "m" }, addMark(d, 1, 2, "checked", pid("m", 0), true)));
  handle = mount(root, d);
  const li = root.querySelector("li")!;
  expect(li.getAttribute("data-z-checked")).toBe("true");
  expect(li.querySelector("input")!.hasAttribute("checked")).toBe(true);
});

test("Chromium's shape: HTML on the paste event, text only on beforeinput -- the HTML is used", () => {
  handle = mount(root, doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "Intro")));
  caretAt(root.querySelector("p")!, 5);
  const paste = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(paste, "clipboardData", {
    value: { getData: (type: string) => type === "text/html" ? "<ul><li>red</li><li>green</li></ul>" : type === "text/plain" ? "red\ngreen" : "" },
  });
  root.dispatchEvent(paste);
  firePaste("red\ngreen", "");
  expect(outline()).toEqual(["Intro", "- red", "- green"]);
});

test("a Google Docs nested list (sub-list beside the items, not inside one) keeps its nested items", () => {
  handle = mount(root, doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "Intro")));
  caretAt(root.querySelector("p")!, 5);
  firePaste("red\nrose\ngreen",
    '<b id="docs-internal-guid-y" style="font-weight:normal"><ul><li><p><span>red</span></p></li><ul><li><p><span>rose</span></p></li></ul><li><p><span>green</span></p></li></ul></b>');
  expect(outline()).toEqual(["Intro", "- red", "  - rose", "- green"]);
});

test("Chromium's shape: a plain Enter reported as insertLineBreak is still a paragraph break", () => {
  handle = mount(root, fruitList());
  caretInText("apple", 5);
  root.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  root.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertLineBreak", cancelable: true, bubbles: true }));
  typeText("x");
  expect(outline()).toEqual(["- apple", "- x", "- banana", "- cherry"]);
});

test("Shift+Enter (insertLineBreak with Shift held) is still refused in a list item", () => {
  handle = mount(root, fruitList());
  caretInText("apple", 5);
  root.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true, cancelable: true }));
  root.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertLineBreak", cancelable: true, bubbles: true }));
  expect(outline()).toEqual(["- apple", "- banana", "- cherry"]);
});

// Playwright's WebKit reports Shift+Enter as insertParagraph, even in a bare contenteditable
// (measured 2026-12-21; real Safari unmeasured): the keydown just before says it was Shift+Enter.
test.fails("WebKit's shape: Shift+Enter reported as insertParagraph is still refused in a list item", () => {
  handle = mount(root, fruitList());
  caretInText("apple", 5);
  root.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true, cancelable: true }));
  root.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertParagraph", cancelable: true, bubbles: true }));
  expect(outline()).toEqual(["- apple", "- banana", "- cherry"]);
});

test("a rich paste with a line break (<br>) makes items, never a newline inside one", () => {
  handle = mount(root, fruitList());
  caretInText("banana", 6);
  firePaste("one\ntwo", "one<br><b>two</b>");
  expect(outline()).toEqual(["- apple", "- bananaone", "- two", "- cherry"]);
  expect(root.querySelector("li:nth-child(3) b, li:nth-child(3) strong")?.textContent).toBe("two");
});

test("a <br> inside a pasted paragraph splits it into paragraphs", () => {
  handle = mount(root, doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "Intro")));
  caretAt(root.querySelector("p")!, 5);
  firePaste("one\ntwo", "<p>one<br>two</p>");
  expect(outline().filter((l) => l !== "")).toEqual(["Intro", "one", "two"]);
});

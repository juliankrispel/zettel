// @vitest-environment jsdom
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, pid, materialize } from "@zettel/model";
import { registerFigureIsland } from "@zettel/island-figure";
import { mount, type MountHandle } from "./mount.js";

// Paste, as a CONTROLLED edit. Before this file, `insertFromPaste` was not in
// intentOf's matrix: onInput hit its `default: return null` arm, counted a bail,
// and did NOT preventDefault -- so the browser pasted straight into the
// contenteditable, the model never learned about it, and the next reconcile wiped
// it. The tests below are the model-side half of the loop (jsdom can construct a
// beforeinput and a Selection, so the range/intent/splice path is fully exercised
// here); the half jsdom CANNOT reach -- that a real Cmd+V produces this event at
// all, with the clipboard text on `dataTransfer` -- is proven against real
// Chromium in ../e2e/paste.e2e.ts.
//
// The multi-line rule these tests pin: a pasted "\n" does exactly what pressing
// Enter there would do -- it starts a new block of the CURRENT block's kind (a
// list-item inside a list, a paragraph anywhere else), never a literal newline
// character inside a text run.

const paraDoc = () =>
  doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "hello"));

const emptyParaDoc = () => doc(marker(pid("a", 0), "paragraph"));
const ASSET = `assets/${"a".repeat(64)}.png`;

const listDoc = () =>
  doc(
    marker(pid("a", 0), "list"),
    marker(pid("a", 1), "list-item", {}, pid("a", 0)),
    text(pid("a", 2), "aaa"),
  );

const detailsDoc = () =>
  doc(
    marker(pid("a", 0), "details"),
    text(pid("a", 1), "Details"),
    marker(pid("a", 20), "paragraph", {}, pid("a", 0)),
    text(pid("a", 21), "inside"),
  );

let root: HTMLElement;
let handle: MountHandle | undefined;

beforeEach(() => {
  registerFigureIsland();
  root = document.createElement("div");
  document.body.appendChild(root);
});

afterEach(() => {
  handle?.destroy();
  handle = undefined;
  root.remove();
});

// A beforeinput carrying clipboard text the way a real browser carries it: on
// `dataTransfer`, with `data` null. jsdom's DataTransfer is not constructible and
// its InputEvent init would reject a plain object, so the property is defined onto
// the constructed event -- the read at the call site (`e.dataTransfer.getData`) is
// identical either way.
const firePaste = (clipboard: string, host: HTMLElement = root): void => {
  const event = new InputEvent("beforeinput", { inputType: "insertFromPaste", cancelable: true, bubbles: true });
  Object.defineProperty(event, "dataTransfer", {
    value: { getData: (type: string) => (type === "text/plain" ? clipboard : "") },
  });
  host.dispatchEvent(event);
};

const fireCut = (): void => {
  root.dispatchEvent(new InputEvent("beforeinput", { inputType: "deleteByCut", cancelable: true, bubbles: true }));
};

// Collapsed caret at `charOffset` inside the `index`-th text-bearing element.
const caretIn = (selector: string, index: number, charOffset: number): void => {
  const el = root.querySelectorAll(selector)[index] as HTMLElement;
  const range = document.createRange();
  range.setStart(el.firstChild!, charOffset);
  range.collapse(true);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
};

const selectIn = (selector: string, index: number, from: number, to: number): void => {
  const el = root.querySelectorAll(selector)[index] as HTMLElement;
  const range = document.createRange();
  range.setStart(el.firstChild!, from);
  range.setEnd(el.firstChild!, to);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
};

const caretInEmpty = (selector: string): void => {
  const range = document.createRange();
  range.setStart(root.querySelector(selector)!, 0);
  range.collapse(true);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
};

test("single-line paste at a caret lands in the model and the DOM, and is not an escape", () => {
  handle = mount(root, paraDoc());
  caretIn("p", 0, 5);
  firePaste(" world");

  expect(materialize(handle.getDoc())).toBe(" hello world");
  expect(root.querySelector("p")!.textContent).toBe("hello world");
  // The whole point: the event was intercepted, so nothing slipped past us.
  expect(handle.escapes()).toBe(0);
  expect(handle.bailed()).toBe(0);
});

test("paste over a selection replaces it", () => {
  handle = mount(root, paraDoc());
  selectIn("p", 0, 0, 4); // "hell"
  firePaste("y");

  expect(materialize(handle.getDoc())).toBe(" yo");
  expect(handle.escapes()).toBe(0);
});

test("inline Markdown paste keeps the current block and applies its marks", () => {
  handle = mount(root, paraDoc());
  caretIn("p", 0, 5);
  firePaste(" **bold** and *italic*");

  expect(root.querySelector("p")!.textContent).toBe("hello bold and italic");
  expect(root.querySelector("strong")!.textContent).toBe("bold");
  expect(root.querySelector("em")!.textContent).toBe("italic");
  expect(root.querySelectorAll("p")).toHaveLength(1);
});

test("Markdown paste converts syntax into rich blocks instead of inserting delimiters", () => {
  handle = mount(root, emptyParaDoc());
  caretInEmpty("p");
  firePaste(`# Title\n\nA **bold** [link](https://example.com).\n\n- [ ] one\n- [x] two\n\n![diagram](${ASSET})`);

  expect([...root.children].map((el) => el.tagName)).toEqual(["H1", "P", "UL", "P"]);
  expect(root.querySelector("h1")!.textContent).toBe("Title");
  expect(root.querySelector("strong")!.textContent).toBe("bold");
  expect(root.querySelector("a")!.getAttribute("href")).toBe("https://example.com");
  expect([...root.querySelectorAll("li")].map((li) => li.textContent)).toEqual(["one", "two"]);
  expect([...root.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].map((box) => box.checked)).toEqual([false, true]);
  expect(root.querySelector("img")!.getAttribute("src")).toBe(`/${ASSET}`);
  expect(root.querySelector("img")!.alt).toBe("diagram");
  expect(root.textContent).not.toContain("**");

  handle.undo();
  expect([...root.children].map((el) => el.tagName)).toEqual(["P"]);
  expect(root.querySelector("p")!.innerHTML).toBe("<br>");
});

test("unsupported Markdown tables stay literal instead of being flattened", () => {
  handle = mount(root, emptyParaDoc());
  caretInEmpty("p");
  firePaste("| **heading** | other |\n| --- | --- |\n| value | value |");

  expect(root.querySelector("strong")).toBeNull();
  expect(root.textContent).toContain("**heading**");
  expect(root.textContent).toContain("| --- | --- |");
});

test("multi-line paste in a paragraph makes one paragraph per line", () => {
  handle = mount(root, paraDoc());
  caretIn("p", 0, 5);
  firePaste("\none\ntwo");

  const ps = root.querySelectorAll("p");
  expect([...ps].map((p) => p.textContent)).toEqual(["hello", "one", "two"]);
  expect(materialize(handle.getDoc())).toBe(" hello one two");
  expect(handle.escapes()).toBe(0);
});

test("CRLF and a lone CR split the same way LF does", () => {
  handle = mount(root, paraDoc());
  caretIn("p", 0, 5);
  firePaste("\r\none\rtwo");

  expect([...root.querySelectorAll("p")].map((p) => p.textContent)).toEqual(["hello", "one", "two"]);
});

test("a blank line in the pasted text makes an empty block, exactly as two Enters would", () => {
  handle = mount(root, paraDoc());
  caretIn("p", 0, 5);
  firePaste("\n\ntail");

  expect([...root.querySelectorAll("p")].map((p) => p.textContent)).toEqual(["hello", "", "tail"]);
});

test("multi-line paste inside a list item makes SIBLING list items, not paragraphs", () => {
  handle = mount(root, listDoc());
  caretIn("li", 0, 3);
  firePaste("\nbbb\nccc");

  const items = root.querySelectorAll("li");
  expect([...items].map((li) => li.textContent)).toEqual(["aaa", "bbb", "ccc"]);
  expect(root.querySelectorAll("p")).toHaveLength(0); // no paragraph escaped into the list
  expect(root.querySelectorAll("ul")).toHaveLength(1);
});

test("multi-line paste inside details stays inside the disclosure", () => {
  handle = mount(root, detailsDoc());
  caretIn("details > p", 0, "inside".length);
  firePaste("\none\ntwo");

  expect([...root.querySelectorAll("details > p")].map((p) => p.textContent)).toEqual(["inside", "one", "two"]);
  expect(root.querySelectorAll(":scope > p")).toHaveLength(0);
  expect(handle.escapes()).toBe(0);
});

test("paste is a single undo unit -- one undo removes the whole pasted block run", () => {
  handle = mount(root, paraDoc());
  caretIn("p", 0, 5);
  firePaste(" one\ntwo");
  expect(materialize(handle.getDoc())).toBe(" hello one two");

  handle.undo();
  expect(materialize(handle.getDoc())).toBe(" hello");
  expect([...root.querySelectorAll("p")].map((p) => p.textContent)).toEqual(["hello"]);
});

test("an empty clipboard is a genuine no-op, not a phantom edit", () => {
  handle = mount(root, paraDoc());
  caretIn("p", 0, 5);
  firePaste("");

  expect(materialize(handle.getDoc())).toBe(" hello");
  expect(handle.bailed()).toBe(1); // declined, and the browser has nothing to paste either
});

test("cut deletes the selected range through the model", () => {
  handle = mount(root, paraDoc());
  selectIn("p", 0, 0, 4); // "hell"
  fireCut();

  expect(materialize(handle.getDoc())).toBe(" o");
  expect(handle.escapes()).toBe(0);
  expect(handle.bailed()).toBe(0);
});

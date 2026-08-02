// @vitest-environment jsdom
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, pid, materialize } from "@zettel/model";
import { mount, type MountHandle } from "./mount.js";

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

const quoteDoc = (body: string) => doc(marker(pid("q", 0), "blockquote"), text(pid("q", 1), body));
const quoteParagraphDoc = (first: string, second = "") =>
  doc(
    marker(pid("q", 0), "blockquote"),
    marker(pid("q", 1), "paragraph", {}, pid("q", 0)),
    text(pid("q", 2), first),
    marker(pid("q", 20), "paragraph", {}, pid("q", 0)),
    ...(second.length > 0 ? [text(pid("q", 21), second)] : []),
  );

const quoteThenParagraphDoc = (quoted: string, after: string) =>
  doc(
    marker(pid("q", 0), "blockquote"),
    marker(pid("q", 1), "paragraph", {}, pid("q", 0)),
    text(pid("q", 2), quoted),
    marker(pid("p", 0), "paragraph"),
    text(pid("p", 1), after),
  );

const selectIn = (el: Element, charOffset: number): void => {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const textNode = walker.nextNode() as Text | null;
  if (!textNode) throw new Error("expected a text node");
  const range = document.createRange();
  range.setStart(textNode, charOffset);
  range.collapse(true);
  const sel = window.getSelection();
  if (!sel) throw new Error("no window Selection available");
  sel.removeAllRanges();
  sel.addRange(range);
};

const fireEnter = (): void => {
  root.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertParagraph", cancelable: true, bubbles: true }));
};

const fireInsertText = (data: string): void => {
  root.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data, cancelable: true, bubbles: true }));
};

const fireBackspace = (): InputEvent => {
  const event = new InputEvent("beforeinput", { inputType: "deleteContentBackward", cancelable: true, bubbles: true });
  root.dispatchEvent(event);
  return event;
};

const placeCaretIn = (el: Element, domOffset: number): void => {
  const range = document.createRange();
  range.setStart(el, domOffset);
  range.collapse(true);
  const sel = window.getSelection();
  if (!sel) throw new Error("no window Selection available");
  sel.removeAllRanges();
  sel.addRange(range);
};

test("Enter at the end of a legacy leaf blockquote normalizes it into two paragraphs in one blockquote", () => {
  handle = mount(root, quoteDoc("quoted"));
  const quote = root.querySelector("blockquote")!;
  selectIn(quote, "quoted".length);

  fireEnter();

  const quotes = root.querySelectorAll("blockquote");
  expect(quotes).toHaveLength(1);
  const paragraphs = root.querySelectorAll("blockquote > p");
  expect(paragraphs).toHaveLength(2);
  expect(paragraphs[0]!.textContent).toBe("quoted");
  expect(paragraphs[1]!.textContent).toBe("");

  fireInsertText("continued");
  expect(root.querySelectorAll("blockquote")).toHaveLength(1);
  const afterType = root.querySelectorAll("blockquote > p");
  expect(afterType).toHaveLength(2);
  expect(afterType[0]!.textContent).toBe("quoted");
  expect(afterType[1]!.textContent).toBe("continued");
  expect([...root.children].filter((el) => el.tagName === "P")).toHaveLength(0);
});

test("Enter in an existing quoted paragraph creates a paragraph sibling under the same blockquote", () => {
  handle = mount(root, quoteParagraphDoc("one"));
  const first = root.querySelector("blockquote > p")!;
  selectIn(first, "one".length);

  fireEnter();
  fireInsertText("two");

  expect(root.querySelectorAll("blockquote")).toHaveLength(1);
  const paragraphs = root.querySelectorAll("blockquote > p");
  expect(paragraphs).toHaveLength(3);
  expect([...paragraphs].map((p) => p.textContent)).toEqual(["one", "two", ""]);
  expect([...root.children].filter((el) => el.tagName === "P")).toHaveLength(0);
});

test("Enter in an empty quoted paragraph exits the blockquote", () => {
  handle = mount(root, quoteParagraphDoc("quoted"));
  const empty = root.querySelectorAll("blockquote > p")[1]!;
  placeCaretIn(empty, 0);

  fireEnter();
  fireInsertText("outside");

  expect(root.querySelectorAll("blockquote")).toHaveLength(1);
  expect(root.querySelector("blockquote")!.textContent).toBe("quoted");
  const rootChildren = [...root.children];
  expect(rootChildren.map((el) => el.tagName)).toEqual(["BLOCKQUOTE", "P"]);
  expect(rootChildren[1]!.textContent).toBe("outside");
});

test("Enter in an empty legacy leaf blockquote exits to a root paragraph", () => {
  handle = mount(root, doc(marker(pid("q", 0), "blockquote")));
  const quote = root.querySelector("blockquote")!;
  placeCaretIn(quote, 0);

  fireEnter();
  fireInsertText("outside");

  expect(root.querySelector("blockquote")).toBeNull();
  const rootChildren = [...root.children];
  expect(rootChildren.map((el) => el.tagName)).toEqual(["P"]);
  expect(rootChildren[0]!.textContent).toBe("outside");
});

test("Backspace at the start of a paragraph after a blockquote does not delete that paragraph", () => {
  handle = mount(root, quoteThenParagraphDoc("similar query to what you'd write in PM.", "@hausdorff_space:"));
  const after = [...root.children].find((el) => el.tagName === "P")!;
  selectIn(after, 0);
  const before = materialize(handle.getDoc());

  const event = fireBackspace();

  expect(event.defaultPrevented).toBe(true);
  expect(materialize(handle.getDoc())).toBe(before);
  expect(root.querySelector("blockquote")!.textContent).toBe("similar query to what you'd write in PM.");
  expect([...root.children].map((el) => el.tagName)).toEqual(["BLOCKQUOTE", "P"]);
  expect([...root.children][1]!.textContent).toBe("@hausdorff_space:");
});

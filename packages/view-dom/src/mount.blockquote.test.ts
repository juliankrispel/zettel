// @vitest-environment jsdom
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, pid } from "@zettel/model";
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

test("Enter at the end of a blockquote creates an empty blockquote line, not a root paragraph", () => {
  handle = mount(root, quoteDoc("quoted"));
  const quote = root.querySelector("blockquote")!;
  selectIn(quote, "quoted".length);

  fireEnter();

  const quotes = root.querySelectorAll("blockquote");
  expect(quotes).toHaveLength(2);
  expect(quotes[0]!.textContent).toBe("quoted");
  expect(quotes[1]!.textContent).toBe("");
  expect(root.querySelector("p")).toBeNull();

  fireInsertText("continued");
  expect(root.querySelectorAll("blockquote")).toHaveLength(2);
  expect(root.querySelectorAll("blockquote")[1]!.textContent).toBe("continued");
  expect(root.querySelector("p")).toBeNull();
});

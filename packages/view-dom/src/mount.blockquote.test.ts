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

for (const nested of [false, true]) {
  for (const body of ["", "before after"]) {
    // The markdown variant is in @zettel/editor's markdown-paste.test.ts.
    for (const format of ["html"] as const) {
      test(`${format} headline paste stays inside a ${nested ? "container" : "leaf"} quote with ${body ? "text" : "no text"}, including undo/redo`, () => {
        const q = pid("q", 0);
        handle = mount(root, doc(
          marker(q, "blockquote"),
          ...(nested ? [marker(pid("q", 1), "paragraph", {}, q)] : []),
          ...(body ? [text(pid("q", 2), body)] : []),
          marker(pid("q", 30), "paragraph"), text(pid("q", 31), "outside"),
        ));
        const target = root.querySelector(nested ? "blockquote > p" : "blockquote")!;
        if (body) selectIn(target, 7);
        else placeCaretIn(target, 0);
        const before = materialize(handle.getDoc());
        const event = new InputEvent("beforeinput", { inputType: "insertFromPaste", bubbles: true, cancelable: true });
        Object.defineProperty(event, "dataTransfer", { value: { getData: (type: string) =>
          type === "text/html" ? (format === "html" ? "<h2>Headline</h2>" : "") : (format === "html" ? "Headline" : "## Headline"),
        } });
        root.dispatchEvent(event);
        expect(root.querySelectorAll("blockquote")).toHaveLength(1);
        expect(root.querySelector("blockquote h2")?.textContent).toBe("Headline");
        expect(root.querySelector("blockquote")?.textContent).toBe(body ? "before Headlineafter" : "Headline");
        expect(root.lastElementChild?.textContent).toBe("outside");
        const after = materialize(handle.getDoc());
        handle.undo();
        expect(materialize(handle.getDoc())).toBe(before);
        expect(root.querySelector("blockquote")?.textContent).toBe(body);
        handle.redo();
        expect(materialize(handle.getDoc())).toBe(after);
        expect(root.querySelector("blockquote h2")?.textContent).toBe("Headline");
      });
    }
  }
}

test("Enter after a pasted headline stays inside the quote", () => {
  handle = mount(root, doc(
    marker(pid("q", 0), "blockquote"),
    marker(pid("q", 1), "heading-2", {}, pid("q", 0)),
    text(pid("q", 2), "Headline"),
  ));
  selectIn(root.querySelector("h2")!, 8);
  fireEnter();
  fireInsertText("continued");
  expect(root.querySelector("blockquote > p")?.textContent).toBe("continued");
  expect(root.querySelector("blockquote > h2")?.textContent).toBe("Headline");
});

test("rich paste across quoted paragraphs keeps unselected text and nested formatting", () => {
  handle = mount(root, quoteParagraphDoc("before remove", "remove after"));
  const paragraphs = root.querySelectorAll("blockquote > p");
  const range = document.createRange();
  range.setStart(paragraphs[0]!.firstChild!, 7);
  range.setEnd(paragraphs[1]!.firstChild!, 7);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
  const before = materialize(handle.getDoc());
  const event = new InputEvent("beforeinput", { inputType: "insertFromPaste", bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", { value: { getData: (type: string) => type === "text/html"
    ? '<h3><strong>Headline</strong></h3><ul><li>Item</li></ul>' : 'Headline\nItem' } });
  root.dispatchEvent(event);
  expect(root.querySelector("blockquote > h3 > strong")?.textContent).toBe("Headline");
  expect(root.querySelector("blockquote > ul > li")?.textContent).toBe("Item");
  expect([...root.querySelectorAll("blockquote > p")].map(p => p.textContent)).toEqual(["before ", "after"]);
  const after = materialize(handle.getDoc());
  handle.undo();
  expect(materialize(handle.getDoc())).toBe(before);
  handle.redo();
  expect(materialize(handle.getDoc())).toBe(after);
});

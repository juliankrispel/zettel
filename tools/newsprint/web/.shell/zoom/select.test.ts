// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { shortcutFor } from "../../shortcuts.ts";
import { createEditor } from "@zettel/editor";
import { createAllocator, deserialize, serialize, doc, marker, pid, text } from "@zettel/model";
import { readThreads } from "@zettel/marginalia";
import { registerCommentIsland } from "@zettel/island-comment";
import { DOCUMENT_FEATURES } from "../../surfaces.ts";
import { mountSelectionFloat } from "./select.ts";

registerCommentIsland();
const cleanups: (() => void)[] = [];
afterEach(() => { cleanups.splice(0).forEach((fn) => fn()); document.body.replaceChildren(); vi.restoreAllMocks(); });
const setup = (prose = "old wording", announceSelection = true) => {
  const host = document.body.appendChild(document.createElement("div"));
  Object.defineProperty(host, "isContentEditable", { value: true });
  Range.prototype.getBoundingClientRect = () => new DOMRect(100, 100, 80, 20);
  const alloc = createAllocator("julian", 100);
  const editor = createEditor({ doc: doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), prose)), agent: alloc.agent, alloc }).mount(host);
  const dispatch = vi.spyOn(editor, "dispatchRoot");
  const transactions = vi.fn();
  editor.onCommit(transactions);
  const openConversation = vi.fn(), onRefusal = vi.fn();
  const float = mountSelectionFloat({ editorHost: host, editor: () => editor, alloc, openConversation, onRefusal });
  cleanups.push(() => { float.destroy(); editor.destroy(); });
  editor.selectAll();
  if (announceSelection) document.dispatchEvent(new Event("selectionchange"));
  const bar = document.querySelector<HTMLElement>(".zoom-float")!;
  return { host, editor, dispatch, transactions, bar, float, openConversation, onRefusal };
};
const key = (node: Element, value: string) => node.dispatchEvent(new KeyboardEvent("keydown", { key: value, bubbles: true, cancelable: true }));

test("Suggest creates one proposal through dispatch and opens its conversation", () => {
  const { editor, dispatch, transactions, bar, float, openConversation } = setup();
  bar.querySelector<HTMLButtonElement>('[aria-label="Suggest a wording"]')!.click();
  const field = bar.querySelector<HTMLTextAreaElement>("textarea")!;
  expect(field.value).toBe("old wording");
  field.value = "new wording";
  key(field, "Enter");
  expect(dispatch).toHaveBeenCalledTimes(1);
  expect(transactions).toHaveBeenCalledTimes(1);
  const threads = readThreads(editor.doc);
  expect(threads).toHaveLength(1);
  expect(threads[0]!.proposal?.status).toBe("open");
  expect(openConversation).toHaveBeenCalledWith(threads[0]!.handle);
  expect(float.isOpen()).toBe(false);
  expect(window.getSelection()!.rangeCount).toBe(0);
});

test("unchanged wording refuses without a transaction or navigation", () => {
  const { editor, dispatch, transactions, bar, float, onRefusal, openConversation } = setup();
  bar.querySelector<HTMLButtonElement>('[aria-label="Suggest a wording"]')!.click();
  key(bar.querySelector("textarea")!, "Enter");
  expect(onRefusal).toHaveBeenCalledWith(expect.stringContaining("nothing to propose"));
  expect(bar.querySelector('[role="alert"]')?.textContent).toContain("nothing to propose");
  expect(dispatch).toHaveBeenCalledTimes(0);
  expect(transactions).toHaveBeenCalledTimes(0);
  expect(readThreads(editor.doc)).toHaveLength(0);
  expect(openConversation).not.toHaveBeenCalled();
  expect(float.isOpen()).toBe(true);
});

test("Escape cancels wording first, then the float, consuming each before the router", () => {
  const { bar, float, dispatch } = setup();
  const routed = vi.fn();
  const router = (event: KeyboardEvent) => { if (!event.defaultPrevented) routed(); };
  document.addEventListener("keydown", router);
  cleanups.push(() => document.removeEventListener("keydown", router));
  bar.querySelector<HTMLButtonElement>('[aria-label="Suggest a wording"]')!.click();
  const field = bar.querySelector("textarea")!;
  window.getSelection()!.removeAllRanges();
  key(field, "Escape");
  expect(window.getSelection()!.toString()).toBe("old wording");
  expect(field.hidden).toBe(true);
  expect([...bar.querySelectorAll("button")].every((b) => !b.hidden)).toBe(true);
  expect(float.isOpen()).toBe(true);
  expect(routed).not.toHaveBeenCalled();
  key(bar, "Escape");
  expect(float.isOpen()).toBe(false);
  expect(routed).not.toHaveBeenCalled();
  expect(dispatch).toHaveBeenCalledTimes(0);
});


test("a selection in the inert aperture cannot reopen the editing float", () => {
  const { host, float } = setup();
  expect(float.isOpen()).toBe(true);
  host.inert = true;
  document.dispatchEvent(new Event("selectionchange"));
  expect(float.isOpen()).toBe(false);
});

const blockLabels = {
  heading: "Heading 1", "heading-2": "Heading 2", "heading-3": "Heading 3",
  list: "Bulleted list", "ordered-list": "Numbered list", "todo-list": "Todo list",
  blockquote: "Blockquote", "code-block": "Code block", details: "Collapse selection",
};
const markLabels = {
  bold: "Bold", italic: "Italic", underline: "Underline", strikethrough: "Strikethrough",
  code: "Inline code", link: "Edit link",
};

test("the document float offers exactly DOCUMENT_FEATURES plus Ask and Suggest", () => {
  const { bar } = setup();
  const expected = ["Paragraph", ...[...DOCUMENT_FEATURES.blocks].map(k => blockLabels[k]),
    ...[...DOCUMENT_FEATURES.marks].map(k => markLabels[k]), "Ask about this passage", "Suggest a wording"];
  expect([...bar.querySelectorAll("button")].map(b => b.getAttribute("aria-label")).sort()).toEqual(expected.sort());
});

test("a document selection has exactly one shared float", () => {
  const { bar } = setup();
  expect(document.querySelectorAll(".zoom-float")).toHaveLength(1);
  expect(document.querySelectorAll('[role="toolbar"]')).toHaveLength(1);
  expect(bar.querySelectorAll(".floating-toolbar")).toHaveLength(1);
});

test("Ask dispatches once, consumes the selection and opens its thread", () => {
  const { editor, bar, dispatch, openConversation, float } = setup();
  bar.querySelector<HTMLButtonElement>('[aria-label="Ask about this passage"]')!.click();
  expect(dispatch).toHaveBeenCalledTimes(1);
  expect(openConversation).toHaveBeenCalledWith(readThreads(editor.doc)[0]!.handle);
  expect(window.getSelection()!.rangeCount).toBe(0);
  expect(float.isOpen()).toBe(false);
});

test("Ask reports a refused write without navigation", () => {
  const { bar, dispatch, onRefusal, openConversation } = setup();
  dispatch.mockImplementation(() => { throw new Error("write refused"); });
  bar.querySelector<HTMLButtonElement>('[aria-label="Ask about this passage"]')!.click();
  expect(onRefusal).toHaveBeenCalledWith("write refused");
  expect(openConversation).not.toHaveBeenCalled();
});

test.each([
  ["-", " ", "ul li"], ["1.", " ", "ol li"], [">", " ", "blockquote"],
  ["#", " ", "h1"], ["##", " ", "h2"], ["###", " ", "h3"],
  ["```", "Enter", "pre"], ["[ ]", " ", 'li:has(input[type="checkbox"])'],
])("document Markdown %s transforms and survives serialization", (trigger, pressed, selector) => {
  const { host, editor } = setup(trigger);
  window.getSelection()!.collapseToEnd();
  const event = new KeyboardEvent("keydown", { key: pressed, bubbles: true, cancelable: true });
  host.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
  expect(host.querySelector(selector)).not.toBeNull();
  editor.type("kept");
  const reloadedHost = document.body.appendChild(document.createElement("div"));
  const reloaded = createEditor({ doc: deserialize(serialize(editor.doc)) }).mount(reloadedHost);
  cleanups.push(() => reloaded.destroy());
  expect(reloadedHost.querySelector(selector)?.textContent).toContain("kept");
});

test("document formatting commands preserve the selected passage and report refusals", () => {
  const { editor, bar, onRefusal } = setup();
  bar.querySelector<HTMLButtonElement>('[aria-label="Underline"]')!.click();
  expect(bar.querySelector('[aria-label="Underline"]')?.getAttribute("aria-pressed")).toBe("true");
  vi.spyOn(editor, "strikethrough").mockImplementation(() => { throw new Error("format refused"); });
  bar.querySelector<HTMLButtonElement>('[aria-label="Strikethrough"]')!.click();
  expect(onRefusal).toHaveBeenCalledWith("format refused");
});

test("the document link form applies to its saved selection", async () => {
  const { host, bar } = setup();
  bar.querySelector<HTMLButtonElement>('[aria-label="Edit link"]')!.click();
  const input = bar.querySelector<HTMLInputElement>("input")!;
  input.focus();
  window.getSelection()!.removeAllRanges();
  input.value = "https://example.test/spec";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  bar.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  expect(host.querySelector('a[href="https://example.test/spec"]')?.textContent).toBe("old wording");
});


for (const modifier of ["metaKey", "ctrlKey"] as const) {
  for (const id of ["bold", "italic", "underline", "strikethrough", "inline-code", "link", "heading-1", "heading-2", "heading-3", "paragraph"] as const) {
    test(`advertised ${modifier} ${id} changes the selected document`, () => {
      const { host, editor, bar } = setup("selected wording");
      if (id === "paragraph") { editor.setBlockType("heading"); editor.selectAll(); }
      const before = editor.doc;
      const shortcut = shortcutFor(id);
      expect(bar.querySelector(`[data-shortcut-home="${id}"]`)?.getAttribute("aria-keyshortcuts")).toBe(shortcut.ariaKeyShortcuts);
      host.dispatchEvent(new KeyboardEvent("keydown", { key: shortcut.combo.key, [modifier]: true,
        altKey: shortcut.combo.alt ?? false, shiftKey: shortcut.combo.shift ?? false, bubbles: true, cancelable: true }));
      if (id === "link") {
        const url = bar.querySelector<HTMLInputElement>(".floating-link-input");
        expect(url).not.toBeNull();
        url!.value = "https://example.test/shortcut";
        url!.dispatchEvent(new Event("input", { bubbles: true }));
        url!.closest("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      }
      expect(editor.doc).not.toBe(before);
      editor.selectAll();
      if (id !== "paragraph" && id !== "heading-1" && id !== "heading-2" && id !== "heading-3") {
        const mark = id === "inline-code" ? "code" : id;
        expect(editor.activeMarks()[mark]).toBe(id === "link" ? "https://example.test/shortcut" : true);
      } else {
        expect(editor.activeMarks().blockType).toBe(id === "paragraph" ? undefined : id === "heading-1" ? "heading" : id);
      }
    });
  }
}

test("Alt+F10 focuses the advertised selection tools", () => {
  const { host, editor, bar } = setup("selected wording");
  host.focus();
  editor.selectAll();
  host.dispatchEvent(new KeyboardEvent("keydown", { key: "F10", altKey: true, bubbles: true, cancelable: true }));
  expect(bar.contains(document.activeElement)).toBe(true);
});

test("the advertised comment shortcut creates and opens its thread", () => {
  const { host, editor, openConversation } = setup();
  host.dispatchEvent(new KeyboardEvent("keydown", { key: "m", metaKey: true, shiftKey: true, bubbles: true, cancelable: true }));
  expect(readThreads(editor.doc)).toHaveLength(1);
  expect(openConversation).toHaveBeenCalledWith(readThreads(editor.doc)[0]!.handle);
});

test("the link chord works before the first selectionchange paints the toolbar", () => {
  vi.spyOn(window, "prompt").mockReturnValue(null);
  const { host, bar } = setup("selected wording", false);
  host.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true, cancelable: true }));
  expect(bar.querySelector(".floating-link-input")).not.toBeNull();
  expect(window.prompt).not.toHaveBeenCalled();
});

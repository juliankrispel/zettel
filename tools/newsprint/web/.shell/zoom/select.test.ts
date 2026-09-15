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
afterEach(() => { cleanups.splice(0).forEach((fn) => fn()); document.body.replaceChildren(); vi.restoreAllMocks(); vi.useRealTimers(); });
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

test("Escape dismisses the float without routing or writing", () => {
  const { bar, float, dispatch } = setup();
  const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  bar.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
  expect(float.isOpen()).toBe(false);
  expect(dispatch).not.toHaveBeenCalled();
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

test("the document float offers exactly DOCUMENT_FEATURES and a comment icon", () => {
  const { bar } = setup();
  const expected = ["Paragraph", ...[...DOCUMENT_FEATURES.blocks].map(k => blockLabels[k]),
    ...[...DOCUMENT_FEATURES.marks].map(k => markLabels[k]), "Comment on selection"];
  expect([...bar.querySelectorAll("button")].map(b => b.getAttribute("aria-label")).sort()).toEqual(expected.sort());
  expect(bar.querySelector('[aria-label="Comment on selection"] svg')).not.toBeNull();
  expect(bar.querySelector("textarea")).toBeNull();
});

test("a document selection has exactly one shared float", () => {
  const { bar } = setup();
  expect(document.querySelectorAll(".zoom-float")).toHaveLength(1);
  expect(document.querySelectorAll('[role="toolbar"]')).toHaveLength(1);
  expect(bar.querySelectorAll(".floating-toolbar")).toHaveLength(1);
});

test("Comment dispatches once, consumes the selection and opens its thread", () => {
  const { editor, bar, dispatch, openConversation, float } = setup();
  bar.querySelector<HTMLButtonElement>('[aria-label="Comment on selection"]')!.click();
  expect(dispatch).toHaveBeenCalledTimes(1);
  expect(openConversation).toHaveBeenCalledWith(readThreads(editor.doc)[0]!.handle);
  expect(window.getSelection()!.rangeCount).toBe(0);
  expect(float.isOpen()).toBe(false);
});

test("Comment reports a refused write without navigation", () => {
  const { bar, dispatch, onRefusal, openConversation } = setup();
  dispatch.mockImplementation(() => { throw new Error("write refused"); });
  bar.querySelector<HTMLButtonElement>('[aria-label="Comment on selection"]')!.click();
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

test.each([false, true])("hover previews a link without moving the caret, then edits the whole link (todo: %s)", (todo) => {
  vi.useFakeTimers();
  const { host, editor, bar, float } = setup("linked words", false);
  editor.link("https://example.test/before");
  if (todo) editor.todoList();
  const link = host.querySelector("a")!;
  window.getSelection()!.collapse(link.parentNode!, 0);
  const before = editor.selectionOffsets();
  vi.advanceTimersByTime(50); // Settle editor notifications before beginning the hover.
  float.close();
  link.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  expect(bar.hidden).toBe(true);
  vi.advanceTimersByTime(300);
  expect(bar.hidden).toBe(false);
  const target = bar.querySelector<HTMLAnchorElement>('[aria-label="Open link in new tab"]')!;
  expect(target.getAttribute("href")).toBe("https://example.test/before");
  expect(target.target).toBe("_blank");
  expect(target.rel).toBe("noopener noreferrer");
  expect(editor.selectionOffsets()).toEqual(before);
  const edit = bar.querySelector<HTMLButtonElement>('[aria-label="Edit link"]')!;
  edit.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  edit.click();
  const input = bar.querySelector<HTMLInputElement>('[aria-label="Link URL"]')!;
  expect(input.value).toBe("https://example.test/before");
  input.focus();
  window.getSelection()!.removeAllRanges();
  input.value = "https://example.test/after";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  bar.querySelector('form')!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  expect(host.querySelector('a')?.getAttribute("href")).toBe("https://example.test/after");
  expect(host.textContent).toBe("linked words");
});

test("a caret inside a link opens its preview; Escape stays closed until the caret leaves", () => {
  const { host, editor, bar } = setup("linked words", false);
  editor.link("https://example.test");
  const link = host.querySelector("a")!;
  window.getSelection()!.collapse(link.firstChild!, 3);
  document.dispatchEvent(new Event("selectionchange"));
  expect(bar.querySelector('.floating-link-preview')).not.toBeNull();
  const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  host.dispatchEvent(escape);
  expect(escape.defaultPrevented).toBe(true);
  document.dispatchEvent(new Event("selectionchange"));
  expect(bar.hidden).toBe(true);
  window.getSelection()!.collapse(link.parentNode!, 0);
  document.dispatchEvent(new Event("selectionchange"));
  window.getSelection()!.collapse(link.firstChild!, 5);
  document.dispatchEvent(new Event("selectionchange"));
  expect(bar.hidden).toBe(false);
  const click = new MouseEvent("click", { bubbles: true, cancelable: true });
  link.dispatchEvent(click);
  expect(click.defaultPrevented).toBe(true);
});

test("blocked link URLs have an edit action but no navigable preview target", () => {
  const { host, editor, bar } = setup("linked words", false);
  editor.link("javascript:alert(1)");
  const link = host.querySelector("a")!;
  window.getSelection()!.collapse(link.firstChild!, 3);
  document.dispatchEvent(new Event("selectionchange"));
  expect(bar.querySelector('a')).toBeNull();
  bar.querySelector<HTMLButtonElement>('[aria-label="Edit link"]')!.click();
  expect(bar.querySelector<HTMLInputElement>('input')!.value).toBe("javascript:alert(1)");
});

test("passing over a link stays quiet, leaving allows recovery, and teardown cancels pending previews", () => {
  vi.useFakeTimers();
  const { host, editor, bar, float } = setup("linked words", false);
  editor.link("https://example.test");
  const link = host.querySelector("a")!;
  window.getSelection()!.collapse(link.parentNode!, 0);
  const over = () => link.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  const out = () => link.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: host }));
  over(); vi.advanceTimersByTime(200); out(); vi.advanceTimersByTime(400);
  expect(bar.hidden).toBe(true);
  over(); vi.advanceTimersByTime(300);
  expect(bar.hidden).toBe(false);
  out(); vi.advanceTimersByTime(300);
  expect(bar.hidden).toBe(false);
  bar.dispatchEvent(new MouseEvent("mouseenter")); vi.advanceTimersByTime(400);
  expect(bar.hidden).toBe(false);
  bar.dispatchEvent(new MouseEvent("mouseleave")); vi.advanceTimersByTime(360);
  expect(bar.hidden).toBe(true);
  expect(bar.inert).toBe(true);
  over(); float.destroy(); vi.advanceTimersByTime(400);
  expect(bar.isConnected).toBe(false);
});

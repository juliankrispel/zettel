// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { createEditor } from "@zettel/editor";
import { createAllocator, doc, marker, pid, text } from "@zettel/model";
import { readThreads } from "@zettel/marginalia";
import { registerCommentIsland } from "@zettel/island-comment";
import { mountSelectionFloat } from "./select.ts";

registerCommentIsland();
const cleanups: (() => void)[] = [];
afterEach(() => { cleanups.splice(0).forEach((fn) => fn()); document.body.replaceChildren(); vi.restoreAllMocks(); });
const setup = () => {
  const host = document.body.appendChild(document.createElement("div"));
  Object.defineProperty(host, "isContentEditable", { value: true });
  Range.prototype.getBoundingClientRect = () => new DOMRect(100, 100, 80, 20);
  const alloc = createAllocator("julian", 100);
  const editor = createEditor({ doc: doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), "old wording")), agent: alloc.agent, alloc }).mount(host);
  const dispatch = vi.spyOn(editor, "dispatchRoot");
  const transactions = vi.fn();
  editor.onCommit(transactions);
  const openConversation = vi.fn(), onRefusal = vi.fn();
  const float = mountSelectionFloat({ editorHost: host, editor: () => editor, alloc, openConversation, onRefusal });
  cleanups.push(() => { float.destroy(); editor.destroy(); });
  editor.selectAll();
  document.dispatchEvent(new Event("selectionchange"));
  const bar = document.querySelector<HTMLElement>(".zoom-float")!;
  return { host, editor, dispatch, transactions, bar, float, openConversation, onRefusal };
};
const key = (node: Element, value: string) => node.dispatchEvent(new KeyboardEvent("keydown", { key: value, bubbles: true, cancelable: true }));

test("the fifth float item creates one proposal through dispatch and opens its conversation", () => {
  const { editor, dispatch, transactions, bar, float, openConversation } = setup();
  expect([...bar.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["B", "I", "link", "Ask", "Suggest"]);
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

// @vitest-environment jsdom
// A paste whose beforeinput carries no clipboard takes the text from its paste event. Found in
// Chromium on the kitchen sink: with a figure selected, the insertFromPaste beforeinput has no
// dataTransfer at all; its paste event has the clipboard. The editor held only the paste event's
// HTML (Chromium drops HTML from beforeinput), so a plain-text paste over a selected island found
// nothing and was refused.
import { test, expect } from "vitest";
import { doc, marker, text, pid, type Doc } from "@zettel/model";
import { figureIsland, builtinIslandsForTest, testSchema } from "@zettel/test-islands";
import { mount } from "@zettel/test-islands/bound";
import { kit } from "@zettel/kit";
import { probe } from "./testing.js";

// "Before" 0..6 | figure line 7, figure 8 | The end. line 9.
const start = (): Doc => doc(
  marker(pid("p0", 0), "paragraph"), text(pid("a", 0), "Before"),
  marker(pid("pf", 0), "paragraph"), figureIsland(pid("f", 0), doc(marker(pid("mm", 0), "paragraph"), text(pid("mx", 0), "IMG")), doc(marker(pid("cm", 0), "paragraph"), text(pid("cx", 0), "CAP"))),
  marker(pid("pe", 0), "paragraph"), text(pid("e", 0), "The end."),
);
const lines = (root: HTMLElement): string => [...root.children].map((el) => el.querySelector("[data-z-island]") ? "{F}" : el.textContent).join(" | ");
const getData = (plain: string) => (t: string) => t === "text/plain" ? plain : "";

// The paste event, carrying `onPaste` as text/plain, then (after `wait`, if given) the beforeinput,
// carrying `onInput` or no dataTransfer at all.
const paste = async (lo: number, hi: number, onPaste: string, onInput: string | null, wait = false) => {
  const root = document.createElement("div");
  document.body.appendChild(root);
  const h = mount(root, start(), { views: [...kit.views, ...builtinIslandsForTest], schema: testSchema });
  const before = lines(root);
  probe(h).debugWriteSelection({ lo, hi });
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: { getData: getData(onPaste) } });
  root.dispatchEvent(event);
  if (wait) await new Promise((r) => setTimeout(r, 0));
  const input = new InputEvent("beforeinput", { inputType: "insertFromPaste", cancelable: true, bubbles: true });
  if (onInput !== null) Object.defineProperty(input, "dataTransfer", { value: { getData: getData(onInput) } });
  root.dispatchEvent(input);
  const after = lines(root);
  const caret = h.selectionOffsets();
  h.undo();
  const undone = lines(root) === before;
  h.destroy();
  root.remove();
  return { after, caret, undone };
};

test.fails("plain text pasted over a selected figure, the beforeinput carrying no clipboard, replaces the figure", async () => {
  expect(await paste(8, 9, "P", null)).toEqual({ after: "Before | P | The end.", caret: { from: 9, to: 9 }, undone: true });
});

test.fails("plain text pasted at a caret, the beforeinput carrying no clipboard, lands there", async () => {
  expect(await paste(7, 7, "P", null)).toEqual({ after: "BeforeP | {F} | The end.", caret: { from: 8, to: 8 }, undone: true });
});

test("the beforeinput's own text, when it has one, is what lands", async () => {
  expect((await paste(7, 7, "A", "B")).after).toBe("BeforeB | {F} | The end.");
});

test("a paste event's text is not kept for a later beforeinput", async () => {
  expect((await paste(7, 7, "P", null, true)).after).toBe("Before | {F} | The end.");
});

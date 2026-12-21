// @vitest-environment jsdom
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, pid } from "@zettel/model";
import { testSchema } from "@zettel/test-islands";
import { kit } from "@zettel/kit";
import { figureIsland, figure } from "@zettel/island-figure";
import { mount, type MountHandle } from "./mount.js";

// An arrow key that leaves the caret where it was in an island slot moves it out (Julian
// 2026-12-21, 'Step out when stuck'). jsdom never moves a caret, as Firefox does not out of a
// clicked slot (slot-arrows.e2e.ts): Down and Right go to the next editable text, Up and Left to
// the previous one's end, past the figure's read-only media.
const FIG = pid("f", 0);
const figureDoc = () => doc(
  marker(pid("p", 0), "paragraph"), text(pid("b", 0), "Before"),
  figureIsland(FIG, doc(marker(pid("mm", 0), "paragraph"), text(pid("mx", 0), "IMG")), doc(marker(pid("cm", 0), "paragraph"), text(pid("cx", 0), "CAP"))),
  marker(pid("q", 0), "paragraph"), text(pid("a", 0), "After"),
);

let root: HTMLElement;
let handle: MountHandle | undefined;
beforeEach(() => {
  root = document.createElement("div");
  document.body.appendChild(root);
  handle = mount(root, figureDoc(), { views: [...kit.views, figure], schema: testSchema });
});
afterEach(() => {
  handle?.destroy();
  handle = undefined;
  root.remove();
});

const textNode = (s: string): Text => {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent === s) return walker.currentNode as Text;
  throw new Error(`no text ${s}`);
};
const press = async (at: Text, offset: number, init: KeyboardEventInit, move?: () => void): Promise<string> => {
  const s = window.getSelection()!;
  s.collapse(at, offset);
  at.parentElement!.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
  move?.(); // the browser's own caret move, run after the listeners as a default action would be
  await new Promise((r) => setTimeout(r, 0));
  return `${s.focusNode instanceof Text ? s.focusNode.data : `<${s.focusNode?.nodeName}>`}@${s.focusOffset}`;
};

test.each([
  ["ArrowDown", "After@0"],
  ["ArrowRight", "After@0"],
  ["ArrowUp", "Before@6"],
  ["ArrowLeft", "Before@6"],
])("%s that leaves the caret in the caption moves it out, to %s", async (key, landed) => {
  expect(await press(textNode("CAP"), 3, { key })).toBe(landed);
});

test("an arrow the browser moved the caret for is left alone", async () => {
  const cap = textNode("CAP");
  expect(await press(cap, 3, { key: "ArrowLeft" }, () => window.getSelection()!.collapse(cap, 2))).toBe("CAP@2");
});

test.each([{ shiftKey: true }, { metaKey: true }, { altKey: true }, { ctrlKey: true }])("an arrow with a modifier (%o) is left to the browser", async (mods) => {
  expect(await press(textNode("CAP"), 3, { key: "ArrowDown", ...mods })).toBe("CAP@3");
});

test("an arrow outside any slot is left to the browser", async () => {
  expect(await press(textNode("Before"), 6, { key: "ArrowDown" })).toBe("Before@6");
});

test("an arrow a keymap claimed is left alone, though the caret did not move", async () => {
  const cap = textNode("CAP");
  cap.parentElement!.addEventListener("keydown", (e) => e.preventDefault(), { once: true });
  expect(await press(cap, 3, { key: "ArrowDown" })).toBe("CAP@3");
});

test("ArrowDown from the caption reaches an empty line after the figure, a place the editor reads", async () => {
  handle!.destroy();
  handle = mount(root, doc(
    marker(pid("p", 0), "paragraph"), text(pid("b", 0), "Before"),
    figureIsland(FIG, doc(marker(pid("mm", 0), "paragraph"), text(pid("mx", 0), "IMG")), doc(marker(pid("cm", 0), "paragraph"), text(pid("cx", 0), "CAP"))),
    marker(pid("e", 0), "paragraph"),
    marker(pid("q", 0), "paragraph"), text(pid("a", 0), "After"),
  ), { views: [...kit.views, figure], schema: testSchema });
  expect(await press(textNode("CAP"), 3, { key: "ArrowDown" })).toBe("<P>@0");
  expect(handle.selectionOffsets()).not.toBeNull();
});

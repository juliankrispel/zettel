// @vitest-environment jsdom
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, pid, positionCount } from "@zettel/model";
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

test.each([{ shiftKey: true }, { altKey: true }, { ctrlKey: true }])("an arrow with a modifier (%o) is left to the browser", async (mods) => {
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

// The caret's measured line, as a browser reports it: jsdom measures nothing, so each test says
// which line the caret's box is on before and after the browser's own move.
const onLine = (lines: number[]): (() => void) => {
  const proto = Range.prototype as { getBoundingClientRect?: () => DOMRect };
  proto.getBoundingClientRect = function () { return { top: lines.shift() ?? 0, height: 18 } as DOMRect; };
  return () => { delete proto.getBoundingClientRect; }; // jsdom's Range has none of its own
};

// From mid-line, Firefox's first Down or Up only moves the caret to the line's end or start,
// keeping it on the same line (measured after 829abad): that press is stuck too.
test.each([
  ["ArrowDown", 3, "After@0"],
  ["ArrowUp", 0, "Before@6"],
] as const)("%s that only moved the caret along its line, to the slot's edge, moves it out to %s", async (key, edge, landed) => {
  const restore = onLine([10, 10]);
  try {
    const cap = textNode("CAP");
    expect(await press(cap, 1, { key }, () => window.getSelection()!.collapse(cap, edge))).toBe(landed);
  } finally { restore(); }
});

test("a vertical arrow the browser moved to another line is left alone", async () => {
  const restore = onLine([10, 30]);
  try {
    const cap = textNode("CAP");
    expect(await press(cap, 1, { key: "ArrowDown" }, () => window.getSelection()!.collapse(cap, 3))).toBe("CAP@3");
  } finally { restore(); }
});

// The document-end and -start keys (Cmd+Down/Up on a Mac, Ctrl+End/Home elsewhere) that left the
// caret in the slot go to the document's end and start, as Chromium and WebKit do.
test.each([
  [{ key: "ArrowDown", metaKey: true }, "After@5"],
  [{ key: "ArrowUp", metaKey: true }, "Before@0"],
  [{ key: "End", ctrlKey: true }, "After@5"],
  [{ key: "Home", ctrlKey: true }, "Before@0"],
])("%o in a slot goes to the document's edge, %s", async (init, landed) => {
  expect(await press(textNode("CAP"), 1, init)).toBe(landed);
});

// Text the browser does not draw (a closed <details>' body, a skipped group) is no place to step to.
test("ArrowDown passes over text the browser does not draw", async () => {
  handle!.destroy();
  handle = mount(root, doc(
    marker(pid("p", 0), "paragraph"), text(pid("b", 0), "Before"),
    figureIsland(FIG, doc(marker(pid("mm", 0), "paragraph"), text(pid("mx", 0), "IMG")), doc(marker(pid("cm", 0), "paragraph"), text(pid("cx", 0), "CAP"))),
    marker(pid("q", 0), "paragraph"), text(pid("a", 0), "After"),
    marker(pid("r", 0), "paragraph"), text(pid("l", 0), "Later"),
  ), { views: [...kit.views, figure], schema: testSchema });
  const proto = HTMLElement.prototype as { checkVisibility?: () => boolean };
  proto.checkVisibility = function (this: HTMLElement) { return this.textContent !== "After"; };
  try {
    expect(await press(textNode("CAP"), 3, { key: "ArrowDown" })).toBe("Later@0");
  } finally { delete proto.checkVisibility; }
});

test("a document-edge key the browser already took out of the slot is left alone", async () => {
  const before = textNode("Before");
  expect(await press(textNode("CAP"), 1, { key: "ArrowUp", metaKey: true }, () => window.getSelection()!.collapse(before, 2))).toBe("Before@2");
});

test.each([{ key: "ArrowDown", metaKey: true }, { key: "ArrowUp", metaKey: true }])("%o outside any slot is left to the browser", async (init) => {
  expect(await press(textNode("Before"), 2, init)).toBe("Before@2");
});

test("the document-end key in the caption of a final figure writes the document's end, past the figure", async () => {
  handle!.destroy();
  const d = doc(
    marker(pid("p", 0), "paragraph"), text(pid("b", 0), "Before"),
    figureIsland(FIG, doc(marker(pid("mm", 0), "paragraph"), text(pid("mx", 0), "IMG")), doc(marker(pid("cm", 0), "paragraph"), text(pid("cx", 0), "CAP"))),
  );
  handle = mount(root, d, { views: [...kit.views, figure], schema: testSchema });
  await press(textNode("CAP"), 1, { key: "ArrowDown", metaKey: true });
  expect(handle.selectionOffsets()).toEqual({ from: positionCount(d), to: positionCount(d) });
});

test("a Down that moved one line while the page scrolled one line is left alone", async () => {
  const restore = onLine([10, 10]); // the caret's box did not move on screen...
  const proto = HTMLElement.prototype as { getBoundingClientRect?: () => DOMRect };
  const hostTops = [0, -18]; // ...because the slot scrolled up by one line
  proto.getBoundingClientRect = function () { return { top: hostTops.shift() ?? 0, height: 18 } as DOMRect; };
  try {
    const cap = textNode("CAP");
    expect(await press(cap, 1, { key: "ArrowDown" }, () => window.getSelection()!.collapse(cap, 3))).toBe("CAP@3");
  } finally { restore(); delete proto.getBoundingClientRect; }
});

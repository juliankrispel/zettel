// @vitest-environment jsdom
// WebKit moves ArrowUp/ArrowDown into an emptied details summary to (toggle button, 0): inside a
// contenteditable=false control, where it fires no beforeinput, so the next letter is lost
// (probe on main 3ce64ee, 2026-12-25; with text in the summary WebKit lands in the text). The
// editor moves such a caret to the point it writes for that place, after the toggle (Julian
// 2026-12-25, 'WebKit: caret out of the toggle').
import { afterEach, beforeEach, expect, test } from "vitest";
import { doc, marker, offsetOf, pid, text, type Doc } from "@zettel/model";
import { builtinIslandsForTest, figureIsland, testSchema } from "@zettel/test-islands";
import type { MountHandle } from "@zettel/view-dom";
import { mount } from "@zettel/test-islands/bound";
import { kit } from "./index.js";

let root: HTMLElement;
let handle: MountHandle | undefined;
beforeEach(() => { root = document.body.appendChild(document.createElement("div")); });
afterEach(() => { handle?.destroy(); handle = undefined; root.remove(); window.getSelection()?.removeAllRanges(); });

const D = pid("D", 0);
const details = (summary: string): Doc => doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "Above"), marker(D, "details"), ...(summary === "" ? [] : [text(pid("D", 1), summary)]), marker(pid("h", 0), "paragraph", {}, D), text(pid("h", 1), "Hidden"));

// Where the DOM caret is: inside a contenteditable=false node or not, and the model offset.
const caret = (): string => {
  const s = window.getSelection()!;
  const n = s.anchorNode!;
  const el = n instanceof Element ? n : n.parentElement!;
  return `in-control=${el.closest('[contenteditable="false"]') !== null} @${handle!.selectionOffsets()?.from}`;
};

// The toggle follows the text, so a point in it reads as the summary's end: its start when empty.
for (const summary of ["", "Why"]) {
  test(`a caret the browser leaves inside the toggle of ${summary === "" ? "an emptied summary moves to its start" : "a summary moves to its text's end"}`, () => {
    const d = details(summary);
    handle = mount(root, d, { views: [...kit.views, ...builtinIslandsForTest], schema: testSchema });
    const button = root.querySelector<HTMLElement>("[data-z-details-toggle]")!;
    window.getSelection()!.collapse(button, 0);
    document.dispatchEvent(new Event("selectionchange"));
    expect(caret()).toBe(`in-control=false @${offsetOf(d, D)! + 1 + summary.length}`);
  });
}

test("a range touching the toggle, and a caret on a figure's media, are left where the browser put them", () => {
  const d = doc(marker(pid("g", 0), "paragraph"), figureIsland(pid("f", 0), doc(marker(pid("fm", 0), "paragraph"), text(pid("fm", 1), "image")), doc(marker(pid("fc", 0), "paragraph"))), marker(D, "details"), text(pid("D", 1), "Why"), marker(pid("h", 0), "paragraph", {}, D), text(pid("h", 1), "Hidden"));
  handle = mount(root, d, { views: [...kit.views, ...builtinIslandsForTest], schema: testSchema });
  const button = root.querySelector<HTMLElement>("[data-z-details-toggle]")!;
  const summaryText = root.querySelector("[data-z-details-summary]")!.firstChild!;
  const s = window.getSelection()!;
  s.setBaseAndExtent(button, 0, summaryText, 2);
  document.dispatchEvent(new Event("selectionchange"));
  expect([s.anchorNode, s.anchorOffset, s.focusNode, s.focusOffset]).toEqual([button, 0, summaryText, 2]);
  const media = root.querySelector<HTMLElement>("figure [contenteditable=\"false\"]");
  expect(media).not.toBeNull();
  s.collapse(media, 0);
  document.dispatchEvent(new Event("selectionchange"));
  expect([s.anchorNode, s.anchorOffset]).toEqual([media, 0]);
});

test("a caret inside another editor's toggle is moved by that editor, into its own summary, not this one's", () => {
  handle = mount(root, details("Why"), { views: [...kit.views, ...builtinIslandsForTest], schema: testSchema });
  const other = document.body.appendChild(document.createElement("div"));
  const second = mount(other, details(""), { views: [...kit.views, ...builtinIslandsForTest], schema: testSchema });
  // A listener's throw reaches the window's error event, not dispatchEvent's caller.
  const errors: unknown[] = [];
  const onError = (e: ErrorEvent): void => { errors.push(e.error); e.preventDefault(); };
  window.addEventListener("error", onError);
  try {
    window.getSelection()!.collapse(other.querySelector<HTMLElement>("[data-z-details-toggle]")!, 0);
    document.dispatchEvent(new Event("selectionchange"));
    expect(errors).toEqual([]);
    const at = window.getSelection()!.anchorNode!;
    expect([other.contains(at), (at instanceof Element ? at : at.parentElement!).closest('[contenteditable="false"]')]).toEqual([true, null]);
  } finally { window.removeEventListener("error", onError); second.destroy(); other.remove(); }
});

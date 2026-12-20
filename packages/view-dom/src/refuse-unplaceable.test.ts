// @vitest-environment jsdom
// An edit whose range the surface cannot place in the document is refused: cancelled and reported,
// like an inputType it does not model (Julian 2026-12-20, "Refuse unplaceable edits"). Before, the
// handler returned without cancelling, so the browser made the edit itself and the page and the
// document diverged. Found in WebKit and Firefox on the grouped page: their target ranges name a
// group element by child index ("(<div data-z-group>, 95)"), which maps to no block.
import { test, expect, afterEach } from "vitest";
import { doc, marker, text, pid, type Run, type Skip } from "@zettel/model";
import type { MountHandle } from "./mount.js";
import { mount } from "@zettel/test-islands/bound";
import { probe } from "./testing.js";

let root: HTMLElement | undefined;
let handle: MountHandle | undefined;
afterEach(() => {
  handle?.destroy();
  handle = undefined;
  root?.remove();
});

const paragraphs = (n: number): Run[] => Array.from({ length: n }, (_, i) => [marker(pid("a", i * 10), "paragraph"), text(pid("a", i * 10 + 1), `p${i}`)]).flat();

// Types "x" with the caret at the end of "p3" and the browser's target range at (node, offset);
// with no node, the browser gives no target range and there is no live selection.
const typeAt = (node?: (root: HTMLElement) => Node, offset = 0) => {
  root = document.createElement("div");
  document.body.appendChild(root);
  const skips: Skip[] = [];
  handle = mount(root, doc(...paragraphs(5)), { groups: { size: 2 }, onSkip: (s) => skips.push(s) });
  probe(handle).debugWriteSelection({ lo: 12, hi: 12 });
  const at = node?.(root);
  if (at === undefined) window.getSelection()!.removeAllRanges();
  const ranges = at === undefined ? [] : [{ startContainer: at, startOffset: offset, endContainer: at, endOffset: offset, collapsed: true }];
  const e = new InputEvent("beforeinput", { inputType: "insertText", data: "x", cancelable: true, bubbles: true });
  Object.defineProperty(e, "getTargetRanges", { value: () => ranges });
  root.dispatchEvent(e);
  const blocks = [...root.querySelectorAll("[data-z]")].map((el) => el.textContent);
  return { cancelled: e.defaultPrevented, blocks, skips: skips.map((s) => s.code) };
};

test("a target range on a group element is refused, not left to the browser", () => {
  expect(typeAt((r) => r.querySelectorAll("[data-z-group]")[1]!, 1)).toEqual({
    cancelled: true, blocks: ["p0", "p1", "p2", "p3", "p4"], skips: ["unsupported-input"],
  });
});

test("a target range on a node outside every block is refused", () => {
  expect(typeAt((r) => r, 0)).toEqual({ cancelled: true, blocks: ["p0", "p1", "p2", "p3", "p4"], skips: ["unsupported-input"] });
});

test("an edit with no target range and no live selection is refused", () => {
  expect(typeAt()).toEqual({ cancelled: true, blocks: ["p0", "p1", "p2", "p3", "p4"], skips: ["unsupported-input"] });
});

// Holds on main.
test("a target range in a block's text still types there", () => {
  expect(typeAt((r) => r.querySelector('[data-z="a:30"]')!.firstChild!, 2)).toEqual({
    cancelled: true, blocks: ["p0", "p1", "p2", "p3x", "p4"], skips: [],
  });
});

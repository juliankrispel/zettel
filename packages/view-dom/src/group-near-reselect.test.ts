// @vitest-environment jsdom
// WebKit settles a selection's position when it is set. Set into a group the kit's CSS is not
// drawing (content-visibility: auto), it lands at the next drawn place, and marking the group near
// afterwards does not move it back: a Backspace at block 250's end then joined blocks 299 and 300,
// through the editor's own select() as through a host's addRange (measured, Playwright WebKit,
// 2026-12-20). Set again once its group is near, it is right. So when the selection's focus comes
// to rest in a group that was not near, the mount sets the same selection again, once the group is
// marked; never during a composition, which a selection write would end.
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, pid, type Run } from "@zettel/model";
import type { MountHandle } from "./mount.js";
import { mount } from "@zettel/test-islands/bound";

let root: HTMLElement;
let handle: MountHandle | undefined;
// Each selection write, by whether the group it lands in was marked near at that moment.
let writes: boolean[] = [];
const originals = { setBaseAndExtent: Selection.prototype.setBaseAndExtent, addRange: Selection.prototype.addRange, collapse: Selection.prototype.collapse };
const nearAt = (n: Node | null): boolean => (n instanceof Element ? n : n?.parentElement ?? null)?.closest("[data-z-group]")?.hasAttribute("data-z-near") === true;

beforeEach(() => {
  root = document.createElement("div");
  document.body.appendChild(root);
  writes = [];
  Selection.prototype.setBaseAndExtent = function (a: Node, ao: number, f: Node, fo: number) { writes.push(nearAt(f)); originals.setBaseAndExtent.call(this, a, ao, f, fo); };
  Selection.prototype.addRange = function (r: Range) { writes.push(nearAt(r.startContainer)); originals.addRange.call(this, r); };
  Selection.prototype.collapse = function (n: Node | null, o?: number) { writes.push(nearAt(n)); originals.collapse.call(this, n, o); };
});
afterEach(() => {
  Object.assign(Selection.prototype, originals);
  handle?.destroy();
  handle = undefined;
  root.remove();
});

const paragraphs = (n: number): Run[] => Array.from({ length: n }, (_, i) => [marker(pid("a", i * 10), "paragraph"), text(pid("a", i * 10 + 1), `p${i}`)]).flat();
const grouped = (): MountHandle => (handle = mount(root, doc(...paragraphs(8)), { groups: { size: 1 } }));
const textOf = (i: number): Node => root.querySelector(`[data-z="a:${i * 10}"]`)!.firstChild!;
const selectionchange = (): void => { document.dispatchEvent(new Event("selectionchange")); };

test.fails("the editor's select() into a far group ends with the selection set while that group is near", () => {
  grouped().select({ anchor: { block: pid("a", 60), offset: 1 } });
  expect(writes.at(-1)).toBe(true);
});

test.fails("a host's selection into a far group is set again once that group is near", () => {
  grouped();
  window.getSelection()!.collapse(textOf(6), 1);
  writes = [];
  selectionchange();
  expect(writes).toEqual([true]);
  expect(window.getSelection()!.focusNode).toBe(textOf(6));
  expect(window.getSelection()!.focusOffset).toBe(1);
});

// Guard: a group already near (the caret's neighbour) was drawn when the selection was set.
test("a selection into a group already near is not set again", () => {
  grouped();
  window.getSelection()!.collapse(textOf(6), 1);
  selectionchange();
  window.getSelection()!.collapse(textOf(5), 1);
  writes = [];
  selectionchange();
  expect(writes).toEqual([]);
});

test("during a composition the selection is not set again", () => {
  grouped();
  window.getSelection()!.collapse(textOf(1), 1);
  selectionchange();
  root.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  window.getSelection()!.collapse(textOf(6), 1);
  writes = [];
  selectionchange();
  expect(writes).toEqual([]);
});

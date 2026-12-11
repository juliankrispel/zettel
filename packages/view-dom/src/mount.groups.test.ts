// @vitest-environment jsdom
//
// A grouped mount (mount's `groups`): its blocks sit inside group elements, and what the mount
// reads off the DOM about its own blocks must see through them. Each test here is the grouped twin
// of a rule the ungrouped mount already keeps.
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, pid, spliceAt, tx, type Run } from "@zettel/model";
import type { MountHandle } from "./mount.js";
import { mount } from "@zettel/test-islands/bound";
import { probe } from "./testing.js";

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

/** MutationObserver callbacks are microtasks; let them run. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

const paragraphs = (n: number): Run[] => Array.from({ length: n }, (_, i) => [marker(pid("a", i * 10), "paragraph"), text(pid("a", i * 10 + 1), `p${i}`)]).flat();

const groups = (): Element[] => [...root.querySelectorAll(":scope > [data-z-group]")];

test("a grouped mount draws its blocks in groups of the size", () => {
  handle = mount(root, doc(...paragraphs(5)), { groups: { size: 2 } });
  expect(groups().map((g) => g.children.length)).toEqual([2, 2, 1]);
  expect(root.querySelectorAll(":scope > [data-z]").length).toBe(0);
});

test("grouped, typing in a block of the second group lands there and moves no block", () => {
  handle = mount(root, doc(...paragraphs(5)), { groups: { size: 2 } });
  const before = [...root.querySelectorAll("[data-z]")];
  probe(handle).debugWriteSelection({ lo: 12, hi: 12 }); // the end of "p3": block 3's marker is at 9
  handle.insertText("x");
  expect([...root.querySelectorAll("[data-z]")].map((el) => el.textContent)).toEqual(["p0", "p1", "p2", "p3x", "p4"]);
  expect([...root.querySelectorAll("[data-z]")].every((el, i) => el === before[i]), "every block keeps its element").toBe(true);
  expect(groups().map((g) => g.children.length)).toEqual([2, 2, 1]);
});

test("a groups size that is not a whole number of at least 1 throws", () => {
  expect(() => mount(root, doc(...paragraphs(1)), { groups: { size: 0 } })).toThrow(/groups.size/);
  expect(() => mount(root, doc(...paragraphs(1)), { groups: { size: 1.5 } })).toThrow(/groups.size/);
});

// The removal backstop's "the host has no block left" test must see blocks inside groups: read as
// direct children only, every partial removal looked like the last one and was fought over.
test("grouped, a partial removal is still left to the next reconcile", async () => {
  handle = mount(root, doc(...paragraphs(4)), { groups: { size: 2 } });
  root.querySelector('[data-z="a:30"]')!.remove();
  await settle();
  expect(root.querySelectorAll("[data-z]").length, "the host still has blocks, so the backstop must stand down").toBe(3);
});

// The browser can take whole groups (select-all, then a delete it never announced). A removed
// group carries no `data-z`, so its blocks must be read off its children.
test("grouped, the last block cannot be taken away by taking every group", async () => {
  handle = mount(root, doc(...paragraphs(4)), { groups: { size: 2 } });
  for (const g of groups()) g.remove();
  await settle();
  expect(root.querySelectorAll("[data-z]").length, "a host with no owned block is one a keystroke can land in without the model seeing it").toBe(4);
  expect(groups().length).toBe(2);
});

const nearFlags = (): boolean[] => groups().map((g) => g.hasAttribute("data-z-near"));
const selectionMoved = (): void => { document.dispatchEvent(new Event("selectionchange")); };

test("the caret's group and its neighbours are marked near, and the marks follow the caret", () => {
  handle = mount(root, doc(...paragraphs(10)), { groups: { size: 2 } });
  expect(nearFlags()).toEqual([false, false, false, false, false]);
  probe(handle).debugWriteSelection({ lo: 16, hi: 16 }); // in "p5", the third group
  selectionMoved();
  expect(nearFlags()).toEqual([false, true, true, true, false]);
  probe(handle).debugWriteSelection({ lo: 28, hi: 28 }); // in "p9", the last group
  selectionMoved();
  expect(nearFlags()).toEqual([false, false, false, true, true]);
  probe(handle).debugWriteSelection({ lo: 1, hi: 1 }); // in "p0", the first group
  selectionMoved();
  expect(nearFlags()).toEqual([true, true, false, false, false]);
});

test("a selection moving outside the editor keeps the marks it had", () => {
  handle = mount(root, doc(...paragraphs(6)), { groups: { size: 2 } });
  probe(handle).debugWriteSelection({ lo: 1, hi: 1 });
  selectionMoved();
  const outside = document.createElement("p");
  outside.textContent = "elsewhere";
  document.body.appendChild(outside);
  document.getSelection()!.collapse(outside.firstChild!, 0);
  selectionMoved();
  expect(nearFlags()).toEqual([true, true, false]);
  outside.remove();
});

test("after a pass cuts the caret's group, the marks move to its new neighbour", () => {
  handle = mount(root, doc(...paragraphs(4)), { groups: { size: 2 } });
  probe(handle).debugWriteSelection({ lo: 1, hi: 1 }); // in "p0"
  selectionMoved();
  const [first, second] = groups();
  expect(nearFlags()).toEqual([true, true]);
  // Three blocks after "p0" make the first group five: it is cut, and "p0"'s part stays first.
  const d = handle.getDoc();
  handle.applyExternal(tx({ origin: "remote", peer: "peer" }, spliceAt(d, 3, 0, [marker(pid("peer", 1_000_000), "paragraph"), marker(pid("peer", 1_000_001), "paragraph"), marker(pid("peer", 1_000_002), "paragraph")])));
  expect(groups().map((g) => g.children.length)).toEqual([2, 2, 1, 2]);
  expect(groups()[0]).toBe(first);
  expect(nearFlags()).toEqual([true, true, false, false]);
  expect(second!.hasAttribute("data-z-near")).toBe(false);
});

// The near marker is the mount's own write, not the browser's.
test("the near marker written on a group is not an escape", async () => {
  handle = mount(root, doc(...paragraphs(4)), { groups: { size: 2 } });
  groups()[0]!.setAttribute("data-z-near", "");
  await settle();
  expect(probe(handle).escapes()).toBe(0);
});

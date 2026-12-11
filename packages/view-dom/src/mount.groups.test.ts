// @vitest-environment jsdom
//
// A grouped mount (mount's `groups`): its blocks sit inside group elements, and what the mount
// reads off the DOM about its own blocks must see through them. Each test here is the grouped twin
// of a rule the ungrouped mount already keeps.
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, pid, type Run } from "@zettel/model";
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

// The near marker is the mount's own write, not the browser's.
test("the near marker written on a group is not an escape", async () => {
  handle = mount(root, doc(...paragraphs(4)), { groups: { size: 2 } });
  groups()[0]!.setAttribute("data-z-near", "");
  await settle();
  expect(probe(handle).escapes()).toBe(0);
});

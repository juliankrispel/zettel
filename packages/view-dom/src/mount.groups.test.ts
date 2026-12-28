// @vitest-environment jsdom
//
// A grouped mount (mount's `groups`): its blocks sit inside group elements, and what the mount
// reads off the DOM about its own blocks must see through them. Each test here is the grouped twin
// of a rule the ungrouped mount already keeps.
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, pid, positionCount, spliceAt, tx, type Run } from "@zettel/model";
import { createSession } from "@zettel/editor-core";
import type { MountHandle } from "./mount.js";
import type { View } from "./index.js";
import { kitSchema, mount } from "@zettel/test-islands/bound";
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
  // Three blocks after "p0" make the first group five: it is cut, and "p0" stays first with the new
  // blocks, while "p1", after them, moves out.
  const d = handle.getDoc();
  handle.applyExternal(tx({ origin: "remote", peer: "peer" }, spliceAt(d, 3, 0, [marker(pid("peer", 1_000_000), "paragraph"), marker(pid("peer", 1_000_001), "paragraph"), marker(pid("peer", 1_000_002), "paragraph")])));
  expect(groups().map((g) => g.children.length)).toEqual([4, 1, 2]);
  expect(groups()[0]).toBe(first);
  expect(nearFlags()).toEqual([true, true, false]);
  expect(second!.hasAttribute("data-z-near")).toBe(false);
});

// A peer pastes into the last group while the local range runs from block 4 (anchor) to block 5
// (focus): the group keeps the pasted blocks and block 5, so the cut moves the anchor's block out
// before them, and the restore after the apply puts the range back.
test("a remote paste under a held range cuts the group at once and keeps the range", () => {
  handle = mount(root, doc(...paragraphs(6)), { groups: { size: 2 } });
  probe(handle).debugWriteSelection({ lo: 13, hi: 17 }); // "p4" to the middle of "p5"
  const id = (c: number) => pid("peer", 1_000_000 + c);
  const pasted = [0, 2, 4].flatMap((c) => [marker(id(c), "paragraph"), text(id(c + 1), "q")]);
  handle.applyExternal(tx({ origin: "remote", peer: "peer" }, spliceAt(handle.getDoc(), 15, 0, pasted)));
  expect(groups().map((g) => g.children.length)).toEqual([2, 2, 1, 4]);
  expect(handle.selectionOffsets()).toEqual({ from: 13, to: 23 });
});

// A history unit committed directly through the loop has no UndoSelectionStore entry, so its
// undo and redo have no selection to restore. A redo that overfills a group cuts it, which here
// moves the anchor's block (the cut keeps the block it brings back and the focus's); the selection
// is written back all the same.
test("grouped, redoing a unit with no undo entry cuts a group and keeps the range", () => {
  const session = createSession<View>({
    doc: doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "ab")),
    schema: kitSchema,
    peer: "user",
  });
  const [mId] = session.alloc.alloc(1);
  session.loop.commit(
    tx({ origin: "user", peer: "user" }, spliceAt(session.getDoc(), positionCount(session.getDoc()), 0, [marker(mId!, "paragraph")])),
    "dispatch",
  );
  handle = mount(root, session.getDoc(), { session, groups: { size: 2 } });
  const paragraph = (at: number, c: number, s: string) =>
    handle!.applyExternal(tx({ origin: "remote", peer: "peer" }, spliceAt(handle!.getDoc(), at, 0, [marker(pid("peer", c), "paragraph"), text(pid("peer", c + 1), s)])));
  const shape = () => groups().map((g) => [...g.children].map((c) => c.textContent));
  paragraph(positionCount(handle.getDoc()), 1_000_040, "zz"); // at the end: it opens a group
  paragraph(3, 1_000_010, "cd"); // before the empty block
  paragraph(7, 1_000_050, "ef"); // after it, before "zz": its counter outranks "zz"'s
  expect(shape()).toEqual([["ab", "cd", "", "ef"], ["zz"]]);
  handle.undo(); // the empty block goes
  paragraph(9, 1_000_060, "gh"); // before "zz"
  expect(shape()).toEqual([["ab", "cd", "ef", "gh"], ["zz"]]);
  probe(handle).debugWriteSelection({ lo: 5, hi: 8 }); // the anchor in "cd", the focus in "ef"
  const cd = groups()[0]!.children[1]!;
  const group = cd.parentNode;
  handle.redo(); // the block comes back after "cd": five in a group of two is cut, and "cd" moves
  expect(shape()).toEqual([["ab", "cd"], ["", "ef", "gh"], ["zz"]]);
  expect(cd.parentNode).not.toBe(group);
  expect(handle.selectionOffsets()).toEqual({ from: 5, to: 9 });
});

// A native split of a group the editor did not intercept clones it, attributes and all.
test("a group the browser cloned with its near mark is unmarked when the caret leaves", async () => {
  handle = mount(root, doc(...paragraphs(10)), { groups: { size: 2 } });
  probe(handle).debugWriteSelection({ lo: 16, hi: 16 }); // in "p5", the third group
  selectionMoved();
  const third = groups()[2]!;
  const clone = third.cloneNode(false) as HTMLElement;
  third.after(clone);
  clone.append(root.querySelector('[data-z="a:50"]')!);
  await Promise.resolve();
  // The caret goes far away before any pass, a remote edit redraws, and the caret moves again.
  probe(handle).debugWriteSelection({ lo: 28, hi: 28 }); // in "p9"
  selectionMoved();
  handle.applyExternal(tx({ origin: "remote", peer: "peer" }, spliceAt(handle.getDoc(), 1, 0, [text(pid("peer", 1_000_000), "x")])));
  probe(handle).debugWriteSelection({ lo: 2, hi: 2 }); // in "p0"
  selectionMoved();
  expect(clone.isConnected).toBe(true);
  expect(clone.hasAttribute("data-z-near")).toBe(false);
});

// jsdom fires no selectionchange, as a frame may paint before the browser's does.
test("a written selection marks its groups near before any selectionchange", () => {
  handle = mount(root, doc(...paragraphs(10)), { groups: { size: 2 } });
  probe(handle).debugWriteSelection({ lo: 16, hi: 16 }); // in "p5", the third group
  expect(nearFlags()).toEqual([false, true, true, true, false]);
  probe(handle).debugWriteSelection({ lo: 1, hi: 28 }); // a range whose focus is in "p9"
  expect(nearFlags()).toEqual([false, false, false, true, true]);
});

// The near marker is the mount's own write, not the browser's.
test("the near marker written on a group is not an escape", async () => {
  handle = mount(root, doc(...paragraphs(4)), { groups: { size: 2 } });
  groups()[0]!.setAttribute("data-z-near", "");
  await settle();
  expect(probe(handle).escapes()).toBe(0);
});

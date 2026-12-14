// @vitest-environment jsdom
import { expect, test } from "vitest";
import { applyOp, marker, pid, spliceAt, sumTree, text, type Doc, type Run } from "@zettel/model";
import { kit } from "@zettel/kit";
import { projector } from "@zettel/test-islands/bound";
import { redraw, type Drawn } from "./reconcile.js";
import { viewsByType } from "./render.js";

// What a grouped redraw does at the top level for each kind of edit: where a block lands, what
// moves, and which part of a cut group stays. The random differential is in redraw.test.ts.

const byType = viewsByType(kit.views);
// Block i's marker is at offset 4i, its text "abc" at 4i+1 to 4i+3.
const paragraphs = (n: number): Doc => {
  const runs: Run[] = [];
  for (let i = 0; i < n; i++) runs.push(marker(pid("a", i * 100), "paragraph"), text(pid("a", i * 100 + 1), "abc"));
  return { store: sumTree(runs), markOps: [] };
};

const sizes = (root: HTMLElement): number[] => [...root.children].map((g) => g.children.length);

// A grouped root, and a step that applies an op and redraws, returning the top-level records.
const drawn = (n: number, size: number) => {
  const p = projector();
  let d = paragraphs(n);
  const root = document.createElement("div");
  let last: Drawn = redraw(root, p.project(d), undefined, byType, false, { size, focus: null }).drawn;
  const observer = new MutationObserver(() => {});
  observer.observe(root, { childList: true, subtree: true });
  let step = 0;
  const edit = (op: (d: Doc, id: ReturnType<typeof pid>) => ReturnType<typeof spliceAt>, focus: Node | null = null, whole = false): MutationRecord[] => {
    d = applyOp(d, op(d, pid("u", 1_000_000 + 10 * step++))); // room for an op's three ids
    last = redraw(root, p.project(d), last, byType, whole, { size, focus }).drawn;
    return observer.takeRecords().filter((m) => m.target === root || (m.target as Element).parentNode === root);
  };
  const block = (i: number): HTMLElement => root.querySelector<HTMLElement>(`[data-z="a:${i * 100}"]`)!;
  return { root, edit, block };
};

test("a first draw fills groups of the size in order, the last holding the rest", () => {
  const { root } = drawn(250, 100);
  expect(sizes(root)).toEqual([100, 100, 50]);
  expect([...root.children].every((g) => g.hasAttribute("data-z-group"))).toBe(true);
});

test("a typed key makes no top-level change, Enter adds to its own group's tail, and a join takes one block", () => {
  const { root, edit, block } = drawn(6, 3);
  expect(sizes(root)).toEqual([3, 3]);
  expect(edit((d, id) => spliceAt(d, 9, 0, [text(id, "x")]))).toEqual([]);
  // Enter at the end of block 2 ("xabc"), the last of the first group: the new block joins that group.
  const enter = edit((d, id) => spliceAt(d, 13, 0, [marker(id, "paragraph")]));
  expect(enter.map((m) => [m.addedNodes.length, m.removedNodes.length])).toEqual([[1, 0]]);
  expect(enter[0]!.target).toBe(root.children[0]);
  expect(sizes(root)).toEqual([4, 3]);
  // Join block 3 into the new block: block 3's marker goes, and only its element leaves.
  const join = edit((d, id) => spliceAt(d, 14, 1, undefined, undefined, undefined, id));
  expect(join.map((m) => [m.addedNodes.length, m.removedNodes.length])).toEqual([[0, 1]]);
  expect(block(3)).toBeNull();
  expect(sizes(root)).toEqual([4, 2]);
});

test("a group a join empties leaves", () => {
  const { root, edit } = drawn(3, 1);
  expect(sizes(root)).toEqual([1, 1, 1]);
  edit((d, id) => spliceAt(d, 4, 1, undefined, undefined, undefined, id));
  expect(sizes(root)).toEqual([1, 1]);
});

test("a cut keeps the run holding the focus in its group, and moves the placed blocks' side out", () => {
  const { root, edit, block } = drawn(4, 2);
  const first = root.children[0]!;
  // Three blocks after block 0 make the first group five, over twice two. The focus, block 1, is
  // after them: the group keeps them and block 1, and block 0 alone moves out before it.
  edit((d, id) => spliceAt(d, 4, 0, [marker(id, "paragraph"), marker(pid(id.peer, id.counter + 1), "paragraph"), marker(pid(id.peer, id.counter + 2), "paragraph")]), block(1));
  expect(sizes(root)).toEqual([1, 4, 2]);
  expect(block(1).parentNode).toBe(first);
  expect(root.children[1]).toBe(first);
  expect(block(0).parentNode).toBe(root.children[0]);
});

// A cut put off until a pass with no anchor in the way could wait for ever: later passes tidy only
// the groups around their own run. Moving the anchor is safe, since every path that redraws writes
// the selection after it (mount.ts).
test("a cut is made in the pass that overfills a group, whichever part holds the anchor", () => {
  const { root, edit, block } = drawn(4, 2);
  // The focus is in block 1; the anchor, in block 0, is no longer the pass's to protect.
  edit((d, id) => spliceAt(d, 4, 0, [marker(id, "paragraph"), marker(pid(id.peer, id.counter + 1), "paragraph"), marker(pid(id.peer, id.counter + 2), "paragraph")]), block(1));
  expect(sizes(root)).toEqual([1, 4, 2]);
  expect(block(1).parentNode).toBe(root.children[1]);
});

// Nodes the browser leaves in a group that are not blocks: Chrome's `<br>` in an emptied editable
// div, a stray text node. Each pass is whole, as after any structural change the browser made.
const removedBlocks = (records: MutationRecord[], blocks: HTMLElement[]): Node[] =>
  records.flatMap((m) => [...m.removedNodes]).filter((n) => blocks.includes(n as HTMLElement));
const shape = (root: HTMLElement): string => [...root.children].map((g) =>
  `[${[...g.childNodes].map((c) => c instanceof Element ? (c.getAttribute("data-z") ?? c.nodeName) : JSON.stringify(c.textContent)).join(" ")}]`).join(" ");

test("a group the browser left holding only a <br> leaves, and no block after it moves", () => {
  const { root, edit, block } = drawn(6, 2);
  block(2).remove();
  block(3).remove();
  root.children[1]!.append(document.createElement("br"));
  const later = [block(4), block(5)];
  const records = edit((d, id) => spliceAt(d, 1, 0, [text(id, "x")]), null, true);
  expect(removedBlocks(records, later)).toEqual([]);
  expect(shape(root)).toBe("[a:0 a:100 a:200 a:300] [a:400 a:500]");
});

test("a stray text node at a group's start moves no block", () => {
  const { root, edit, block } = drawn(6, 2);
  root.children[1]!.prepend(document.createTextNode("\n"));
  const later = [block(2), block(3), block(4), block(5)];
  const records = edit((d, id) => spliceAt(d, 1, 0, [text(id, "x")]), null, true);
  expect(removedBlocks(records, later)).toEqual([]);
  expect(shape(root)).toBe('[a:0 a:100] ["\\n" a:200 a:300] [a:400 a:500]');
});

// @vitest-environment jsdom
//
// A cut moves as few blocks the edit did not touch as it can. A moved block is detached: an iframe
// island in it reloads and a Range a host keeps over it collapses, on an edit that never touched
// it. Each scenario counts the blocks that were in the document before the edit, are in it after,
// and were taken out and put back during it; an ungrouped mount moves none of them in any of these
// scenarios, so every one counted is the cut's.
//
// The documents are sum trees: a `doc(...)` array store makes the projector hand back new nodes for
// every block, so every edit redraws every block's text and collapses every Range on its own.
import { test, expect, afterEach } from "vitest";
import { marker, pid, spliceAt, sumTree, text, tx, type Doc, type Run } from "@zettel/model";
import type { MountHandle } from "./mount.js";
import { mount } from "@zettel/test-islands/bound";
import { probe } from "./testing.js";

let root: HTMLElement;
let handle: MountHandle | undefined;
afterEach(() => {
  handle?.destroy();
  handle = undefined;
  root.remove();
});

// 300 blocks of "abcd": block i's marker is at 5i, its text at 5i+1 to 5i+4, its end at 5i+5. At
// size 100 the first draw makes three groups of 100.
const doc300 = (): Doc => {
  const runs: Run[] = [];
  for (let i = 0; i < 300; i++) runs.push(marker(pid("a", i * 10), "paragraph"), text(pid("a", i * 10 + 1), "abcd"));
  return { store: sumTree(runs), markOps: [] };
};

const blocks = (): Element[] => [...root.querySelectorAll("[data-z]")];
const groupCount = (): number => root.querySelectorAll(":scope > [data-z-group]").length;
const enter = (): void => { root.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertParagraph", cancelable: true, bubbles: true })); };
const paste = (plain: string): void => {
  const event = new InputEvent("beforeinput", { inputType: "insertFromPaste", cancelable: true, bubbles: true });
  Object.defineProperty(event, "dataTransfer", { value: { getData: (type: string) => (type === "text/plain" ? plain : "") } });
  root.dispatchEvent(event);
};
const caret = (at: number): void => probe(handle!).debugWriteSelection({ lo: at, hi: at });
const caretAtEnd = (el: Element): void => {
  let last: Text | null = null;
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n !== null; n = walk.nextNode()) last = n as Text;
  if (last === null) document.getSelection()!.collapse(el, 0);
  else document.getSelection()!.collapse(last, last.length);
};

// Mounts the 300 blocks at size 100 and returns `moved(edit)`: how many blocks the edit did not
// touch it took out and put back.
const grouped = () => {
  root = document.body.appendChild(document.createElement("div"));
  handle = mount(root, doc300(), { groups: { size: 100 } });
  const observer = new MutationObserver(() => {});
  observer.observe(root, { childList: true, subtree: true });
  return (edit: () => void): number => {
    observer.takeRecords();
    const before = new Set(blocks());
    edit();
    const removed = new Set<Node>();
    for (const m of observer.takeRecords()) for (const n of m.removedNodes) removed.add(n);
    return [...removed].filter((n) => before.has(n as Element) && n.isConnected).length;
  };
};

// Group 1 (blocks 100 to 199) filled to 200, twice the size, by 100 Enters at its last block: the
// new blocks follow it in its group and nothing is cut.
const fillGroup1 = (): void => {
  caret(5 * 199 + 5);
  for (let i = 0; i < 100; i++) enter();
};

const times = (n: number, moved: (edit: () => void) => number, edit: () => void): number => {
  let total = 0;
  for (let i = 0; i < n; i++) total += moved(edit);
  return total;
};

test.fails("300 Enters at the last block of a group with a group after it move no block they did not touch", () => {
  const moved = grouped();
  caret(5 * 199 + 5);
  expect(times(300, moved, enter)).toBe(0);
  expect(groupCount()).toBe(4);
});

// The first overfill moves the 50 blocks after the caret once; the caret is then at its group's
// end, and every later overfill moves only the new blocks.
test.fails("300 Enters in the middle of a group move the 50 blocks after the caret once", () => {
  const moved = grouped();
  caret(5 * 149 + 5);
  expect(times(300, moved, enter)).toBe(50);
  expect(groupCount()).toBe(5);
});

test.fails("300 blocks a peer inserts one after another in the caret's group move the 29 blocks after them once", () => {
  const moved = grouped();
  caret(5 * 120 + 3);
  let at = 5 * 170 + 5;
  const total = times(300, moved, () => {
    const c = 1_000_000 + 10 * ((at - (5 * 170 + 5)) / 2);
    handle!.applyExternal(tx({ origin: "remote", peer: "peer" }, spliceAt(handle!.getDoc(), at, 0, [marker(pid("peer", c), "paragraph"), text(pid("peer", c + 1), "r")])));
    at += 2;
  });
  expect(total).toBe(29);
  expect(groupCount()).toBe(5);
});

// The caret is in group 1's 151st block, an empty one from the fill (its marker at 1050): the cut
// keeps the 151 blocks up to the pasted ones and moves the 49 after them.
test.fails("a paste of 50 lines late in a full group moves only the 49 blocks after it", () => {
  const moved = grouped();
  fillGroup1();
  caret(1050 + 1);
  expect(moved(() => paste(Array.from({ length: 50 }, (_, i) => `l${i}`).join("\n")))).toBe(49);
  expect(groupCount()).toBe(4);
});

// Each Enter at the full group's last block puts one new block out of the group. The new blocks
// join the small group after it, so they fill a few groups instead of opening one each.
test.fails("300 Enters each at the same block, the last of a full group, move no block and open at most 15 groups", () => {
  const moved = grouped();
  fillGroup1();
  const heading = blocks()[299]!;
  expect(times(300, moved, () => { caretAtEnd(heading); enter(); })).toBe(0);
  expect(groupCount()).toBeLessThanOrEqual(15);
});

// Passes on main as well: it holds the group count where a cut that pushed the one block after
// the caret out of a full group, every Enter, would open a group of one each time (303 groups).
test("passes on main too: 300 Enters each at a full group's second-to-last block keep 9 groups", () => {
  const moved = grouped();
  fillGroup1();
  const total = times(300, moved, () => {
    const kids = [...(blocks()[150]!.parentNode as Element).children];
    caretAtEnd(kids[kids.length - 2]!);
    enter();
  });
  expect(total).toBe(303);
  expect(groupCount()).toBe(9);
});

// A Range a host keeps (a comment highlight, a saved selection) over "bc" in each of group 1's
// first 100 blocks, made after the fill's edits: the Enter that overfills the group cuts it, and
// every Range still covers its "bc".
test.fails("a host Range over an untouched block survives the cut a tail Enter makes", () => {
  const moved = grouped();
  fillGroup1();
  const held = blocks().slice(100, 200).map((el) => {
    const t = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode() as Text;
    const range = document.createRange();
    range.setStart(t, 1);
    range.setEnd(t, 3);
    return { t, range };
  });
  const count = moved(enter);
  expect(held.filter(({ t, range }) => range.startContainer === t && range.startOffset === 1 && range.endContainer === t && range.endOffset === 3).length).toBe(100);
  expect(count).toBe(0);
});

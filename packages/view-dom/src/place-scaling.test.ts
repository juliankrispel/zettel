// @vitest-environment jsdom
import { afterEach, expect, test } from "vitest";
import { marker, offsetOf, pid, sumTree, text, type Doc, type PositionId, type Run } from "@zettel/model";
import { mount } from "@zettel/test-islands/bound";
import type { MountHandle } from "./index.js";
import { probe } from "./testing.js";

// A key whose commands ask where a block is drawn (its parent, its children, whether it is drawn)
// costs the same at every document size. Counted, not timed: the drawn blocks the commands' block
// handles read, for Enter in a paragraph, Enter in a list item and Backspace at a paragraph's
// start, in documents of 8 to 8,000 paragraphs with one list in the middle.

const SIZES = [8, 80, 800, 8_000] as const;
const BOUND = 16;

const para = (i: number): PositionId => pid("p", i * 20 + 1);
const ITEM_TEXT = pid("l", 2);

// `n` paragraphs of "hello world", with a list of one item after the middle one.
const documentOf = (n: number): Doc => {
  const runs: Run[] = [];
  for (let i = 0; i < n; i++) {
    runs.push(marker(pid("p", i * 20), "paragraph"), text(para(i), "hello world"));
    if (i === n >> 1) runs.push(marker(pid("l", 0), "list"), marker(pid("l", 1), "list-item", {}, pid("l", 0)), text(ITEM_TEXT, "an item"));
  }
  return { store: sumTree(runs), markOps: [] };
};

let handle: MountHandle | undefined;
let root: HTMLElement | undefined;
afterEach(() => { handle?.destroy(); handle = undefined; root?.remove(); root = undefined; window.getSelection()?.removeAllRanges(); });

const caretAt = (h: MountHandle, id: PositionId, k: number): void => {
  const at = offsetOf(h.getDoc(), id)! + k;
  probe(h).debugWriteSelection({ lo: at, hi: at });
};
const enter = (on: HTMLElement): void => { on.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertParagraph", cancelable: true, bubbles: true })); };
const backspace = (on: HTMLElement): void => { on.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", cancelable: true, bubbles: true })); };

// The drawn blocks read for one key, and whether its commands were asked at all.
const cost = (h: MountHandle, press: () => void): { visits: number; asked: boolean } => {
  const p = probe(h), visits = p.placeVisits(), states = p.states();
  press();
  return { visits: p.placeVisits() - visits, asked: p.states() > states };
};

const sweep = SIZES.map((n) => ({ n, keys: undefined as undefined | Record<string, { visits: number; asked: boolean }> }));
const measure = (n: number) => {
  root = document.body.appendChild(document.createElement("div"));
  const h = (handle = mount(root, documentOf(n)));
  const mid = n >> 1;
  caretAt(h, para(mid - 1 < 0 ? 0 : mid - 1), 5);
  const paragraphEnter = cost(h, () => enter(root!));
  caretAt(h, ITEM_TEXT, 3);
  const listItemEnter = cost(h, () => enter(root!));
  caretAt(h, para(mid + 2 < n ? mid + 2 : n - 1), 0);
  const join = cost(h, () => backspace(root!));
  handle.destroy(); handle = undefined; root.remove(); root = undefined;
  return { "Enter in a paragraph": paragraphEnter, "Enter in a list item": listItemEnter, "Backspace at a paragraph's start": join };
};

test("a state a host holds still says where its blocks were drawn after a later edit", () => {
  root = document.body.appendChild(document.createElement("div"));
  const h = (handle = mount(root, documentOf(8)));
  caretAt(h, ITEM_TEXT, 3);
  const held = h.state()!;
  const item = held.selection.kind === "cursor" ? held.selection.block : undefined;
  expect(item?.type).toBe("list-item");
  expect(item!.parent?.type).toBe("list"); // asked once while its tree is the projector's last
  caretAt(h, para(0), 5);
  enter(root);
  expect(item!.parent?.type).toBe("list");
  expect(item!.parent?.children.map((c) => c.id)).toEqual([item!.id]);
});

// The handles read the root tree's places from the session projector's maps (`placesOf`), so a
// key reads its block and the blocks it asks about. Indexing every drawn block in one walk, as
// they did before, read 8,002, 8,003 and 8,004 blocks at 8,000 paragraphs.
for (const name of ["Enter in a paragraph", "Enter in a list item", "Backspace at a paragraph's start"] as const) {
  test(`${name}: reads a bounded number of drawn blocks at every size`, () => {
    for (const s of sweep) s.keys ??= measure(s.n);
    const counts = sweep.map((s) => ({ n: s.n, ...s.keys![name] }));
    const line = counts.map((c) => `${c.n}:${c.visits}`).join(" ");
    for (const c of counts) expect(c.asked, `n=${c.n}: the key's commands were asked`).toBe(true);
    for (const c of counts) expect(c.visits, `n=${c.n}: ${line}`).toBeLessThanOrEqual(BOUND);
  }, 120_000);
}

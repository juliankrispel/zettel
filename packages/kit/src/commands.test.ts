// @vitest-environment jsdom
// The kit's Mod-k and Tab where core's commands meet them. Core's commands (toggleMark, setMark,
// keymap, insertBlock and the other helpers) are in packages/view-dom/src/commands.test.ts.
import { afterEach, beforeEach, expect, test } from "vitest";
import { createSchema, defineBlock, doc, marker, offsetOf, pid, text, type Doc } from "@zettel/model";
import { builtinIslandsForTest, figureIsland, testSchema } from "@zettel/test-islands";
import type { MountHandle } from "@zettel/view-dom";
import { probe } from "@zettel/view-dom/testing";
import { mount } from "@zettel/test-islands/bound";
import { keymap, type Keymap } from "@zettel/editor";
import { bindings, kit, promptLink } from "./index.js";

// The kit's keys without its Markdown typing.
const defaultKeys: readonly Keymap[] = [keymap(bindings)];

const oneBlock = (s: string): Doc => doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), s));

let root: HTMLElement;
let handle: MountHandle | undefined;
beforeEach(() => { root = document.createElement("div"); document.body.appendChild(root); });
afterEach(() => { handle?.destroy(); handle = undefined; root.remove(); });

const start = (d: Doc, opts: Parameters<typeof mount>[2]): MountHandle => {
  handle?.destroy();
  handle = mount(root, d, opts);
  return handle;
};
const h = (): MountHandle => {
  if (handle === undefined) throw new Error("nothing mounted");
  return handle;
};

// A character offset into `host`'s text, as a DOM point.
const pointIn = (host: Element, at: number): [Node, number] => {
  const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
  let left = at;
  for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) {
    const len = (n as Text).data.length;
    if (left <= len) return [n, left];
    left -= len;
  }
  throw new Error(`no text at ${at}`);
};
const select = (anchor: number, focus = anchor, host: Element = root): void => {
  const [an, ao] = pointIn(host, anchor);
  const [fn, fo] = pointIn(host, focus);
  window.getSelection()!.setBaseAndExtent(an, ao, fn, fo);
};
const press = (key: string, shiftKey = false, on: Element = root): KeyboardEvent => {
  const e = new KeyboardEvent("keydown", { key, ctrlKey: true, shiftKey, cancelable: true, bubbles: true });
  on.dispatchEvent(e);
  return e;
};

test("Mod-k on a schema without link does not prompt", () => {
  let prompts = 0;
  const bare = createSchema({ name: "bare", version: 1, textBlock: "paragraph", use: [defineBlock("paragraph")] });
  start(oneBlock("hello"), { schema: bare, views: [], keys: [keymap({ "Mod-k": [promptLink(() => { prompts++; return "https://x"; })] }), ...defaultKeys] });
  select(0, 5);
  const before = h().getDoc();
  expect(press("k").defaultPrevented).toBe(true);
  expect(prompts).toBe(0);
  expect(h().getDoc()).toBe(before);
});

const LIST = pid("l", 0), ITEM_A = pid("a", 0), ITEM_B = pid("b", 0);

test("Tab on a selected island in a list item nests the item and keeps the island selected", () => {
  const FIG = pid("f", 0);
  handle = mount(root, doc(
    marker(LIST, "list"), marker(ITEM_A, "list-item", {}, LIST), text(pid("a", 1), "aa"),
    marker(ITEM_B, "list-item", {}, LIST), figureIsland(FIG, doc(marker(pid("mm", 0), "paragraph")), doc(marker(pid("cm", 0), "paragraph"))), text(pid("b", 1), "bb"),
  ), { views: [...kit.views, ...builtinIslandsForTest], schema: testSchema, keys: defaultKeys });
  const at = offsetOf(h().getDoc(), FIG)!;
  probe(h()).debugWriteSelection({ lo: at, hi: at + 1 });
  root.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", cancelable: true, bubbles: true }));
  const moved = offsetOf(h().getDoc(), FIG)!;
  expect([moved > at, h().selectionOffsets()]).toEqual([true, { from: moved, to: moved + 1 }]);
});

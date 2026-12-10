// @vitest-environment jsdom
// Core's side of Tab: what mount asks the keymaps. The kit's Tab, Shift-Tab, Backspace and Enter on
// lists are in packages/kit/src/indent.test.ts.
import { afterEach, beforeEach, expect, test } from "vitest";
import { probe } from "./testing.js";
import { doc, marker, pid, text, type Doc } from "@zettel/model";
import { builtinIslandsForTest, testSchema } from "@zettel/test-islands";
import type { MountHandle } from "./mount.js";
import { mount } from "@zettel/test-islands/bound";
import { kit } from "@zettel/kit";

let root: HTMLElement;
let handle: MountHandle | undefined;
beforeEach(() => { root = document.body.appendChild(document.createElement("div")); });
afterEach(() => { handle?.destroy(); handle = undefined; root.remove(); window.getSelection()?.removeAllRanges(); });

const h = (): MountHandle => {
  if (handle === undefined) throw new Error("nothing mounted");
  return handle;
};
const start = (d: Doc, opts: Parameters<typeof mount>[2] = {}): MountHandle => {
  handle?.destroy();
  handle = mount(root, d, { views: [...kit.views, ...builtinIslandsForTest], schema: testSchema, ...opts });
  return handle;
};
const select = (lo: number, hi = lo, backward = false): void => probe(h()).debugWriteSelection(backward ? { lo, hi, backward } : { lo, hi });
const key = (k: string, init: KeyboardEventInit = {}): KeyboardEvent => {
  const e = new KeyboardEvent("keydown", { key: k, cancelable: true, bubbles: true, ...init });
  root.dispatchEvent(e);
  return e;
};

const L = pid("l", 0), A = pid("a", 0), B = pid("b", 0), C = pid("c", 0), D = pid("d", 0);
const item = (id: typeof A, s: string, parent = L) => [marker(id, "list-item", {}, parent), ...(s === "" ? [] : [text(pid(id.peer, 1), s)])];

// list [ "aa", "bb", "cc", "dd" ]: aa 2..4, bb 5..7, cc 8..10, dd 11..13.
const fourItems = (kind = "list"): Doc => doc(marker(L, kind), ...item(A, "aa"), ...item(B, "bb"), ...item(C, "cc"), ...item(D, "dd"));

test("Tab while composing asks no command and is not prevented", () => {
  const d = fourItems();
  start(d);
  select(6);
  expect([key("Tab", { isComposing: true }).defaultPrevented, h().getDoc(), probe(h()).bailed()]).toEqual([false, d, 0]);
});

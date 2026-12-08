// @vitest-environment jsdom
// Core's side of Tab and Enter: what mount asks the keymaps, and what it does with none. The kit's
// Tab, Shift-Tab, Backspace and Enter on lists are in packages/kit/src/indent.test.ts.
import { afterEach, beforeEach, expect, test } from "vitest";
import { doc, marker, pid, text, type Doc, type Schema } from "@zettel/model";
import { project } from "@zettel/projection";
import { builtinIslandsForTest, testSchema } from "@zettel/test-islands";
import type { MountHandle } from "./mount.js";
import { mount } from "@zettel/test-islands/bound";
import { kit } from "@zettel/kit";
import { keymap } from "./commands.js";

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
const select = (lo: number, hi = lo, backward = false): void => h().debugWriteSelection(backward ? { lo, hi, backward } : { lo, hi });
const key = (k: string, init: KeyboardEventInit = {}): KeyboardEvent => {
  const e = new KeyboardEvent("keydown", { key: k, cancelable: true, bubbles: true, ...init });
  root.dispatchEvent(e);
  return e;
};
const enter = (): InputEvent => {
  const e = new InputEvent("beforeinput", { inputType: "insertParagraph", cancelable: true, bubbles: true });
  root.dispatchEvent(e);
  return e;
};
// The drawn structure: each block as `type "text"`, children indented under it.
const shape = (d: Doc = h().getDoc(), schema: Schema = testSchema): string => {
  const out: string[] = [];
  const walk = (nodes: readonly { blockType?: string; kind: string; inline?: readonly { kind: string; text?: string }[]; children: readonly unknown[] }[], depth: number): void => {
    for (const n of nodes) {
      const own = (n.inline ?? []).map((i) => (i.kind === "text" ? i.text : `[${i.kind}]`)).join("");
      out.push(`${"  ".repeat(depth)}${n.blockType ?? n.kind}${own === "" ? "" : ` "${own}"`}`);
      walk(n.children as typeof nodes, depth + 1);
    }
  };
  walk(project(d, undefined, { schema }).children, 0);
  return out.join("\n");
};

const L = pid("l", 0), A = pid("a", 0), B = pid("b", 0), C = pid("c", 0), D = pid("d", 0);
const item = (id: typeof A, s: string, parent = L) => [marker(id, "list-item", {}, parent), ...(s === "" ? [] : [text(pid(id.peer, 1), s)])];

// list [ "aa", "bb", "cc", "dd" ]: aa 2..4, bb 5..7, cc 8..10, dd 11..13.
const fourItems = (kind = "list"): Doc => doc(marker(L, kind), ...item(A, "aa"), ...item(B, "bb"), ...item(C, "cc"), ...item(D, "dd"));

test("Tab while composing asks no command and is not prevented", () => {
  const d = fourItems();
  start(d);
  select(6);
  expect([key("Tab", { isComposing: true }).defaultPrevented, h().getDoc(), h().bailed()]).toEqual([false, d, 0]);
});

test("Enter at a cursor on a surface hiding a block asks the keymap", () => {
  const asked: number[] = [];
  const keys = [keymap({ Enter: [() => { asked.push(1); return null; }] })];
  // Nothing hidden: "aa" 2..4. A heading-3 hidden before the list: "aa" 4..6.
  start(doc(marker(L, "list"), ...item(A, "aa")), { showBlock: (t) => t !== "heading-3", keys });
  select(3);
  enter();
  const shown = asked.length;
  start(doc(marker(pid("h", 0), "heading-3"), text(pid("h", 1), "h"), marker(L, "list"), ...item(A, "aa")), { showBlock: (t) => t !== "heading-3", keys });
  select(6);
  enter();
  const atCursor = asked.length - shown;
  // A range inside the item is asked.
  select(5, 6);
  enter();
  expect([shown, atCursor, asked.length - shown - atCursor]).toEqual([1, 1, 1]);
});

// A heading-3 the surface hides, then `rest`: "h" is 1..2, so `rest` starts at 2.
const hiding = (...rest: Parameters<typeof doc>): Doc => doc(marker(pid("h", 0), "heading-3"), text(pid("h", 1), "h"), ...rest);
const hide = { showBlock: (t: string) => t !== "heading-3" };

test("the same Enter with no keymap, the path every caret on such a surface took before, splits to a paragraph", () => {
  start(hiding(marker(L, "list"), ...item(A, "aa")), { ...hide, keys: [] });
  select(5);
  expect(enter().defaultPrevented).toBe(true);
  expect(shape()).toBe('heading-3 "h"\nlist\n  list-item "a"\nparagraph "a"');
});

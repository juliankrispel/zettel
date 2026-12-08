// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test } from "vitest";
import { attributesAt, createSchema, defineBlock, defineMark, doc, marker, materialize, pid, text } from "@zettel/model";
import { marks as defaultMarks } from "@zettel/kit";
import type { MountHandle } from "./mount.js";
import { mount } from "@zettel/test-islands/bound";
import { toggleMark } from "./commands.js";

// A mark toggled through the mount is written with the edge rule of the mount's schema. Under
// the default schema bold expands, so typing at its end grows it; under `fixedBold` it does not.

const fixedBold = createSchema({
  name: "fixed-bold", version: 1, textBlock: "paragraph",
  use: [defineBlock("paragraph"), defineMark("bold", { expands: false })],
});

const oneBlockDoc = () => doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "hello"));

let root: HTMLElement;
let handle: MountHandle | undefined;
beforeEach(() => { root = document.createElement("div"); document.body.appendChild(root); });
afterEach(() => { handle?.destroy(); handle = undefined; root.remove(); });

// Selection walks text nodes: a marked range's text sits inside its wrapper element.
const domPointAt = (p: Element, charOffset: number): { node: Node; offset: number } => {
  const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
  let remaining = charOffset;
  let last: Text | null = null;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const t = node as Text;
    if (remaining <= t.data.length) return { node: t, offset: remaining };
    remaining -= t.data.length;
    last = t;
  }
  if (last) return { node: last, offset: last.data.length };
  throw new Error("expected the <p> to have a text child");
};

const select = (from: number, to: number): void => {
  const p = root.querySelector("p");
  if (!p) throw new Error("expected a rendered <p>");
  const start = domPointAt(p, from), end = domPointAt(p, to);
  const range = document.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
};

const type = (data: string): void => {
  root.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data, cancelable: true, bubbles: true }));
};

// Bold "hello" through the mount, then type "x" at the end of the mark. Model offsets: the
// marker is 0, "hello" is 1..5, the typed "x" lands at 6.
const toggleThenTypeAtEnd = (opts?: Parameters<typeof mount>[2]): { boldX: unknown; text: string } => {
  handle = mount(root, oneBlockDoc(), opts);
  select(0, 5);
  handle.run(toggleMark(defaultMarks.bold));
  expect(attributesAt(handle.getDoc(), 5)["bold"]).toBe(true);
  select(5, 5);
  type("x");
  const d = handle.getDoc();
  return { boldX: attributesAt(d, 6)["bold"], text: materialize(d) };
};

test("under the default schema, typing at a toggled bold's end grows it", () => {
  const r = toggleThenTypeAtEnd();
  expect(r.text).toBe(" hellox");
  expect(r.boldX).toBe(true);
});

test("under a schema whose bold does not expand, typing at a toggled bold's end does not grow it", () => {
  const r = toggleThenTypeAtEnd({ schema: fixedBold });
  expect(r.text).toBe(" hellox");
  expect(r.boldX).toBeUndefined();
});

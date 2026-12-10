// @vitest-environment jsdom
// LIVE CO-TYPING, the caret leg: `MountHandle.refresh()` is the PRESENTATION path -- it
// recomputes decorations and reconciles the DOM without producing a transaction. Remote
// cursor/selection presence frames drive it, so it fires whenever a PEER MERELY MOVES
// THEIR CURSOR -- far more often than a remote edit does, and precisely while the local
// user is typing.
//
// `applyExternal` protects the local caret with the anchor snapshot/restore
// (mount.applyExternal.test.ts). `refresh()` reconciles the SAME DOM: when a decoration's
// range changes, the block's inline shape changes, and reconcileBlockInto removes and
// re-appends the stale inline nodes -- which collapses any live Range anchored inside
// them. Without the same snapshot/restore, a peer's cursor drifting through the paragraph
// you are typing in silently drops your caret.
import { test, expect, beforeEach, afterEach } from "vitest";
import { probe } from "./testing.js";
import { doc, marker, text, pid, type Doc } from "@zettel/model";
import type { Decoration } from "@zettel/projection";
import type { MountHandle } from "./mount.js";
import { mount } from "@zettel/test-islands/bound";

const oneBlockDoc = (str: string): Doc => doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), str));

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

const domPointAt = (el: Element, charOffset: number): { node: Node; offset: number } => {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let remaining = charOffset;
  let node = walker.nextNode();
  let last: Text | null = null;
  while (node) {
    const t = node as unknown as Text;
    const len = t.data.length;
    if (remaining <= len) return { node: t, offset: remaining };
    remaining -= len;
    last = t;
    node = walker.nextNode();
  }
  if (last) return { node: last, offset: last.data.length };
  throw new Error("expected an element with a text child");
};

const selectAt = (el: Element, loChar: number, hiChar: number = loChar): void => {
  const a = domPointAt(el, loChar);
  const b = domPointAt(el, hiChar);
  const range = document.createRange();
  range.setStart(a.node, a.offset);
  range.setEnd(b.node, b.offset);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
};

test("caret preserved: a remote cursor frame repainting decorations leaves the local caret where it was", () => {
  // marker at offset 0, "abcdefgh" at offsets 1..8.
  let remote: readonly Decoration[] = [];
  handle = mount(root, oneBlockDoc("abcdefgh"), { peer: "user", decorations: () => remote });
  const p = root.querySelector("p")!;
  selectAt(p, 4); // model offset 5 ("abcd|efgh")

  // A peer's cursor lands mid-paragraph. Same doc, new decoration -- this is the ONLY
  // thing that changed, and it must not disturb the local caret.
  remote = [{ from: 2, to: 4, className: "remote-selection" }];
  handle.refresh();

  const sel = window.getSelection()!;
  expect(sel.rangeCount, "the local selection must survive a presence repaint").toBe(1);
  expect(probe(handle).debugResolveDomPoint(sel.anchorNode!, sel.anchorOffset)).toBe(5);
});

test("caret preserved: a remote selection frame clearing again leaves the local caret where it was", () => {
  let remote: readonly Decoration[] = [{ from: 2, to: 4, className: "remote-selection" }];
  handle = mount(root, oneBlockDoc("abcdefgh"), { peer: "user", decorations: () => remote });
  const p = root.querySelector("p")!;
  selectAt(p, 4);

  // The peer disconnects; their decoration goes away. Inline shape changes back.
  remote = [];
  handle.refresh();

  const sel = window.getSelection()!;
  expect(sel.rangeCount, "the local selection must survive a presence repaint").toBe(1);
  expect(probe(handle).debugResolveDomPoint(sel.anchorNode!, sel.anchorOffset)).toBe(5);
});

test("range selection preserved: a presence repaint under a live non-collapsed selection keeps both edges", () => {
  let remote: readonly Decoration[] = [];
  handle = mount(root, oneBlockDoc("abcdefgh"), { peer: "user", decorations: () => remote });
  const p = root.querySelector("p")!;
  selectAt(p, 3, 6); // model offsets 4..7 ("abc[def]gh")

  remote = [{ from: 1, to: 2, className: "remote-selection" }];
  handle.refresh();

  const sel = window.getSelection()!;
  expect(sel.rangeCount).toBe(1);
  expect(probe(handle).debugResolveDomPoint(sel.anchorNode!, sel.anchorOffset)).toBe(4);
  expect(probe(handle).debugResolveDomPoint(sel.focusNode!, sel.focusOffset)).toBe(7);
});

test("a presence repaint with no local selection does not manufacture one", () => {
  let remote: readonly Decoration[] = [];
  handle = mount(root, oneBlockDoc("abcdefgh"), { peer: "user", decorations: () => remote });
  window.getSelection()!.removeAllRanges();

  remote = [{ from: 2, to: 4, className: "remote-selection" }];
  handle.refresh();

  expect(window.getSelection()!.rangeCount, "presence must never steal focus into the body").toBe(0);
});

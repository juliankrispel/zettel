// @vitest-environment jsdom
// The document's end as a fallback and a destination: a doc-end caret follows a peer's append,
// `insertText` with no selection lands at the end, an offset no drawn block reaches stays a loud
// throw, and a selection across blocks deletes all it covers, an island included. And the start: a
// synthesized Backspace there deletes nothing.
import { test, expect, beforeEach, afterEach } from "vitest";
import { probe } from "./testing.js";
import {
  doc, marker, text, pid, island, spliceAt, tx, apply, positionCount, materialize,
  type Doc,
} from "@zettel/model";
import type { MountHandle } from "./mount.js";
import { mount } from "@zettel/test-islands/bound";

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

const bodyOnly: Doc = doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "hello"));

// Park a collapsed caret at the very end of `el`'s rendered text.
const caretAtEndOf = (el: Element): void => {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let last: Text | null = null;
  for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) last = n as unknown as Text;
  if (last === null) throw new Error("expected a text node to place the caret in");
  const r = document.createRange();
  r.setStart(last, last.data.length);
  r.collapse(true);
  const s = window.getSelection();
  if (!s) throw new Error("no window Selection available");
  s.removeAllRanges();
  s.addRange(r);
};

const liveCaretOffset = (h: MountHandle): number => {
  const s = window.getSelection();
  if (!s || s.anchorNode === null) throw new Error("no live selection");
  return probe(h).debugResolveDomPoint(s.anchorNode, s.anchorOffset);
};

test("a caret at the doc end follows the model to the new doc end after a peer's append", () => {
  handle = mount(root, bodyOnly, { peer: "user" });
  caretAtEndOf(root.querySelector("p")!);
  expect(liveCaretOffset(handle)).toBe(6);

  let notified = 0;
  handle.subscribe(() => { notified++; });
  const d = handle.getDoc();
  handle.applyExternal(tx(
    { origin: "remote", peer: "peer" },
    spliceAt(d, positionCount(d), 0, [text(pid("peer", 0), " there")]),
  ));

  expect(notified).toBe(1);
  expect(root.textContent).toBe("hello there");
  expect(liveCaretOffset(handle)).toBe(12);
});

test("an offset no drawn block reaches stays a loud throw rather than a silent clamp", () => {
  handle = mount(root, bodyOnly, { peer: "user" });
  caretAtEndOf(root.querySelector("p")!);
  const snap = probe(handle).debugSnapshotCaretAsAnchor();
  expect(snap).not.toBeNull();

  // A doc the mount has NOT rendered: the doc-end anchor resolves to 12; the rendered map still
  // addresses only [1,6].
  const d = handle.getDoc();
  const ahead: Doc = apply(d, tx(
    { origin: "remote", peer: "peer" },
    spliceAt(d, positionCount(d), 0, [text(pid("peer", 0), " there")]),
  ));

  expect(() => probe(handle!).debugRestoreCaretFromAnchor(snap!, ahead)).toThrow(/offset 12 maps to no block/);
});

test("with no selection, insertText lands at the doc end", () => {
  const two: Doc = doc(
    marker(pid("a", 0), "paragraph"), text(pid("a", 1), "hello"),
    marker(pid("m", 0), "aside"), text(pid("m", 1), "a second block"),
  );
  handle = mount(root, two, { peer: "a" });
  handle.insertText("X");
  expect(materialize(handle.getDoc())).toBe(" hello a second blockX");
});

test("a selection across blocks deletes everything it covers, an island between them included", () => {
  handle = mount(root, doc(
    marker(pid("a", 0), "paragraph"), text(pid("a", 1), "hello"),
    marker(pid("m", 0), "aside"),
    island(pid("t", 0), "comment-thread", {}, { body: doc() }),
    marker(pid("b", 0), "paragraph"), text(pid("b", 1), "world"),
  ));
  const ps = root.querySelectorAll("p");
  const range = document.createRange();
  range.setStart(ps[0]!.firstChild!, 2);
  range.setEnd(ps[ps.length - 1]!.firstChild!, 3);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
  root.dispatchEvent(new InputEvent("beforeinput", { inputType: "deleteContentBackward", cancelable: true, bubbles: true }));
  expect(materialize(handle.getDoc())).toBe(" held");
});

// The other end. A Backspace the browser gives no target range for is synthesized as [caret-1,
// caret); at the first block's start that is [0,1), which would delete the first marker. Offset 0
// is never drawn, so the synthesized span is refused and the Backspace changes nothing.
test("a Backspace with no target range at the document's start deletes nothing", () => {
  const d = doc(
    marker(pid("a", 0), "paragraph"), text(pid("a", 1), "hello"),
    marker(pid("b", 0), "paragraph"), text(pid("b", 1), "world"),
  );
  handle = mount(root, d);
  probe(handle).debugWriteSelection({ lo: 1, hi: 1 });
  root.dispatchEvent(new InputEvent("beforeinput", { inputType: "deleteContentBackward", cancelable: true, bubbles: true }));
  expect(handle.getDoc()).toBe(d);
});

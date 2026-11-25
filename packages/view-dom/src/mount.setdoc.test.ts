// @vitest-environment jsdom
// ADR 023: the editor stops integrating and starts being SHOWN a document. `setDoc` inherits
// every clause of the old applyExternal contract -- no History, no onCommit echo, a repaint
// ping, and a surviving caret. The caret clause is not theoretical: refresh() shipped without
// it and a peer moving their cursor dropped the local caret to block start.
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, pid, tx, spliceAt, apply, materialize, type Doc } from "@zettel/model";
import { mount, type MountHandle } from "./mount.js";

const base: Doc = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "abcdefgh"));

let root: HTMLElement;
let handle: MountHandle | undefined;
beforeEach(() => { root = document.createElement("div"); document.body.appendChild(root); });
afterEach(() => { handle?.destroy(); handle = undefined; root.remove(); });

const selectAt = (el: Element, charOffset: number): void => {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const node = walker.nextNode() as Text;
  const range = document.createRange();
  range.setStart(node, charOffset);
  range.setEnd(node, charOffset);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
};

test("setDoc shows the new document, pings subscribers, and echoes nothing", () => {
  handle = mount(root, base, { agent: "local" });
  let commits = 0, changes = 0;
  handle.onCommit(() => { commits++; });
  handle.subscribe(() => { changes++; });

  const next = apply(base, tx({ origin: "peer", agent: "peer" }, spliceAt(base, 2, 0, [text(pid("peer", 0), "XY")])));
  handle.setDoc(next);

  expect(materialize(handle.getDoc())).toBe(materialize(next));
  expect(commits, "a shown document must never echo onto the wire").toBe(0);
  expect(changes, "the UI must be told to repaint").toBe(1);
});

test("setDoc preserves the local caret across the swap", () => {
  handle = mount(root, base, { agent: "local" });
  selectAt(root.querySelector("p")!, 4); // model offset 5
  const next = apply(base, tx({ origin: "peer", agent: "peer" }, spliceAt(base, 2, 0, [text(pid("peer", 0), "XY")])));

  handle.setDoc(next);

  const sel = window.getSelection()!;
  expect(sel.rangeCount, "the local selection must survive").toBe(1);
  expect(handle.debugResolveDomPoint(sel.anchorNode!, sel.anchorOffset)).toBe(7);
});

test("setDoc adds no undo unit", () => {
  handle = mount(root, base, { agent: "local" });
  const next = apply(base, tx({ origin: "peer", agent: "peer" }, spliceAt(base, 2, 0, [text(pid("peer", 0), "XY")])));
  handle.setDoc(next);
  const after = handle.getDoc();
  handle.undo();
  expect(materialize(handle.getDoc()), "a peer's edit is never in your undo stack").toBe(materialize(after));
});

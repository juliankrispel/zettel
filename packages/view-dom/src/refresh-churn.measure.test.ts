// @vitest-environment jsdom
// Step 0 of the selection-direction slice: does a bare refresh() over an UNCHANGED doc
// churn the DOM? reconcile.ts:280-310 predicts a reference-skipped LEAF hits the fast path
// (untouched) while a reference-skipped CONTAINER recurses through reconcileBlockInto, which
// runs staleInlineNodes.remove() unconditionally. Recorded either way: a measurement that
// finds nothing is still a receipt.
//
// Container fixture note: the brief's literal `marker(pid("a", 10), "list-item")` /
// `marker(pid("a", 20), "list-item")` (no 4th `parent` arg) do NOT nest under the "list"
// marker -- @zettel/model's `marker()` fixture only sets a run's *birth-time* `.parent` when
// the 4th arg is passed; omitted, it defaults to "root" (reading-index.ts: `r.parent ?? "root"`).
// Probed directly: that doc rendered as `<ul data-z="a:0"><br></ul><ul data-z-shadow="...">
// <li>alpha</li><li>bravo</li></ul>` -- an EMPTY real list followed by a separate shadow-keyed
// list holding both items as root siblings, not children of the first "list" block at all. That
// is not a container-with-block-children fixture, so it can't measure what step 0 is asking
// about. Passing `pid("a", 0)` (the list marker's id) as the 4th arg to each `list-item` --
// exactly the pattern `mount.list.test.ts`'s `twoItemListDoc` already uses -- renders the
// intended `<ul data-z="a:0"><li data-z="a:10">alpha</li><li data-z="a:20">bravo</li></ul>`.
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, pid, type Doc } from "@zettel/model";
import { mount, type MountHandle } from "./mount.js";

const leafDoc = (): Doc => doc(
  marker(pid("a", 0), "paragraph"), text(pid("a", 1), "alpha bravo"),
);

const containerDoc = (): Doc => doc(
  marker(pid("a", 0), "list"),
  marker(pid("a", 10), "list-item", {}, pid("a", 0)), text(pid("a", 11), "alpha"),
  marker(pid("a", 20), "list-item", {}, pid("a", 0)), text(pid("a", 21), "bravo"),
);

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

const firstText = (el: HTMLElement): Text => {
  const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const n = w.nextNode();
  if (n === null) throw new Error("no text node");
  return n as Text;
};

// ASSERTED, not measured. reconcile.ts:280's reference-skip fast path reuses a LEAF's element
// and offset entry verbatim, so its text node must never leave the document. This is the free
// gate: if it goes red, the fast path is not doing what the rest of this slice assumes, and
// that failure is worth more than the measurement it sits beside.
test("a reference-skipped LEAF survives refresh() with its text node intact", () => {
  handle = mount(root, leafDoc(), { agent: "a" });
  const before = firstText(root);
  window.getSelection()!.setBaseAndExtent(before, 2, before, 6);
  handle.refresh();
  expect(firstText(root)).toBe(before);
  expect(before.isConnected).toBe(true);
});

// GRADUATED (Task 10) from a bare MEASUREMENT. Step 0's recorded answer --
//   [container] touched= 3 removed= 0 sameTextNode= true isConnected= true rangeCount= 1
// -- is: the reference-skipped CONTAINER recurses through reconcileBlockInto (touched=3, the
// list block plus both list-item children were revisited) exactly as reconcile.ts:294-310
// predicts, but on this fixture that recursion does NOT detach or replace the inline text node
// and does NOT disturb the live selection. That is a real invariant worth pinning, not a guess:
// no follow-up board row was opened (spec section 9's "Step 0 result"), so there is no reason to
// expect this number to move under later work. Pinned here as the SAME-DOC-REFERENCE case
// specifically -- Task 9 later found that a FRESH content-identical doc DOES disturb setDoc's
// reconcile (the Store's memoized getDoc() only returns the identical object, hence a true
// no-op, when the log has not grown); this test's `refresh()` call runs against the mount's own
// unchanged doc reference, which is exactly that no-op case, not the fresh-doc one.
test("a reference-skipped CONTAINER survives refresh() with its text node intact and selection undisturbed", () => {
  handle = mount(root, containerDoc(), { agent: "a" });
  const before = firstText(root);
  window.getSelection()!.setBaseAndExtent(before, 1, before, 4);
  handle.refresh();
  expect(firstText(root)).toBe(before);
  expect(before.isConnected).toBe(true);
  expect(window.getSelection()!.rangeCount).toBe(1);
});

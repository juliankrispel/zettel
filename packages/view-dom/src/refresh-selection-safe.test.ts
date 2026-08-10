// @vitest-environment jsdom
// Defect B, half two. refresh() ALREADY snapshots and restores (mount.ts:3574) -- the first
// draft of the spec said otherwise and was wrong. The defect is that the restore is
// UNCONDITIONAL: it writes the selection on every call whether or not the reconcile disturbed
// anything. Two costs, and the second is the one that bites:
//   1. a spurious `selectionchange`, which in newsprint re-enters the publish/echo loop;
//   2. before Task 4, that write went through addRange -- so every refresh actively NORMALIZED
//      a backward selection forward. That, not reconcile churn, is the drag symptom.
//
// Task 9 fix round 1: `setDoc` carried the SAME unconditional restore `refresh` was fixed for
// here, undetected because nothing in this file exercised `setDoc`. Newsprint's row 36 fix
// (presence-duel.test.ts) routes every peer/write/presence repaint through `setDoc`
// (live-sync.ts's `render`), not `refresh` -- and a grep confirms zero production call sites
// call `.refresh()` any more (only `setDoc`, via the boundary). Both `refresh` and `setDoc` now
// share ONE conditional-restore helper (`restoreCaretIfDisturbed`, mount.ts) by construction, so
// the two blocks below pin the SAME property on the path production actually runs, alongside the
// original `refresh()` pins (kept: `refresh` is still public API other tests exercise directly,
// and the shared helper means a future caller of it inherits the same guarantee for free).
import { test, expect, beforeEach, afterEach, vi } from "vitest";
import { doc, marker, text, pid, apply, tx, spliceAt, positionCount, type Doc } from "@zettel/model";
import type { Decoration } from "@zettel/projection";
import { mount, type MountHandle } from "./mount.js";

const baseDoc = (): Doc => doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "abcdefgh"));

// A second, unrelated block a peer can edit without touching the reader's own selection,
// content-wise -- for the setDoc tests below, which need a doc the reconcile can plausibly
// treat as EITHER "nothing changed here" or "something changed elsewhere".
const twoBlockDoc = (): Doc => doc(
  marker(pid("a", 0), "paragraph"), text(pid("a", 1), "abcdefgh"),
  marker(pid("a", 20), "paragraph"), text(pid("a", 21), "ijkl"),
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
  // Final-review Minor 1: the `spy.mockRestore()` calls below used to sit AFTER their
  // assertion, so a failing row left a live `Selection.prototype.setBaseAndExtent` spy behind
  // whose call history then poisoned every later row in this file (a probe saw exactly that:
  // one reverted line made two rows red, and `-t`-isolating either one made it pass). Teardown
  // that only runs when the test succeeds is not teardown.
  vi.restoreAllMocks();
});

const textNode = (): Text => {
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const n = w.nextNode();
  if (n === null) throw new Error("no text node");
  return n as Text;
};

// Fix round 1: the original version of this test asserted on `selectionchange` firing --
// but jsdom does not dispatch `selectionchange` for a `setBaseAndExtent` call whose values are
// identical to the current selection (confirmed by direct probe), so that assertion passed
// whether or not the restore was conditional. It could not fail for the reason its name claimed
// to guard. Rewritten to observe the write itself: `writeSelection`'s non-collapsed branch
// (mount.ts) calls `Selection.prototype.setBaseAndExtent` directly, so spying on THAT is a
// direct observation of "did refresh() perform a selection write", not a jsdom-event proxy for
// it. Proven to discriminate by reverting mount.ts's conditional restore and watching this row
// go red (task-8-report.md, Fix round 1 section).
test("a clean refresh() writes no selection -- the restore is conditional", async () => {
  handle = mount(root, baseDoc(), { agent: "a" });
  const t = textNode();
  window.getSelection()!.setBaseAndExtent(t, 2, t, 6);
  await new Promise((r) => setTimeout(r, 0)); // let the setup's own async settle before spying
  const spy = vi.spyOn(Selection.prototype, "setBaseAndExtent");
  handle.refresh();
  expect(spy).not.toHaveBeenCalled();
});

// PIN 2's GATE (the spec's Testing item 11, "the composition-of-fixes gate"): Task 4's
// `setBaseAndExtent` write seam composed with Task 5's direction-carrying anchor round-trip,
// observed end-to-end through the public `refresh()`.
//
// FINAL-REVIEW CRITICAL 1 -- this row used to be toothless. It drove `handle.refresh()` over a
// CLEAN doc and asserted `anchorOffset > focusOffset`. Task 8 then made the restore CONDITIONAL,
// so a clean refresh writes NOTHING AT ALL: the row went on passing because the selection was
// never touched, not because direction survived a write. Proven by probe -- reintroducing defect
// A in full (`writeSelection` -> an unconditional FORWARD `setBaseAndExtent`) turned 11 rows red
// across the suite and left this one green. A gate that cannot fail is not a gate.
//
// The refresh therefore has to be a DISTURBING one. The shape used here is the production shape
// `refresh()` exists for and that mount.refresh-caret.test.ts already pins for the FORWARD case:
// a peer's presence decoration changes, the block's inline shape changes with it,
// reconcileBlockInto removes and re-appends the inline nodes, the live Range collapses, and the
// restore branch runs for real. Two assertions, and both matter: the spy proves the write
// HAPPENED (without it the row could silently rot back into a no-op the way the old one did),
// and `selectionOffsets()` proves what was written kept its direction.
//
// Why `selectionOffsets()` rather than `anchorOffset > focusOffset`: once a decoration splits
// the paragraph's inline nodes, the two endpoints sit in DIFFERENT text nodes, and raw DOM
// offsets are not comparable across nodes. `selectionOffsets()` resolves both endpoints to model
// offsets through the same seam production reads, and reports `backward` explicitly.
test("Pin 2: a BACKWARD selection survives a DISTURBING refresh() (a presence-decoration repaint)", async () => {
  let remote: readonly Decoration[] = [];
  handle = mount(root, baseDoc(), { agent: "a", decorations: () => remote });
  const t = textNode();
  // marker at model offset 0, "abcdefgh" at 1..8 -- so DOM offset k in the single text node is
  // model offset k+1. Anchor at the RIGHT end: model [3,7) held backward.
  window.getSelection()!.setBaseAndExtent(t, 6, t, 2);
  await new Promise((r) => setTimeout(r, 0)); // let the setup's own async settle before spying
  const spy = vi.spyOn(Selection.prototype, "setBaseAndExtent");

  remote = [{ from: 2, to: 4, className: "remote-selection" }];
  handle.refresh();

  expect(spy, "fixture is not disturbing: the restore branch never ran, so this row proves nothing")
    .toHaveBeenCalled();
  expect(handle.selectionOffsets(), "refresh() restored the selection FORWARD")
    .toEqual({ from: 3, to: 7, backward: true });
});

// Task 9 fix round 1: the `setDoc` half of the same property, on the path production actually
// calls (live-sync.ts's `render`). Probed by hand first (see task-9-report.md, Fix round 1):
// `setDoc`'s reconcile is NOT scoped to what changed -- passing a FRESH but content-identical
// doc (a brand new `baseDoc()` call, no structural sharing with the mounted one) rebuilds the
// text node and collapses the live Range regardless, and the SAME collapse happens even for a
// real `apply()`-derived doc whose only edit lands in an entirely different block. Both of
// those are genuine disturbances -- the restore MUST fire for them, and does (pinned by the
// backward test below). The one case that is truly a no-op is the actual presence-repaint
// shape: `client.doc` UNCHANGED (same reference, nothing new arrived), which is what
// `handle.getDoc()` reused as the argument reproduces here.
test("a clean setDoc() -- an UNCHANGED doc, the presence-repaint shape -- writes no selection", async () => {
  handle = mount(root, baseDoc(), { agent: "a" });
  const t = textNode();
  window.getSelection()!.setBaseAndExtent(t, 2, t, 6);
  await new Promise((r) => setTimeout(r, 0));
  const spy = vi.spyOn(Selection.prototype, "setBaseAndExtent");
  handle.setDoc(handle.getDoc());
  expect(spy).not.toHaveBeenCalled();
});

// The other half: a setDoc that GENUINELY disturbs the DOM (a real peer transaction, landing in
// a block the reader isn't even looking at) must still restore -- and restore the right
// direction. This is the setDoc-side counterpart to G-A1 (mount.composition.test.ts) and the
// only test in this file that actually exercises `restoreCaretIfDisturbed`'s restore branch for
// `setDoc` (the clean test above never reaches it).
test("a BACKWARD selection survives a setDoc() that genuinely changes the doc elsewhere", () => {
  const d0 = twoBlockDoc();
  handle = mount(root, d0, { agent: "a" });
  const t = textNode();
  window.getSelection()!.setBaseAndExtent(t, 6, t, 2);
  const end = positionCount(d0);
  const next = apply(d0, tx({ origin: "remote", agent: "r" }, spliceAt(d0, end, 0, [text(pid("r", 0), "X")])));
  handle.setDoc(next);
  const s = window.getSelection()!;
  // On lo/hi this is indistinguishable from a pass. Only anchor-vs-focus can see the defect.
  expect(s.anchorOffset).toBeGreaterThan(s.focusOffset);
});

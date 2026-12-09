// @vitest-environment jsdom
// refresh() snapshots and restores the selection. An UNCONDITIONAL restore -- writing the
// selection on every call whether or not the reconcile disturbed anything -- has two costs,
// and the second is the one that bites:
//   1. a spurious `selectionchange`, which in a host re-enters the publish/echo loop;
//   2. a write through addRange makes every refresh actively NORMALIZE a backward selection
//      forward. That, not reconcile churn, is the drag symptom.
import { test, expect, beforeEach, afterEach, vi } from "vitest";
import { doc, marker, text, pid, type Doc } from "@zettel/model";
import type { Decoration } from "@zettel/projection";
import type { MountHandle } from "./mount.js";
import { mount } from "@zettel/test-islands/bound";

const baseDoc = (): Doc => doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "abcdefgh"));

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
  // A `spy.mockRestore()` that sits AFTER its assertion means a failing row leaves a live
  // `Selection.prototype.setBaseAndExtent` spy behind whose call history then poisons every
  // later row in this file (one reverted line made two rows red, and `-t`-isolating either
  // one made it pass). Teardown
  // that only runs when the test succeeds is not teardown.
  vi.restoreAllMocks();
});

const textNode = (): Text => {
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const n = w.nextNode();
  if (n === null) throw new Error("no text node");
  return n as Text;
};

// Not asserted on `selectionchange` firing: jsdom does not dispatch `selectionchange` for a
// `setBaseAndExtent` call whose values are identical to the current selection (confirmed by
// direct probe), so that assertion would pass whether or not the restore was conditional.
// Instead this observes the write itself: `writeSelection`'s non-collapsed branch
// (mount.ts) calls `Selection.prototype.setBaseAndExtent` directly, so spying on THAT is a
// direct observation of "did refresh() perform a selection write", not a jsdom-event proxy for
// it. Proven to discriminate by reverting mount.ts's conditional restore and watching this row
// go red.
test("a clean refresh() writes no selection -- the restore is conditional", async () => {
  handle = mount(root, baseDoc(), { peer: "a" });
  const t = textNode();
  window.getSelection()!.setBaseAndExtent(t, 2, t, 6);
  await new Promise((r) => setTimeout(r, 0)); // let the setup's own async settle before spying
  const spy = vi.spyOn(Selection.prototype, "setBaseAndExtent");
  handle.refresh();
  expect(spy).not.toHaveBeenCalled();
});

// THE COMPOSITION-OF-FIXES GATE: the `setBaseAndExtent` write seam composed with the
// direction-carrying anchor round-trip, observed end-to-end through the public `refresh()`.
//
// Driving `handle.refresh()` over a CLEAN doc and asserting `anchorOffset > focusOffset` is
// toothless: the restore is CONDITIONAL, so a clean refresh writes NOTHING AT ALL and such a row
// passes because the selection was never touched, not because direction survived a write.
// Proven by probe -- forcing `writeSelection` to an unconditional FORWARD `setBaseAndExtent`
// turned 11 rows red across the suite and left such a row green. A gate that cannot fail is
// not a gate.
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
  handle = mount(root, baseDoc(), { peer: "a", decorations: () => remote });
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

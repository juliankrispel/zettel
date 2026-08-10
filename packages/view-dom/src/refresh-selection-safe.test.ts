// @vitest-environment jsdom
// Defect B, half two. refresh() ALREADY snapshots and restores (mount.ts:3574) -- the first
// draft of the spec said otherwise and was wrong. The defect is that the restore is
// UNCONDITIONAL: it writes the selection on every call whether or not the reconcile disturbed
// anything. Two costs, and the second is the one that bites:
//   1. a spurious `selectionchange`, which in newsprint re-enters the publish/echo loop;
//   2. before Task 4, that write went through addRange -- so every refresh actively NORMALIZED
//      a backward selection forward. That, not reconcile churn, is the drag symptom.
import { test, expect, beforeEach, afterEach, vi } from "vitest";
import { doc, marker, text, pid, type Doc } from "@zettel/model";
import { mount, type MountHandle } from "./mount.js";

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
  spy.mockRestore();
});

test("a BACKWARD selection survives a refresh backward (Pin 2's composition gate)", () => {
  handle = mount(root, baseDoc(), { agent: "a" });
  const t = textNode();
  window.getSelection()!.setBaseAndExtent(t, 6, t, 2);
  handle.refresh();
  const s = window.getSelection()!;
  // On lo/hi this is indistinguishable from a pass. Only anchor-vs-focus can see the defect.
  expect(s.anchorOffset).toBeGreaterThan(s.focusOffset);
});

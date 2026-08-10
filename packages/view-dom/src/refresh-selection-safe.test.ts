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

test("a clean refresh() fires NO selectionchange -- the restore is conditional", async () => {
  handle = mount(root, baseDoc(), { agent: "a" });
  const t = textNode();
  window.getSelection()!.setBaseAndExtent(t, 2, t, 6);
  await new Promise((r) => setTimeout(r, 0)); // let the setup's own selectionchange settle
  const spy = vi.fn();
  document.addEventListener("selectionchange", spy);
  handle.refresh();
  await new Promise((r) => setTimeout(r, 0));
  document.removeEventListener("selectionchange", spy);
  expect(spy).not.toHaveBeenCalled();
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

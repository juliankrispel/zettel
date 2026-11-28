// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test } from "vitest";
import { addMark, applyOp, marker, offsetOf, pid, spliceAt, sumTree, text, type Doc } from "@zettel/model";
import { mount, type MountHandle } from "./mount.js";

// A task item whose node the reading hands back unchanged is reused, element and all. Its box
// must still show the item's state: if anything has changed the box behind the model's back,
// the next render puts it right. (Toggling the item's state through the mount gives the item a
// new node, which takes the full render path; only a reused node reaches this check.)

let root: HTMLElement;
let handle: MountHandle | undefined;
beforeEach(() => { root = document.createElement("div"); document.body.appendChild(root); });
afterEach(() => { handle?.destroy(); handle = undefined; root.remove(); });

const L = pid("l", 0), T = pid("t", 0), P = pid("p", 0);

// list > task item (unchecked) "todo" ; paragraph with text long enough to sit in its own chunk.
const fixture = (): Doc => {
  const d: Doc = {
    store: sumTree([
      marker(L, "list"), marker(T, "list-item", {}, L), text(pid("t", 1), "todo"),
      marker(P, "paragraph"), text(pid("p", 1), "s".repeat(400)),
    ]),
    markOps: [], unplaced: new Map(),
  };
  return applyOp(d, addMark(d, 1, 2, "checked", pid("m", 0), false));
};

const box = (): HTMLInputElement => root.querySelector<HTMLInputElement>('input[type="checkbox"][data-z-task-checkbox="true"]')!;

test("a reused task item's box is put back to the item's state on the next render", () => {
  handle = mount(root, fixture(), { peer: "user" });
  expect(box().checked).toBe(false);
  const li = root.querySelector("li")!;

  // The box drifts from the model (as a reverted click leaves it), then an edit elsewhere renders.
  box().checked = true;
  const off = offsetOf(handle.getDoc(), P)!;
  handle.dispatch(spliceAt(handle.getDoc(), off + 400, 0, [text(pid("e", 401), "!")])); // far from the item's chunk

  expect(root.querySelector("li")).toBe(li); // the item's element was reused, not rebuilt
  expect(box().checked).toBe(false);
});

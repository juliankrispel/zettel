// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test } from "vitest";
import { applyOp, attributesAt, marker, offsetOf, pid, sumTree, text, type Doc } from "@zettel/model";
import { addMark, mount, project } from "@zettel/test-islands/bound";
import type { MountHandle } from "./mount.js";
import { render } from "./render.js";

// The default task item's box belongs to its view: core never repairs it. What keeps it showing the
// item's state is that a click on it is prevented, so the browser reverts the box, and the click
// writes `checked`, so the item is redrawn with a fresh box drawn from the model.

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
    markOps: [],
  };
  return applyOp(d, addMark(d, 1, 2, "checked", pid("m", 0), false));
};

const box = (el: HTMLElement = root): HTMLInputElement => el.querySelector<HTMLInputElement>('input[type="checkbox"][data-z-task-checkbox="true"]')!;
const click = (el: HTMLElement): MouseEvent => {
  const event = new MouseEvent("click", { bubbles: true, cancelable: true });
  el.dispatchEvent(event);
  return event;
};
const checked = (d: Doc): unknown => attributesAt(d, offsetOf(d, T)!)["checked"];

test("a click on the box is prevented and writes checked, so the redrawn box shows the model's state", () => {
  handle = mount(root, fixture(), { peer: "user" });
  const first = box();
  expect(click(first).defaultPrevented).toBe(true);
  expect(checked(handle.getDoc())).toBe(true);
  expect(box()).not.toBe(first);
  expect(box().checked).toBe(true);
});

test("click, then undo: the redrawn box is unchecked again", () => {
  handle = mount(root, fixture(), { peer: "user" });
  click(box());
  handle.undo();
  expect(checked(handle.getDoc())).toBe(false);
  expect(box().checked).toBe(false);
  expect(box().hasAttribute("checked")).toBe(false);
});

test("where the write cannot land (bare render) the click is still prevented", () => {
  const { root: drawn } = render(project(fixture()));
  document.body.appendChild(drawn);
  try {
    expect(click(box(drawn)).defaultPrevented).toBe(true);
    expect(box(drawn).checked).toBe(false);
  } finally {
    drawn.remove();
  }
});

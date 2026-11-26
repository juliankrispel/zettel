// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test } from "vitest";
import { addMark, applyOp, doc, marker, offsetOf, pid, text, type Doc, type PositionId } from "@zettel/model";
import { mount, type MountHandle } from "./mount.js";

// The mounted view reads a block's attributes from its node. A change whose only effect is an
// attribute value must reach the DOM: a reconcile that skipped such a node would leave the old
// value standing.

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

const O = pid("o", 0), I = pid("i", 0), C = pid("c", 0), T = pid("t", 0), TL = pid("tl", 0);

const markOver = (d: Doc, id: PositionId, name: string, markId: PositionId, value: unknown) => {
  const off = offsetOf(d, id);
  if (off === null) throw new Error("no such marker");
  return addMark(d, off, off + 1, name, markId, value);
};

// ordered-list (start 4) > list-item "one" ; code (lang ts) "x" ; list > task item (unchecked) "todo"
const fixture = (): Doc => {
  let d = doc(
    marker(O, "ordered-list"), marker(I, "list-item", {}, O), text(pid("i", 1), "one"),
    marker(C, "code"), text(pid("c", 1), "x"),
    marker(TL, "list"), marker(T, "list-item", {}, TL), text(pid("t", 1), "todo"),
  );
  d = applyOp(d, markOver(d, O, "start", pid("m", 0), 4));
  d = applyOp(d, markOver(d, C, "lang", pid("m", 1), "ts"));
  d = applyOp(d, markOver(d, T, "checked", pid("m", 2), false));
  return d;
};

const box = (): HTMLInputElement => root.querySelector<HTMLInputElement>('input[type="checkbox"][data-z-task-checkbox="true"]')!;

test("an ordered list's start and a task's state are rendered from the node, and follow a dispatched change", () => {
  handle = mount(root, fixture(), { agent: "user" });
  const ol = root.querySelector("ol")!;
  expect(ol.getAttribute("start")).toBe("4");
  expect(box().checked).toBe(false);
  expect(root.querySelector("pre")!.textContent).toBe("x");

  handle.dispatch(markOver(handle.getDoc(), O, "start", pid("m", 10), 9));
  expect(root.querySelector("ol")!.getAttribute("start")).toBe("9");

  // The renderer puts no language on the code element today; the change must still leave the
  // block rendered and the rest of the view intact.
  handle.dispatch(markOver(handle.getDoc(), C, "lang", pid("m", 11), "rust"));
  expect(root.querySelector("pre")!.textContent).toBe("x");
  expect(root.querySelector("ol")!.getAttribute("start")).toBe("9");

  handle.dispatch(markOver(handle.getDoc(), T, "checked", pid("m", 12), true));
  expect(box().checked).toBe(true);
  expect(root.querySelector("li[data-z-checked]")!.getAttribute("data-z-checked")).toBe("true");
});

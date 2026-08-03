// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test } from "vitest";
import { addMark, applyOp, attributesAt, doc, marker, offsetOf, pid, text } from "@zettel/model";
import { mount, type MountHandle } from "./mount.js";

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

test("clicking a task-list checkbox commits checked state as a marker mark", () => {
  const itemId = pid("a", 1);
  let d = doc(
    marker(pid("a", 0), "list"),
    marker(itemId, "list-item", {}, pid("a", 0)),
    text(pid("a", 2), "open"),
  );
  d = applyOp(d, addMark(d, 1, 2, "checked", pid("m", 1), false));
  handle = mount(root, d, { agent: "user" });

  const box = root.querySelector<HTMLInputElement>('input[type="checkbox"][data-z-task-checkbox="true"]')!;
  expect(box.checked).toBe(false);
  const event = new MouseEvent("click", { bubbles: true, cancelable: true });
  box.dispatchEvent(event);

  const off = offsetOf(handle.getDoc(), itemId);
  expect(off).not.toBeNull();
  expect(attributesAt(handle.getDoc(), off!)["checked"]).toBe(true);
  expect(root.querySelector<HTMLInputElement>('input[type="checkbox"][data-z-task-checkbox="true"]')!.checked).toBe(true);
});

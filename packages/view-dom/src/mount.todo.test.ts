// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test } from "vitest";
import { addMark, applyOp, attributesAt, blockTypeAt, doc, marker, offsetOf, parentAt, pid, text } from "@zettel/model";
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

const selectIn = (el: Element, start: number, end = start): void => {
  const textNode = el.firstChild as Text;
  const range = document.createRange();
  range.setStart(textNode, start);
  range.setEnd(textNode, end);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
};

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

test("a synthetic caret stop before a task checkbox normalizes to its text", () => {
  const itemId = pid("a", 1);
  let d = doc(
    marker(pid("a", 0), "list"),
    marker(itemId, "list-item", {}, pid("a", 0)),
    text(pid("a", 2), "open"),
  );
  d = applyOp(d, addMark(d, 1, 2, "checked", pid("m", 1), false));
  handle = mount(root, d);
  const item = root.querySelector("li")!;
  const range = document.createRange();
  range.setStart(item, 0);
  range.collapse(true);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  document.dispatchEvent(new Event("selectionchange"));

  expect(selection.anchorNode).toBe(item.querySelector("input")!.nextSibling);
  expect(selection.anchorOffset).toBe(0);
});

test("todoList() turns the current paragraph into an unchecked task-list item", () => {
  const itemId = pid("a", 0);
  handle = mount(root, doc(marker(itemId, "paragraph"), text(pid("a", 1), "open")));
  selectIn(root.querySelector("p")!, 2);

  handle.todoList();

  expect(root.querySelectorAll("ul > li")).toHaveLength(1);
  const box = root.querySelector<HTMLInputElement>('input[type="checkbox"][data-z-task-checkbox="true"]')!;
  expect(box.checked).toBe(false);
  const off = offsetOf(handle.getDoc(), itemId)!;
  expect(blockTypeAt(handle.getDoc(), off)).toBe("list-item");
  expect(parentAt(handle.getDoc(), off)).not.toBe("root");
  expect(attributesAt(handle.getDoc(), off)["checked"]).toBe(false);
});

test("todoList() turns every selected paragraph into unchecked task-list items", () => {
  const first = pid("a", 0);
  const second = pid("b", 0);
  handle = mount(root, doc(
    marker(first, "paragraph"), text(pid("a", 1), "one"),
    marker(second, "paragraph"), text(pid("b", 1), "two"),
  ));
  const paragraphs = root.querySelectorAll("p");
  const range = document.createRange();
  range.setStart(paragraphs[0]!.firstChild as Text, 0);
  range.setEnd(paragraphs[1]!.firstChild as Text, 3);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);

  handle.todoList();

  expect(root.querySelectorAll("ul > li")).toHaveLength(2);
  const d = handle.getDoc();
  for (const id of [first, second]) {
    const off = offsetOf(d, id)!;
    expect(blockTypeAt(d, off)).toBe("list-item");
    expect(parentAt(d, off)).not.toBe("root");
    expect(attributesAt(d, off)["checked"]).toBe(false);
  }
});

test("todoList() between adjacent checklists coalesces them without absorbing bullet lists", () => {
  handle = mount(root, doc(
    marker(pid("a", 0), "paragraph"), text(pid("a", 1), "one"),
    marker(pid("b", 0), "paragraph"), text(pid("b", 1), "two"),
    marker(pid("c", 0), "paragraph"), text(pid("c", 1), "three"),
  ));
  let paragraphs = root.querySelectorAll("p");
  selectIn(paragraphs[0]!, 1);
  handle.todoList();
  paragraphs = root.querySelectorAll("p");
  selectIn(paragraphs[1]!, 1);
  handle.todoList();
  expect(root.querySelectorAll("ul")).toHaveLength(2);

  selectIn(root.querySelector("p")!, 1);
  handle.todoList();

  expect(root.querySelectorAll("ul")).toHaveLength(1);
  expect(root.querySelectorAll('input[data-z-task-checkbox="true"]')).toHaveLength(3);
  expect([...root.querySelectorAll("li")].map((item) => item.textContent)).toEqual(["one", "two", "three"]);
  handle.undo();
  expect(root.querySelectorAll("ul")).toHaveLength(2);
  expect(root.querySelector("p")?.textContent).toBe("two");
});

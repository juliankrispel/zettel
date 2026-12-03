// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test } from "vitest";
import { applyOp, attributesAt, blockTypeAt, doc, marker, offsetOf, parentAt, pid, text } from "@zettel/model";
import type { MountHandle } from "./mount.js";
import { addMark, mount } from "@zettel/test-islands/bound";
import { toggleTodoList } from "./default-keys.js";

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
  handle = mount(root, d, { peer: "user" });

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

  handle.run(toggleTodoList);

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

  handle.run(toggleTodoList);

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
  handle.run(toggleTodoList);
  paragraphs = root.querySelectorAll("p");
  selectIn(paragraphs[1]!, 1);
  handle.run(toggleTodoList);
  expect(root.querySelectorAll("ul")).toHaveLength(2);

  selectIn(root.querySelector("p")!, 1);
  handle.run(toggleTodoList);

  expect(root.querySelectorAll("ul")).toHaveLength(1);
  expect(root.querySelectorAll('input[data-z-task-checkbox="true"]')).toHaveLength(3);
  expect([...root.querySelectorAll("li")].map((item) => item.textContent)).toEqual(["one", "two", "three"]);
  handle.undo();
  expect(root.querySelectorAll("ul")).toHaveLength(2);
  expect(root.querySelector("p")?.textContent).toBe("two");
});

const caretAtEndOf = (el: Element): void => {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let last: Text | null = null;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) if ((n as Text).data.length > 0) last = n as Text;
  const range = document.createRange();
  range.setStart(last!, last!.data.length);
  range.collapse(true);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
};

const fireEnter = (): void => {
  const event = new InputEvent("beforeinput", { inputType: "insertParagraph", cancelable: true, bubbles: true });
  root.dispatchEvent(event);
};

test("Enter at the end of a todo item creates another (unchecked) todo item, not a bullet", () => {
  const listId = pid("a", 0);
  const itemId = pid("a", 1);
  let d = doc(
    marker(listId, "list"),
    marker(itemId, "list-item", {}, listId),
    text(pid("a", 2), "done"),
  );
  d = applyOp(d, addMark(d, 1, 2, "checked", pid("m", 1), true));
  handle = mount(root, d, { peer: "user" });
  caretAtEndOf(root.querySelector("li")!);
  fireEnter();

  const after = handle.getDoc();
  const boxes = root.querySelectorAll<HTMLInputElement>('input[type="checkbox"][data-z-task-checkbox="true"]');
  expect(boxes.length).toBe(2);
  expect(boxes[0]!.checked).toBe(true);
  expect(boxes[1]!.checked).toBe(false);
  // Both items sit in the SAME list; the new one carries checked:false in the model.
  expect(root.querySelectorAll("ul")).toHaveLength(1);
  expect(root.querySelectorAll("ul > li")).toHaveLength(2);
  const newOff = offsetOf(after, itemId)! + 1 + "done".length;
  expect(attributesAt(after, newOff)["checked"]).toBe(false);
  // The original item keeps its own state.
  expect(attributesAt(after, offsetOf(after, itemId)!)["checked"]).toBe(true);
});

test("Enter in a plain bullet item still creates a plain bullet (no checked mark)", () => {
  const listId = pid("a", 0);
  const itemId = pid("a", 1);
  const d = doc(
    marker(listId, "list"),
    marker(itemId, "list-item", {}, listId),
    text(pid("a", 2), "plain"),
  );
  handle = mount(root, d, { peer: "user" });
  caretAtEndOf(root.querySelector("li")!);
  fireEnter();
  const after = handle.getDoc();
  expect(root.querySelectorAll("ul > li")).toHaveLength(2);
  const newOff = offsetOf(after, itemId)! + 1 + "plain".length;
  expect(attributesAt(after, newOff)["checked"]).toBeUndefined();
  expect(root.querySelectorAll('input[type="checkbox"]').length).toBe(0);
});

test("Enter on the new empty todo item exits the list into a plain paragraph", () => {
  const listId = pid("a", 0);
  let d = doc(
    marker(listId, "list"),
    marker(pid("a", 1), "list-item", {}, listId),
    text(pid("a", 2), "task"),
  );
  d = applyOp(d, addMark(d, 1, 2, "checked", pid("m", 1), false));
  handle = mount(root, d, { peer: "user" });
  caretAtEndOf(root.querySelector("li")!);
  fireEnter();
  fireEnter();
  expect(root.querySelectorAll("ul > li")).toHaveLength(1);
  expect(root.querySelectorAll('input[type="checkbox"]')).toHaveLength(1);
});

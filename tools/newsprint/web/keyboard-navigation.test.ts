// @vitest-environment jsdom
import { afterEach, expect, test } from "vitest";
import {
  installKeyboardNavigation,
  isCommentSelectionShortcut,
  keyboardRegions,
} from "./keyboard-navigation.ts";
import { DOCUMENT_FEATURES, SURFACE_ATTR, registerSurface, resetSurfaceRegistry } from "./surfaces.ts";

afterEach(() => {
  document.body.replaceChildren();
  resetSurfaceRegistry();
});

const key = (value: string, init: KeyboardEventInit = {}): KeyboardEvent => {
  const event = new KeyboardEvent("keydown", { key: value, bubbles: true, cancelable: true, ...init });
  document.activeElement?.dispatchEvent(event);
  return event;
};

const scene = () => {
  const masthead = document.createElement("header");
  masthead.id = "masthead";
  const chrome = document.createElement("button");
  chrome.textContent = "chrome";
  masthead.append(chrome);

  const editor = document.createElement("div");
  editor.id = "editor";
  editor.contentEditable = "true";
  // jsdom does not implement contenteditable's native tabIndex/focusability; Chromium does.
  editor.tabIndex = 0;

  const minimap = document.createElement("aside");
  minimap.id = "minimap";
  minimap.tabIndex = 0;
  minimap.hidden = true;

  const toolbar = document.createElement("div");
  toolbar.className = "floating-toolbar is-open";
  const tool = document.createElement("button");
  tool.textContent = "tool";
  toolbar.append(tool);

  const pane = document.createElement("aside");
  pane.id = "pane";
  pane.className = "is-open";
  pane.setAttribute("aria-hidden", "false");
  const paneAction = document.createElement("button");
  paneAction.textContent = "pane action";
  pane.append(paneAction);
  const separator = document.createElement("div");
  separator.id = "pane-resize";
  separator.tabIndex = 0;
  separator.setAttribute("role", "separator");

  document.body.append(masthead, minimap, editor, toolbar, pane, separator);
  return { chrome, minimap, editor, toolbar, tool, pane, paneAction, separator };
};

test("the minimap and margin are F6 stops immediately before the document", () => {
  const s = scene();
  s.toolbar.classList.remove("is-open");
  s.pane.classList.remove("is-open");
  const margin = document.createElement("aside");
  margin.id = "margin";
  margin.tabIndex = 0;
  document.body.insertBefore(margin, s.editor);
  s.minimap.hidden = false;

  expect(keyboardRegions(document).map(({ root }) => root.id)).toEqual(["masthead", "minimap", "margin", "editor"]);
  s.minimap.hidden = true;
  expect(keyboardRegions(document).map(({ root }) => root.id)).toEqual(["masthead", "margin", "editor"]);
});

test("F6 and Shift+F6 cycle every available major region while Tab remains the editor's", () => {
  const s = scene();
  const detach = installKeyboardNavigation();
  s.editor.focus();

  expect(key("F6").defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(s.tool);
  // THE RAIL WAS A STOP HERE and is not one any more. Its cards are rows in the Comments root,
  // which lives inside `#pane` -- so they are reached by the pane's own stop rather than by a
  // region of their own. One column fewer in the cycle, and the cycle is shorter by one.
  key("F6");
  expect(document.activeElement).toBe(s.paneAction);
  key("F6");
  expect(document.activeElement).toBe(s.separator);
  key("F6");
  expect(document.activeElement).toBe(s.chrome);
  key("F6", { shiftKey: true });
  expect(document.activeElement).toBe(s.separator);

  detach();
});

test("closed, hidden, and actionless regions are absent rather than focus traps", () => {
  const s = scene();
  s.toolbar.classList.remove("is-open");
  s.pane.classList.remove("is-open");

  expect(keyboardRegions(document).map(({ root }) => root.id)).toEqual(["masthead", "editor"]);
});

test("the loud notice region joins F6 only while one of its notices is visible", () => {
  const s = scene();
  s.toolbar.classList.remove("is-open");
  s.pane.classList.remove("is-open");
  const loud = document.createElement("section");
  loud.id = "loud-chrome";
  loud.tabIndex = -1;
  const notice = document.createElement("p");
  notice.textContent = "This passage was removed.";
  loud.append(notice);
  document.body.append(loud);

  expect(keyboardRegions(document).map(({ root }) => root.id)).toEqual(["masthead", "loud-chrome", "editor"]);
  const detach = installKeyboardNavigation();
  s.chrome.focus();
  key("F6");
  expect(document.activeElement).toBe(loud);
  key("F6");
  expect(document.activeElement).toBe(s.editor);
  detach();

  notice.hidden = true;
  expect(keyboardRegions(document).map(({ root }) => root.id)).toEqual(["masthead", "editor"]);
});

test("visible block-menu and table controls join the F6 cycle without entering the editor's Tab order", () => {
  const s = scene();
  const insert = document.createElement("div");
  insert.className = "block-menu is-open";
  const insertButton = document.createElement("button");
  insertButton.textContent = "Table";
  insert.append(insertButton);
  const tools = document.createElement("div");
  tools.className = "table-tools is-open";
  const addRow = document.createElement("button");
  addRow.textContent = "Add row";
  tools.append(addRow);
  document.body.append(insert, tools);

  const detach = installKeyboardNavigation();
  s.tool.focus();
  key("F6");
  expect(document.activeElement).toBe(insertButton);
  key("F6");
  expect(document.activeElement).toBe(addRow);

  detach();
});

test("a table is one F6 region and Alt+F10 moves from any cell to its tools", () => {
  const s = scene();
  s.toolbar.classList.remove("is-open");
  s.pane.classList.remove("is-open");
  const table = document.createElement("table");
  table.dataset.zIsland = "table:0";
  const row = table.insertRow();
  const first = row.insertCell();
  first.setAttribute("contenteditable", "true");
  first.dataset.zSlot = "table:0|row:0|column:0";
  first.dataset.zTableCell = first.dataset.zSlot;
  const second = row.insertCell();
  second.setAttribute("contenteditable", "true");
  second.dataset.zSlot = "table:0|row:0|column:1";
  second.dataset.zTableCell = second.dataset.zSlot;
  s.editor.append(table);
  const tools = document.createElement("div");
  tools.className = "table-tools is-open";
  const addRow = document.createElement("button");
  addRow.textContent = "Add row";
  tools.append(addRow);
  document.body.append(tools);

  const tableStops = keyboardRegions(document).filter(({ root }) => root === table);
  expect(tableStops).toHaveLength(1);

  const detach = installKeyboardNavigation();
  second.focus();
  const event = key("F10", { altKey: true });
  expect(event.defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(addRow);

  detach();
});

// A test stood here for the rail's collapsed resolved group: a `<details>` whose one-pixel native
// summary was deliberately NOT a major-region destination, so the rail was skipped entirely until
// the group was opened from a masthead button two regions away. All three of those things retired
// together -- the group, the button that operated it, and the special case they needed here. The
// Comments root has an OPEN and a RESOLVED tab, both of them ordinary controls inside the pane's
// own region, so there is nothing left to skip.

test("F6 reaches interactive content embedded behind the editor's Tab contract", () => {
  const s = scene();
  s.toolbar.classList.remove("is-open");
  s.pane.classList.remove("is-open");
  const task = document.createElement("input");
  task.type = "checkbox";
  task.setAttribute("data-z-task-checkbox", "true");
  const figure = document.createElement("figure");
  figure.id = "figure";
  figure.tabIndex = 0;
  figure.setAttribute("data-z-island", "a:1");
  const caption = document.createElement("figcaption");
  caption.id = "caption";
  caption.setAttribute("contenteditable", "true");
  caption.tabIndex = 0;
  caption.setAttribute("data-z-slot", "a:1|caption");
  caption.textContent = "caption";
  figure.append(caption);
  s.editor.append(task, figure);
  const detach = installKeyboardNavigation();
  s.editor.focus();

  key("F6");
  expect(document.activeElement).toBe(task);
  key("F6");
  expect(document.activeElement).toBe(figure);
  expect(window.getSelection()?.getRangeAt(0).toString()).toBe("caption");
  key("F6");
  expect(document.activeElement).toBe(caption);
  key("F6", { shiftKey: true });
  expect(document.activeElement).toBe(figure);

  detach();
});

test("Alt+F10 focuses the open toolbar belonging to the active editor surface", () => {
  const s = scene();
  const surface = registerSurface({ host: s.editor, editor: () => null, features: DOCUMENT_FEATURES });
  s.toolbar.parentElement!.setAttribute(SURFACE_ATTR, surface.id);
  const detach = installKeyboardNavigation();
  s.editor.focus();

  const event = key("F10", { altKey: true });
  expect(event.defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(s.tool);

  detach();
  surface.unregister();
});

test("the comment chord is exact and cross-platform", () => {
  expect(isCommentSelectionShortcut(new KeyboardEvent("keydown", { key: "m", metaKey: true, shiftKey: true }))).toBe(true);
  expect(isCommentSelectionShortcut(new KeyboardEvent("keydown", { key: "M", ctrlKey: true, shiftKey: true }))).toBe(true);
  expect(isCommentSelectionShortcut(new KeyboardEvent("keydown", { key: "m", metaKey: true }))).toBe(false);
  expect(isCommentSelectionShortcut(new KeyboardEvent("keydown", { key: "m", ctrlKey: true, shiftKey: true, altKey: true }))).toBe(false);
});

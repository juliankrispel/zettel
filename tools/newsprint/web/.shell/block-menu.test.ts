// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createAllocator, deserialize, doc, marker, pid, serialize, text, type Doc } from "@zettel/model";
import { createEditorMount } from "../editor-mount.ts";
import { withShellBlockMenu } from "./block-menu.ts";

let frames: FrameRequestCallback[] = [];
const editors: { destroy(): void }[] = [];
const flush = () => { const pending = frames; frames = []; pending.forEach((f) => f(0)); };
const caret = (element: HTMLElement) => {
  document.getElementById("editor")!.focus();
  const range = document.createRange();
  range.selectNodeContents(element);
  range.collapse(true);
  getSelection()!.removeAllRanges();
  getSelection()!.addRange(range);
  document.dispatchEvent(new Event("selectionchange"));
  flush();
};
const setup = (record: Doc = doc(marker(pid("seed", 0), "paragraph"))) => {
  document.body.innerHTML = '<header id="masthead"></header><div id="editor" tabindex="0"></div><button id="outside">Outside</button>';
  const host = document.getElementById("editor")!;
  const callbacks = { onCommit: vi.fn(), onRefusal: vi.fn(), onPassageArrival: vi.fn() };
  const alloc = createAllocator("agent/block-menu-test", 1);
  const editor = withShellBlockMenu(createEditorMount)({ agent: alloc.agent, alloc, shelf: () => null })(record, host, callbacks);
  editors.push(editor);
  const key = (key: string, init: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
    (document.activeElement ?? host).dispatchEvent(event);
    return event;
  };
  return { host, editor, callbacks, alloc, key };
};

beforeEach(() => {
  // jsdom lacks CSS.escape; fixture addresses need no escaping inside quoted attributes.
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((f) => { frames.push(f); return frames.length; });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const top = this.id === "masthead" ? 0 : 120;
    const height = this.id === "masthead" ? 52 : this.classList.contains("shell-block-menu") ? 486 : 28;
    return { x: 80, y: top, left: 80, right: 740, top, bottom: top + height, width: 660, height, toJSON() {} };
  });
});
afterEach(() => {
  editors.splice(0).forEach((e) => e.destroy());
  getSelection()?.removeAllRanges();
  document.body.replaceChildren();
  frames = [];
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test("the shell consumes package APIs only, with no legacy or retired write machinery", () => {
  const source = readFileSync("tools/newsprint/web/.shell/block-menu.ts", "utf8");
  expect(source).not.toMatch(/question|@zettel\/model|spliceAt|tableIsland|\bmarker\b|writes\.ts|block-menu\.tsx|createAllocator|postAndApply|Client\.edit/i);
  expect(source).toContain('host.addEventListener("keydown", onKey, true)');
  expect(source).not.toMatch(/doc(?:ument)?\.addEventListener\("keydown"/);
  const imports = [...source.matchAll(/from "([^"]+)"/g)].map((m) => m[1]);
  expect(imports).toEqual(["@zettel/editor", "./transient.js"]);
  // Allowed DOM reads/focus: block geometry/selection and the published cell handle.
  // Slot address construction stays in the editor builder; no content mutation here.
  expect(source).toContain('host.querySelector<HTMLElement>(`[data-z-table-cell=');
  expect(source).toContain('cell.focus({ preventScroll: true })');
  expect(source).not.toMatch(/cellKey|savedRange|placeCaret|(?:doc|document)\.querySelector/);

});

test("reading stays quiet; only an eligible caret reveals a pin and slash opens eleven choices without a write", () => {
  const { host, callbacks, key } = setup();
  const plus = document.querySelector<HTMLButtonElement>(".shell-block-plus")!;
  const menu = document.querySelector<HTMLElement>(".shell-block-menu")!;
  flush();
  expect(plus.hidden).toBe(true);
  expect(menu.hidden).toBe(true);
  caret(host.querySelector("p")!);
  expect(plus.hidden).toBe(false);
  expect(key("/", { ctrlKey: true }).defaultPrevented).toBe(false);
  expect(key("/", { isComposing: true }).defaultPrevented).toBe(false);
  expect(key("/").defaultPrevented).toBe(true);
  expect(menu.hidden).toBe(false);
  expect(menu.querySelectorAll('[role="option"]')).toHaveLength(11);
  expect(menu.textContent).not.toContain("Question");
  expect(callbacks.onCommit).not.toHaveBeenCalled();
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Search blocks");
});

test("Escape consumes one layer, clears all menu state, and restores the caret without reopening", () => {
  const { host, callbacks, key } = setup();
  caret(host.querySelector("p")!);
  key("/");
  const input = document.querySelector<HTMLInputElement>(".shell-block-menu input")!;
  input.value = "det";
  input.dispatchEvent(new Event("input"));
  expect(document.querySelectorAll('[role="option"]')).toHaveLength(1);
  const outer = vi.fn();
  document.addEventListener("keydown", outer);
  const event = key("Escape");
  document.removeEventListener("keydown", outer);
  expect(event.defaultPrevented).toBe(true);
  expect(outer).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(host);
  expect(host.contains(getSelection()!.anchorNode)).toBe(true);
  flush();
  expect(document.querySelector<HTMLButtonElement>(".shell-block-plus")!.hidden).toBe(true);
  key("/");
  expect(document.querySelector<HTMLInputElement>(".shell-block-menu input")!.value).toBe("");
  expect(document.querySelectorAll('[role="option"]')).toHaveLength(11);
  expect(callbacks.onCommit).not.toHaveBeenCalled();
});

test("Details and Table each use one root dispatch and one commit, with no orphan host", () => {
  for (const label of ["Details", "Table"]) {
    const { host, editor, callbacks, key } = setup();
    const dispatch = vi.spyOn(editor, "dispatchRoot");
    caret(host.querySelector("p")!);
    key("/");
    const input = document.querySelector<HTMLInputElement>(".shell-block-menu input")!;
    input.value = label;
    input.dispatchEvent(new Event("input"));
    key("Enter");
    expect(dispatch).toHaveBeenCalledOnce();
    expect(callbacks.onCommit).toHaveBeenCalledOnce();
    expect(callbacks.onRefusal).toHaveBeenLastCalledWith();
    if (label === "Details") {
      expect(host.children).toHaveLength(1);
      expect(host.querySelector("details > p")).not.toBeNull();
      expect(getSelection()!.toString()).toBe("Details");
    } else {
      expect(host.children).toHaveLength(1);
      expect(host.querySelectorAll("table td")).toHaveLength(9);
      const cell = host.querySelector("td")!;
      expect(document.activeElement).toBe(cell);
      expect(cell.contains(getSelection()!.anchorNode)).toBe(true);
      expect(getSelection()!.isCollapsed).toBe(true);
      expect(editor.activeSelection()).toMatchObject({ from: 1, to: 1, path: [expect.any(Object)] });
    }
    editor.undo();
    expect(host.querySelector("table, details")).toBeNull();
    expect(host.children).toHaveLength(1);
    editor.destroy();
  }
});

test.each(["late", "missing", "destroyed"])("cell focus retries once (%s), without another commit or a refusal", (paint) => {
  const { host, editor, callbacks, key } = setup();
  caret(host.querySelector("p")!);
  key("/");
  const query = host.querySelector.bind(host);
  let attempts = 0;
  vi.spyOn(host, "querySelector").mockImplementation((selector: string) => {
    if (selector.startsWith('[data-z-table-cell="')) {
      attempts++;
      if (attempts === 1 || paint !== "late") return null;
    }
    return query(selector);
  });
  document.getElementById("shell-block-table")!.click();
  expect(attempts).toBe(1);
  expect(document.activeElement).toBe(host);
  expect(query("td")!.contains(getSelection()!.anchorNode)).toBe(false);
  if (paint === "destroyed") editor.destroy();
  flush();
  expect(attempts).toBe(paint === "destroyed" ? 1 : 2);
  if (paint === "late") {
    expect(document.activeElement).toBe(query("td"));
    expect(query("td")!.contains(getSelection()!.anchorNode)).toBe(true);
  } else if (paint === "missing") {
    expect(document.activeElement).toBe(host);
    expect(editor.activeSelection()).toMatchObject({ from: 1, to: 1, path: [] });
  }
  flush();
  expect(attempts).toBe(paint === "destroyed" ? 1 : 2);
  expect(callbacks.onCommit).toHaveBeenCalledOnce();
  expect(callbacks.onRefusal.mock.calls).toEqual([[]]);
});

test("choose revalidates the opening block; refusal retains the menu and query", () => {
  const { host, editor, callbacks, key } = setup();
  const dispatch = vi.spyOn(editor, "dispatchRoot");
  caret(host.querySelector("p")!);
  key("/");
  const input = document.querySelector<HTMLInputElement>(".shell-block-menu input")!;
  input.value = "Details";
  input.dispatchEvent(new Event("input"));
  editor.setDoc(doc(marker(pid("seed", 0), "paragraph"), text(pid("peer", 1), "Peer text")));
  key("Enter");
  expect(dispatch).not.toHaveBeenCalled();
  expect(callbacks.onCommit).not.toHaveBeenCalled();
  expect(callbacks.onRefusal).toHaveBeenLastCalledWith(expect.stringContaining("empty line"));
  expect(document.querySelector<HTMLElement>(".shell-block-menu")!.hidden).toBe(false);
  expect(input.value).toBe("Details");
  expect(document.activeElement).toBe(input);
});

test("outside dismissal and Cancel restore focus; destroy removes the chrome and root listener", () => {
  const { host, editor, key } = setup();
  caret(host.querySelector("p")!);
  key("/");
  document.getElementById("outside")!.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true }));
  expect(document.activeElement).toBe(host);
  key("/");
  document.querySelector<HTMLButtonElement>(".shell-block-cancel")!.click();
  expect(document.activeElement).toBe(host);
  editor.destroy();
  expect(document.querySelector(".shell-block-menu, .shell-block-plus")).toBeNull();
  expect(key("/").defaultPrevented).toBe(false);
});

test("inserted Details reaches the existing minimap frame through its DOM observer", async () => {
  const { Client } = await import("@zettel/collaboration");
  const { serialize } = await import("@zettel/model");
  const { mountMinimap } = await import("./minimap.ts");
  const { host, editor, key } = setup();
  const rail = document.createElement("aside");
  rail.id = "minimap";
  document.body.append(rail);
  const publishMargin = vi.fn();
  const minimap = await mountMinimap({ client: new Client("reader", serialize(editor.doc)) }, {
    document, indexedDB: null, record: "/block-menu-test", observe: () => () => {}, publishMargin,
  });
  try {
    caret(host.querySelector("p")!);
    key("/");
    document.getElementById("shell-block-details")!.click();
    const details = host.querySelector("details")!;
    details.open = true;
    await Promise.resolve();
    flush();
    const body = details.querySelector("p")!;
    expect(publishMargin.mock.lastCall![0].blocks.map((b: { handle: string }) => b.handle)).toContain(details.id);
    expect(publishMargin.mock.lastCall![0].blocks.map((b: { handle: string }) => b.handle)).toContain(body.id);
    details.open = false;
    await Promise.resolve();
    flush();
    expect(publishMargin.mock.lastCall![0].blocks.map((b: { handle: string }) => b.handle)).not.toContain(body.id);
  } finally { minimap!.destroy(); }
});

test("a populated block, range, blur, and active composition expose no insertion pin", () => {
  const { host, editor, key } = setup(doc(marker(pid("seed", 0), "paragraph"),
    text(pid("seed", 1), "text"), marker(pid("seed", 5), "paragraph")));
  const paragraphs = host.querySelectorAll("p");
  const plus = document.querySelector<HTMLButtonElement>(".shell-block-plus")!;
  caret(paragraphs[0]!);
  expect(plus.hidden).toBe(true);
  expect(key("/").defaultPrevented).toBe(false);
  caret(paragraphs[1]!);
  expect(plus.hidden).toBe(false);
  const composing = vi.spyOn(editor, "isComposing").mockReturnValue(true);
  document.dispatchEvent(new Event("selectionchange"));
  flush();
  expect(plus.hidden).toBe(true);
  expect(key("/").defaultPrevented).toBe(false);
  composing.mockRestore();
  caret(paragraphs[1]!);
  document.getElementById("outside")!.focus();
  flush();
  expect(plus.hidden).toBe(true);
  caret(paragraphs[0]!);
  getSelection()!.selectAllChildren(paragraphs[0]!);
  document.dispatchEvent(new Event("selectionchange"));
  flush();
  expect(plus.hidden).toBe(true);
  expect(key("/").defaultPrevented).toBe(false);
});

// The production sync boundary shows the materialized doc through setDoc after the wire echo.
// This gate stays red until the core caret-preservation fence is granted.
test("the inserted first-cell caret survives the materialized document returning through setDoc", () => {
  const { host, editor, key } = setup();
  caret(host.querySelector("p")!);
  key("/");
  document.getElementById("shell-block-table")!.click();
  expect(document.activeElement).toBe(host.querySelector("td"));
  editor.setDoc(deserialize(serialize(editor.doc)));
  expect(host.querySelector("td")!.matches(":focus")).toBe(true);
  expect(editor.activeSelection()).toMatchObject({ from: 1, to: 1, path: [expect.any(Object)] });
});

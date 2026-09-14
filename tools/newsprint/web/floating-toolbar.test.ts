// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { createAllocator, doc, marker, pid, positionCount, serialize, spliceAt, text } from "@zettel/model";
import type { Allocator } from "@zettel/model";
import { createEditor, type Editor } from "@zettel/editor";
import { isBodyBlock, readThreads } from "@zettel/marginalia";
import { Client } from "@zettel/collaboration";
import { nextCounterFor } from "@zettel/collaboration";
import { createWriter } from "./writes.ts";
import { createPeerRenderBoundary } from "./boundary-render.ts";
import { keysFor } from "./shortcuts.ts";
import { attachFloatingToolbar, FLOATING_TOOLBAR_CLASS, placeToolbar } from "./floating-toolbar.tsx";
import {
  DOCUMENT_FEATURES, REPLY_FEATURES, SURFACE_ATTR, registerSurface, resetSurfaceRegistry, surfaceAt,
} from "./surfaces.ts";

const TOOLBAR = `.${FLOATING_TOOLBAR_CLASS}`;
const css = readFileSync(resolve(process.cwd(), "tools/newsprint/web/newsprint.css"), "utf8");

const rect = (left: number, top: number, width: number, height: number): DOMRect => ({
  left,
  top,
  width,
  height,
  right: left + width,
  bottom: top + height,
  x: left,
  y: top,
  toJSON: () => ({}),
} as DOMRect);

afterEach(() => {
  window.getSelection()?.removeAllRanges();
  document.head.replaceChildren();
  document.body.replaceChildren();
  vi.useRealTimers();
});

const selectText = (host: HTMLElement, anchor: DOMRect): void => {
  host.textContent = "Zettel is different.";
  const text = host.firstChild as Text;
  const range = document.createRange();
  range.setStart(text, 0);
  range.setEnd(text, text.data.length);
  Object.defineProperty(range, "getBoundingClientRect", { value: () => anchor });
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
};

const setup = () => {
  const parent = document.createElement("div");
  const host = document.createElement("div");
  parent.append(host);
  document.body.append(parent);

  let current: { from: number; to: number } | null = { from: 3, to: 9 };
  const editor = {
    setBlockType: vi.fn(),
    todoList: vi.fn(),
    details: vi.fn(),
    underline: vi.fn(),
    strikethrough: vi.fn(),
    code: vi.fn(),
    link: vi.fn(),
  } as unknown as Editor;
  const comments: { from: number; to: number }[] = [];
  const detach = attachFloatingToolbar({
    alloc: createAllocator("toolbar-test", 10000),
    features: DOCUMENT_FEATURES,
    host,
    editor: () => editor,
    getSelection: () => current,
    onComment: (from, to) => comments.push({ from, to }),
  });

  return {
    parent,
    host,
    editor,
    comments,
    detach,
    setModelSelection: (next: { from: number; to: number } | null) => { current = next; },
    mouseup: () => host.dispatchEvent(new MouseEvent("mouseup", { bubbles: true })),
    // The shell lives on document.body, never beside the host -- it is position: fixed with
    // viewport coordinates, and any transformed ancestor would silently become its containing
    // block. See attachFloatingToolbar's own comment for the measured displacement.
    toolbar: () => document.querySelector<HTMLElement>(TOOLBAR),
  };
};

test("placeToolbar centers above the selection, flips below near the viewport top, and clamps horizontally", () => {
  expect(placeToolbar(rect(200, 120, 40, 12), rect(0, 0, 100, 32), { width: 500, height: 500 }))
    .toEqual({ left: 170, top: 80, side: "above" });
  expect(placeToolbar(rect(200, 12, 40, 12), rect(0, 0, 100, 32), { width: 500, height: 500 }))
    .toEqual({ left: 170, top: 32, side: "below" });
  expect(placeToolbar(rect(2, 120, 10, 12), rect(0, 0, 100, 32), { width: 500, height: 500 }).left)
    .toBe(8);
  expect(placeToolbar(rect(200, 120, 40, 12), rect(0, 0, 100, 32), { width: 500, height: 500 }, 4))
    .toEqual({ left: 170, top: 84, side: "above" });
});

test("a real selection shows the toolbar and a collapsed selection hides it", () => {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 600 });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: 400 });
  const { host, toolbar, mouseup, setModelSelection } = setup();

  selectText(host, rect(200, 100, 80, 16));
  mouseup();

  expect(toolbar()?.classList.contains("is-open")).toBe(true);
  expect(toolbar()?.parentElement?.style.left).toBe("100px");
  expect(toolbar()?.parentElement?.style.top).toBe("56px");

  setModelSelection({ from: 5, to: 5 });
  window.getSelection()?.collapse(host.firstChild, 0);
  mouseup();

  expect(toolbar()?.classList.contains("is-open")).toBe(false);
});

test("the toolbar stays out of hit-testing until an upward pointer selection is released", () => {
  const { host, toolbar } = setup();

  // A backward/upward gesture starts in the editor. `selectionchange` fires repeatedly while
  // the primary button is still down; painting the toolbar during that window can put it under
  // the moving pointer and turn the release into a toolbar hit, collapsing the range.
  host.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
  selectText(host, rect(200, 100, 80, 16));
  document.dispatchEvent(new Event("selectionchange"));

  expect(toolbar()?.classList.contains("is-open"), "no overlay may enter the active drag path").toBe(false);

  // Listen at document scope: if the pointer leaves the editor, the gesture still has one
  // reliable completion boundary and the finished range can then summon the toolbar.
  document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }));
  expect(toolbar()?.classList.contains("is-open")).toBe(true);
  expect(window.getSelection()?.toString()).toBe("Zettel is different.");
});

test("a pointer selection canceled outside the page does not suppress later selections", () => {
  const { host, toolbar } = setup();
  host.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
  selectText(host, rect(200, 100, 80, 16));
  document.dispatchEvent(new Event("selectionchange"));
  expect(toolbar()?.classList.contains("is-open")).toBe(false);

  window.dispatchEvent(new Event("blur"));
  document.dispatchEvent(new Event("selectionchange"));

  expect(toolbar()?.classList.contains("is-open")).toBe(true);
});

test("comment button calls onComment with the latest model selection and hides", () => {
  const { host, toolbar, mouseup, comments } = setup();
  selectText(host, rect(200, 100, 80, 16));
  mouseup();

  toolbar()?.querySelector<HTMLButtonElement>("[aria-label='Comment on selection']")?.click();

  expect(comments).toEqual([{ from: 3, to: 9 }]);
  expect(toolbar()?.classList.contains("is-open")).toBe(false);

  // Filing the thread repaints the document and pane; browsers deliver the resulting
  // selectionchange after the click callback's immediate hide. The consumed selection must
  // not summon the toolbar a second time.
  document.dispatchEvent(new Event("selectionchange"));
  expect(toolbar()?.classList.contains("is-open")).toBe(false);
});

test("formatting buttons run editor commands against the preserved selection", () => {
  const { host, toolbar, mouseup, editor } = setup();
  selectText(host, rect(200, 100, 80, 16));
  mouseup();

  toolbar()?.querySelector<HTMLButtonElement>("[aria-label='Heading 1']")?.click();
  toolbar()?.querySelector<HTMLButtonElement>("[aria-label='Todo list']")?.click();
  toolbar()?.querySelector<HTMLButtonElement>("[aria-label='Collapse selection']")?.click();
  toolbar()?.querySelector<HTMLButtonElement>("[aria-label='Underline']")?.click();
  toolbar()?.querySelector<HTMLButtonElement>("[aria-label='Strikethrough']")?.click();
  toolbar()?.querySelector<HTMLButtonElement>("[aria-label='Inline code']")?.click();

  expect(editor.setBlockType).toHaveBeenCalledWith("heading");
  expect(editor.todoList).toHaveBeenCalledOnce();
  expect(editor.details).toHaveBeenCalledOnce();
  expect(editor.underline).toHaveBeenCalledOnce();
  expect(editor.strikethrough).toHaveBeenCalledOnce();
  expect(editor.code).toHaveBeenCalledOnce();
});

test("formatting buttons expose and refresh the current selection state", async () => {
  const root = document.createElement("div");
  document.body.append(root);
  const editor = createEditor({ agent: "julian" }).mount(root);
  editor.type("Security");
  editor.selectAll();

  const detach = attachFloatingToolbar({
    alloc: createAllocator("toolbar-test", 10000),
    features: DOCUMENT_FEATURES,
    host: root,
    editor: () => editor,
    getSelection: () => editor.selectionOffsets(),
    onComment: () => {},
  });
  root.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));

  const codeButton = () => document.querySelector<HTMLButtonElement>("[aria-label='Inline code']")!;
  expect(codeButton().getAttribute("aria-pressed")).toBe("false");
  codeButton().click();
  await Promise.resolve();
  expect(codeButton().getAttribute("aria-pressed")).toBe("true");
  expect(document.querySelector("[aria-label='Comment on selection']")?.hasAttribute("aria-pressed")).toBe(false);

  detach();
  editor.destroy();
});

test("formatting tooltips show the keyboard gesture beside the action", () => {
  const { toolbar } = setup();
  const tooltipFor = (label: string): string | null => {
    const button = toolbar()?.querySelector<HTMLButtonElement>(`[aria-label='${label}']`);
    const describedBy = button?.getAttribute("aria-describedby");
    return describedBy === null || describedBy === undefined
      ? null
      : document.getElementById(describedBy)?.getAttribute("data-label") ?? null;
  };

  expect(tooltipFor("Paragraph")).toBe(`Paragraph\n${keysFor("paragraph")}`);
  expect(tooltipFor("Heading 2")).toBe(`Heading 2\n${keysFor("heading-2")}`);
  expect(tooltipFor("Code block")).toBe("Code block\n``` + Enter");
  expect(tooltipFor("Bulleted list")).toBe("Bulleted list\n- + Space");
  expect(tooltipFor("Todo list")).toBe("Todo list\n[ ] + Space");
  expect(tooltipFor("Blockquote")).toBe("Blockquote\n> + Space");
  expect(tooltipFor("Underline")).toBe(`Underline\n${keysFor("underline")}`);
  expect(tooltipFor("Strikethrough")).toBe(`Strikethrough\n${keysFor("strikethrough")}`);
  expect(tooltipFor("Inline code")).toBe(`Inline code\n${keysFor("inline-code")}`);
  expect(tooltipFor("Edit link")).toBe(`Edit link\n${keysFor("link")}`);
  expect(tooltipFor("Comment on selection")).toBe(`Comment on selection\n${keysFor("comment")}`);
});

test("a keyboard formatting command returns focus to the editor when its toolbar rerenders", () => {
  const { host, toolbar, mouseup } = setup();
  host.tabIndex = 0;
  selectText(host, rect(200, 100, 80, 16));
  mouseup();
  const todo = toolbar()!.querySelector<HTMLButtonElement>("[aria-label='Todo list']")!;
  todo.focus();

  todo.click();

  expect(document.activeElement).toBe(host);
});

test("todo button turns a multi-block selection into task list items", () => {
  const root = document.createElement("div");
  document.body.append(root);
  const editor = createEditor({ agent: "julian" }).mount(root);
  editor.type("one");
  editor.dispatch([
    spliceAt(editor.doc, positionCount(editor.doc), 0, [marker(pid("julian", 50), "paragraph"), text(pid("julian", 51), "two")]),
  ]);

  const first = root.querySelectorAll("p")[0]!.firstChild as Text;
  const second = root.querySelectorAll("p")[1]!.firstChild as Text;
  const range = document.createRange();
  range.setStart(first, 0);
  range.setEnd(second, second.data.length);
  Object.defineProperty(range, "getBoundingClientRect", { value: () => rect(200, 100, 80, 16) });
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);

  const detach = attachFloatingToolbar({
    alloc: createAllocator("toolbar-test", 10000),
    features: DOCUMENT_FEATURES,
    host: root,
    editor: () => editor,
    getSelection: () => editor.selectionOffsets(),
    onComment: () => {},
  });

  root.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  document.querySelector<HTMLButtonElement>("[aria-label='Todo list']")?.click();

  expect(root.querySelectorAll("ul > li")).toHaveLength(2);
  const boxes = root.querySelectorAll<HTMLInputElement>('input[type="checkbox"][data-z-task-checkbox="true"]');
  expect(boxes).toHaveLength(2);
  expect([...boxes].map((box) => box.checked)).toEqual([false, false]);

  detach();
  editor.destroy();
});

test("Collapse selection wraps the selected blocks in one details block", () => {
  const root = document.createElement("div");
  document.body.append(root);
  const list = pid("base", 10);
  const editor = createEditor({
    agent: "julian",
    doc: doc(
      marker(pid("base", 0), "paragraph"), text(pid("base", 1), "one"),
      marker(list, "list"), marker(pid("base", 11), "list-item", {}, list), text(pid("base", 12), "two"),
    ),
  }).mount(root);

  const first = root.querySelector("p")!.firstChild as Text;
  const second = root.querySelector("li")!.firstChild as Text;
  const range = document.createRange();
  range.setStart(first, 1);
  range.setEnd(second, 2);
  Object.defineProperty(range, "getBoundingClientRect", { value: () => rect(200, 100, 80, 16) });
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);

  const detach = attachFloatingToolbar({
    alloc: createAllocator("toolbar-test", 10000),
    features: DOCUMENT_FEATURES,
    host: root,
    editor: () => editor,
    getSelection: () => editor.selectionOffsets(),
    onComment: () => {},
  });

  root.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  document.querySelector<HTMLButtonElement>("[aria-label='Collapse selection']")?.click();

  const disclosure = root.querySelector("details")!;
  expect(disclosure.querySelector(":scope > summary")?.textContent).toBe("Details");
  expect(disclosure.querySelector(":scope > p")?.textContent).toBe("one");
  expect(disclosure.querySelector(":scope > ul > li")?.textContent).toBe("two");
  expect(root.querySelectorAll(":scope > p")).toHaveLength(0);
  expect(root.querySelectorAll(":scope > ul")).toHaveLength(0);
  expect(window.getSelection()?.toString()).toBe("Details");

  editor.undo();
  expect(root.querySelector(":scope > p")?.textContent).toBe("one");
  expect(root.querySelector(":scope > ul > li")?.textContent).toBe("two");

  detach();
  editor.destroy();
});

test("link editor applies and removes links through editor.link", () => {
  const { host, toolbar, mouseup, editor } = setup();
  selectText(host, rect(200, 100, 80, 16));
  mouseup();

  toolbar()?.querySelector<HTMLButtonElement>("[aria-label='Edit link']")?.click();
  const input = toolbar()?.querySelector<HTMLInputElement>(".floating-link-input")!;
  input.value = "https://example.com";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  toolbar()?.querySelector<HTMLButtonElement>("[aria-label='Apply link']")?.click();
  expect(editor.link).toHaveBeenCalledWith("https://example.com");

  selectText(host, rect(200, 100, 80, 16));
  mouseup();
  toolbar()?.querySelector<HTMLButtonElement>("[aria-label='Edit link']")?.click();
  toolbar()?.querySelector<HTMLButtonElement>("[aria-label='Remove link']")?.click();
  expect(editor.link).toHaveBeenCalledWith(null);
});

test("link editor preserves the document selection while its input is focused", () => {
  const root = document.createElement("div");
  document.body.append(root);
  const editor = createEditor({ agent: "julian" }).mount(root);
  editor.type("hello link");
  editor.selectAll();

  const detach = attachFloatingToolbar({
    alloc: createAllocator("toolbar-test", 10000),
    features: DOCUMENT_FEATURES,
    host: root,
    editor: () => editor,
    getSelection: () => editor.selectionOffsets(),
    onComment: () => {},
  });

  root.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  const toolbar = root.parentElement!.querySelector<HTMLElement>(TOOLBAR)!;
  toolbar.querySelector<HTMLButtonElement>("[aria-label='Edit link']")?.click();
  const input = toolbar.querySelector<HTMLInputElement>(".floating-link-input")!;
  input.value = "https://example.com";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  toolbar.querySelector<HTMLButtonElement>("[aria-label='Apply link']")?.click();

  expect(root.querySelector("a")?.getAttribute("href")).toBe("https://example.com");

  editor.selectAll();
  root.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  toolbar.querySelector<HTMLButtonElement>("[aria-label='Edit link']")?.click();
  expect(toolbar.querySelector<HTMLInputElement>(".floating-link-input")?.value).toBe("https://example.com");
  toolbar.querySelector<HTMLButtonElement>("[aria-label='Remove link']")?.click();
  expect(root.querySelector("a")).toBeNull();

  detach();
  editor.destroy();
});

test("editor links reveal their preview without opening, while the preview URL remains navigable", () => {
  vi.useFakeTimers();
  const style = document.createElement("style");
  style.textContent = css;
  document.head.append(style);
  const root = document.createElement("div");
  document.body.append(root);
  const editor = createEditor({ agent: "julian" }).mount(root);
  editor.type("linked phrase");
  editor.selectAll();
  editor.link("https://example.com/initial");

  const detach = attachFloatingToolbar({
    alloc: createAllocator("toolbar-test", 10000),
    features: DOCUMENT_FEATURES,
    host: root,
    editor: () => editor,
    getSelection: () => editor.selectionOffsets(),
    onComment: () => {},
  });

  const anchor = root.querySelector("a")!;
  Object.defineProperty(anchor, "getBoundingClientRect", { value: () => rect(180, 100, 90, 18) });
  const linkedText = anchor.firstChild!;
  window.getSelection()!.collapse(linkedText, 3);
  vi.advanceTimersByTime(50);
  anchor.dispatchEvent(new MouseEvent("mouseover", {
    bubbles: true,
    relatedTarget: root,
    clientX: 224,
    clientY: 108,
  }));

  vi.advanceTimersByTime(140);
  let preview = document.querySelector<HTMLElement>(".floating-link-preview")!;
  expect(preview.textContent).toContain("https://example.com/initial");
  const open = preview.querySelector<HTMLAnchorElement>(".floating-link-target")!;
  expect(open.tagName).toBe("A");
  expect(open.getAttribute("href")).toBe("https://example.com/initial");
  expect(open.getAttribute("target")).toBe("_blank");
  expect(open.getAttribute("rel")).toBe("noopener noreferrer");
  expect(getComputedStyle(open).cursor).toBe("pointer");
  expect(preview.querySelector("button[aria-label='Edit link'] svg.lucide-pencil")).not.toBeNull();

  // A native selectionchange may arrive after pressing a hovered action, before its click.
  window.getSelection()!.removeAllRanges();
  open.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true }));
  document.dispatchEvent(new Event("selectionchange"));
  expect(document.querySelector(".floating-link-target")).toBe(open);

  preview.querySelector<HTMLButtonElement>("[aria-label='Close link preview']")!.click();
  expect(document.querySelector(".floating-link-preview")).toBeNull();

  const openWindow = vi.spyOn(window, "open").mockImplementation(() => null);
  const click = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
  anchor.dispatchEvent(click);
  expect(click.defaultPrevented).toBe(true);
  expect(openWindow).not.toHaveBeenCalled();

  preview = document.querySelector<HTMLElement>(".floating-link-preview")!;
  expect(preview).not.toBeNull();
  document.dispatchEvent(new Event("selectionchange"));
  expect(document.querySelector(".floating-link-preview"), "a trailing native selectionchange must not dismiss an explicitly clicked preview")
    .not.toBeNull();
  const reopenedTarget = preview.querySelector<HTMLAnchorElement>(".floating-link-target")!;
  expect(reopenedTarget.getAttribute("href")).toBe("https://example.com/initial");
  expect(reopenedTarget.getAttribute("target")).toBe("_blank");

  preview.querySelector<HTMLButtonElement>("[aria-label='Edit link']")!.click();
  const input = document.querySelector<HTMLInputElement>(".floating-link-input")!;
  expect(input.value).toBe("https://example.com/initial");
  input.value = "https://example.com/edited";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  document.querySelector<HTMLButtonElement>("[aria-label='Apply link']")!.click();

  expect(root.querySelector("a")?.getAttribute("href")).toBe("https://example.com/edited");

  openWindow.mockRestore();
  detach();
  editor.destroy();
});

test("a blocked link can be previewed for editing but cannot be opened", () => {
  vi.useFakeTimers();
  const root = document.createElement("div");
  document.body.append(root);
  const editor = createEditor({ agent: "julian" }).mount(root);
  editor.type("unsafe link");
  editor.selectAll();
  editor.link("javascript:alert(1)");

  const detach = attachFloatingToolbar({
    alloc: createAllocator("toolbar-test", 10000),
    features: DOCUMENT_FEATURES,
    host: root,
    editor: () => editor,
    getSelection: () => editor.selectionOffsets(),
    onComment: () => {},
  });

  const anchor = root.querySelector("a")!;
  expect(anchor.hasAttribute("href"), "fixture: the renderer must have blocked this scheme").toBe(false);
  window.getSelection()!.collapse(anchor.firstChild!, 2);
  vi.advanceTimersByTime(50);
  anchor.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: root }));
  vi.advanceTimersByTime(140);

  expect(document.querySelector(".floating-link-preview")).not.toBeNull();
  expect(document.querySelector("[aria-label='Open link in new tab']")).toBeNull();
  expect(document.querySelector(".floating-link-target")?.tagName).toBe("SPAN");

  document.querySelector<HTMLButtonElement>("[aria-label='Edit link']")!.click();
  expect(document.querySelector<HTMLInputElement>(".floating-link-input")?.value).toBe("javascript:alert(1)");

  detach();
  editor.destroy();
});

test("detach removes the toolbar shell and stops later mouseups", () => {
  const { parent, host, toolbar, mouseup, detach } = setup();
  selectText(host, rect(200, 100, 80, 16));
  mouseup();
  expect(toolbar()).toBeTruthy();

  detach();
  expect(document.querySelector(".floating-toolbar-shell")).toBeNull();

  mouseup();
  expect(document.querySelector(".floating-toolbar-shell")).toBeNull();
});

const seatAllocator = (agent: string, names: readonly string[]): Allocator => {
  let next = nextCounterFor(names, agent);
  return {
    agent,
    alloc: (n) => Array.from({ length: n }, () => ({ agent, counter: next++ })),
    observe: (id) => { if (id.agent === agent && id.counter >= next) next = id.counter + 1; },
  };
};

test("a real DOM selection's toolbar comment anchors a thread to exactly the selected text", () => {
  const empty = serialize(doc(marker(pid("julian", 0), "paragraph")));
  const client = new Client("julian", empty);
  client.insertText(1, "Zettel is different.", "test", 1_785_000_000_000);

  const root = document.createElement("div");
  document.body.append(root);
  const editor = createEditor({
    agent: "julian", doc: client.doc, showBlock: isBodyBlock,
    alloc: seatAllocator("julian", client.files().map((f) => f.name)),
  }).mount(root);

  const writer = createWriter({
    editorReady: () => true,
    client, editor, post: () => {},
    scheduler: { flush: () => {}, pendingCount: () => 0, onCommit: () => {}, setComposing: () => {} },
    // Task 8 fix round 1, Finding 1: writes.ts's render now goes through the shared boundary
    // instead of calling `editor.setDoc` directly -- this test isn't about the boundary's own
    // policy, so a plain "render immediately" one, same shape as writes.test.ts's own.
    boundary: createPeerRenderBoundary({
      pendingLocalEdits: () => 0,
      composing: () => false,
      flush: () => {},
      render: () => { editor.setDoc(client.doc); },
    }),
  });

  const selected = "is different";
  const textNode = root.querySelector("p")!.firstChild as Text;
  const start = textNode.data.indexOf(selected);
  const range = document.createRange();
  range.setStart(textNode, start);
  range.setEnd(textNode, start + selected.length);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);

  let mintedHandle: string | null = null;
  const detach = attachFloatingToolbar({
    alloc: createAllocator("toolbar-test", 10000),
    features: DOCUMENT_FEATURES,
    host: root,
    editor: () => editor,
    getSelection: () => editor.selectionOffsets(),
    onComment: (from, to) => { mintedHandle = writer.comment(from, to); },
  });

  root.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  document.querySelector<HTMLButtonElement>("[aria-label='Comment on selection']")?.click();

  expect(mintedHandle).not.toBeNull();
  const thread = readThreads(editor.doc).find((t) => t.handle === mintedHandle);
  expect(thread?.anchorText).toBe(selected);

  detach();
  editor.destroy();
});

// ---- the toolbar renders the surface's vocabulary, not a fixed one ------------------------

const labelsOnScreen = (): (string | null)[] =>
  [...document.querySelectorAll(".floating-toolbar-btn")].map((b) => b.getAttribute("aria-label"));

const bareHost = (): HTMLElement => {
  const parent = document.createElement("div");
  const host = document.createElement("div");
  parent.append(host);
  document.body.append(parent);
  return host;
};

test("a nested-host selection keeps formatting tools but omits the root-only comment action", () => {
  const host = bareHost();
  selectText(host, rect(100, 100, 80, 16));
  const detach = attachFloatingToolbar({
    alloc: createAllocator("toolbar-test", 10000),
    features: DOCUMENT_FEATURES,
    host,
    editor: () => null,
    getSelection: () => ({ from: 1, to: 8, commentable: false }),
    onComment: vi.fn(),
  });

  host.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  expect(document.querySelector(TOOLBAR)?.classList.contains("is-open")).toBe(true);
  expect(labelsOnScreen()).toContain("Heading 2");
  expect(labelsOnScreen()).not.toContain("Comment on selection");
  detach();
});

test("a reply toolbar offers headings and flat blocks, with no comment button", () => {
  const detach = attachFloatingToolbar({
    alloc: createAllocator("toolbar-test", 10000),
    features: REPLY_FEATURES,
    host: bareHost(),
    editor: () => null,
    getSelection: () => null,
  });
  const labels = labelsOnScreen();
  // Julian reopened H1-H3 on 2026-09-10; the format now backs these buttons.
  for (const present of ["Heading 1", "Heading 2", "Heading 3"]) {
    expect(labels, `a reply must offer ${present}`).toContain(present);
  }
  expect(labels).not.toContain("Collapse selection");
  for (const present of ["Paragraph", "Code block", "Todo list", "Bulleted list", "Blockquote"]) {
    expect(labels, `a reply must offer ${present} now that the record can keep it`).toContain(present);
  }
  expect(labels).not.toContain("Comment on selection");
  // Inline marks stay: they ARE representable, and round-trip through the record intact.
  expect(labels).toContain("Inline code");
  expect(labels).toContain("Edit link");
  detach();
});

test("a document toolbar keeps headings and the comment button", () => {
  const detach = attachFloatingToolbar({
    alloc: createAllocator("toolbar-test", 10000),
    features: DOCUMENT_FEATURES,
    host: bareHost(),
    editor: () => null,
    getSelection: () => null,
    onComment: () => {},
  });
  const labels = labelsOnScreen();
  expect(labels).toContain("Heading 1");
  expect(labels).toContain("Heading 2");
  expect(labels).toContain("Heading 3");
  expect(labels).toContain("Collapse selection");
  expect(labels).toContain("Comment on selection");
  detach();
});

// PIN 2, the stamp is WRITTEN. Task 1's surfaces.test.ts proved surfaceAt can READ one.
test("the shell is stamped with the surface id it serves", () => {
  const detach = attachFloatingToolbar({
    alloc: createAllocator("toolbar-test", 10000),
    features: REPLY_FEATURES,
    surfaceId: "surface-7",
    host: bareHost(),
    editor: () => null,
    getSelection: () => null,
  });
  expect(document.querySelector(".floating-toolbar-shell")!.getAttribute(SURFACE_ATTR)).toBe("surface-7");
  detach();
});

// PIN 2, END TO END -- the case a containment walk gets wrong.
//
// The toolbar's BUTTONS never steal focus: IconButton preventDefaults on mousedown, and
// Button spreads that handler onto the real <button>. But the link form's <input> takes focus
// deliberately (a URL field you cannot type into is not a URL field), and the shell is a
// SIBLING of the host -- so a containment walk from that input finds no registered surface,
// and every chord issued while the link editor is open would go dead.
test("a chord issued with focus in the link input resolves to the stamped surface", () => {
  resetSurfaceRegistry();
  const host = bareHost();
  const handle = registerSurface({ host, editor: () => null, features: REPLY_FEATURES });
  const detach = attachFloatingToolbar({
    alloc: createAllocator("toolbar-test", 10000),
    features: REPLY_FEATURES,
    surfaceId: handle.id,
    host,
    editor: () => null,
    getSelection: () => ({ from: 0, to: 3 }),
  });

  document.querySelector<HTMLButtonElement>("[aria-label='Edit link']")!.click();
  const input = document.querySelector<HTMLInputElement>(".floating-link-input")!;
  input.focus();
  expect(document.activeElement, "fixture: the link input must actually hold focus").toBe(input);
  expect(host.contains(input), "fixture: the shell must be OUTSIDE the host or this proves nothing").toBe(false);

  expect(surfaceAt(document.activeElement)?.features).toBe(REPLY_FEATURES);

  detach();
  resetSurfaceRegistry();
});

// THE POSITIONING INVARIANT, and the one that would have caught the misplaced composer
// toolbar. The shell is `position: fixed` with VIEWPORT coordinates; a `transform`, `filter`
// or `will-change: transform` on any ancestor makes that ancestor its containing block and
// silently reinterprets those coordinates against the ancestor's box.
//
// jsdom computes no layout, so this cannot assert pixels -- it asserts the STRUCTURAL fact the
// pixels depend on: the shell is a child of <body>, so it has no ancestor that could ever
// become its containing block. Measured proof of the failure it prevents lives in
// tools/newsprint/e2e/margin-repro.e2e.ts.
test("the shell is a direct child of body, whatever the host is nested in", () => {
  const outer = document.createElement("div");
  outer.style.transform = "translate3d(100%, 0, 0)"; // the #pane slide-in, in miniature
  const host = document.createElement("div");
  outer.append(host);
  document.body.append(outer);

  const detach = attachFloatingToolbar({
    alloc: createAllocator("toolbar-test", 10000),
    features: REPLY_FEATURES,
    host,
    editor: () => null,
    getSelection: () => null,
  });

  const shell = document.querySelector<HTMLElement>(".floating-toolbar-shell")!;
  expect(shell.parentElement, "the shell must not live inside a transformable ancestor").toBe(document.body);
  expect(outer.contains(shell), "and specifically not inside the transformed one").toBe(false);
  detach();
});

test("detach removes the shell", () => {
  const detach = attachFloatingToolbar({
    alloc: createAllocator("toolbar-test", 10000),
    features: REPLY_FEATURES,
    host: bareHost(),
    editor: () => null,
    getSelection: () => null,
  });
  expect(document.querySelectorAll(".floating-toolbar-shell")).toHaveLength(1);
  detach();
  expect(document.querySelectorAll(".floating-toolbar-shell")).toHaveLength(0);
});

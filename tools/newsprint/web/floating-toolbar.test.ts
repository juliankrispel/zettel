// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { doc, marker, pid, positionCount, serialize, spliceAt, text } from "@zettel/model";
import type { Allocator } from "@zettel/model";
import { createEditor, type Editor } from "@zettel/editor";
import { isBodyBlock, readThreads } from "@zettel/marginalia";
import { Client } from "../../collab-proto/src/client-core.ts";
import { nextCounterFor } from "../../collab-proto/src/doc-dir.ts";
import { createWriter } from "./writes.ts";
import { createPeerRenderBoundary } from "./boundary-render.ts";
import { attachFloatingToolbar, FLOATING_TOOLBAR_CLASS, placeToolbar } from "./floating-toolbar.tsx";

const TOOLBAR = `.${FLOATING_TOOLBAR_CLASS}`;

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
  document.body.replaceChildren();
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
    code: vi.fn(),
    link: vi.fn(),
  } as unknown as Editor;
  const comments: { from: number; to: number }[] = [];
  const detach = attachFloatingToolbar({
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
    toolbar: () => parent.querySelector<HTMLElement>(TOOLBAR),
  };
};

test("placeToolbar centers above the selection, flips below near the viewport top, and clamps horizontally", () => {
  expect(placeToolbar(rect(200, 120, 40, 12), rect(0, 0, 100, 32), { width: 500, height: 500 }))
    .toEqual({ left: 170, top: 80, side: "above" });
  expect(placeToolbar(rect(200, 12, 40, 12), rect(0, 0, 100, 32), { width: 500, height: 500 }))
    .toEqual({ left: 170, top: 32, side: "below" });
  expect(placeToolbar(rect(2, 120, 10, 12), rect(0, 0, 100, 32), { width: 500, height: 500 }).left)
    .toBe(8);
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

test("comment button calls onComment with the latest model selection and hides", () => {
  const { host, toolbar, mouseup, comments } = setup();
  selectText(host, rect(200, 100, 80, 16));
  mouseup();

  toolbar()?.querySelector<HTMLButtonElement>("[aria-label='Comment on selection']")?.click();

  expect(comments).toEqual([{ from: 3, to: 9 }]);
  expect(toolbar()?.classList.contains("is-open")).toBe(false);
});

test("formatting buttons run editor commands against the preserved selection", () => {
  const { host, toolbar, mouseup, editor } = setup();
  selectText(host, rect(200, 100, 80, 16));
  mouseup();

  toolbar()?.querySelector<HTMLButtonElement>("[aria-label='Heading 1']")?.click();
  toolbar()?.querySelector<HTMLButtonElement>("[aria-label='Todo list']")?.click();
  toolbar()?.querySelector<HTMLButtonElement>("[aria-label='Inline code']")?.click();

  expect(editor.setBlockType).toHaveBeenCalledWith("heading");
  expect(editor.todoList).toHaveBeenCalledOnce();
  expect(editor.code).toHaveBeenCalledOnce();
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
    host: root,
    editor: () => editor,
    getSelection: () => editor.selectionOffsets(),
    onComment: () => {},
  });

  root.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  root.parentElement!.querySelector<HTMLButtonElement>("[aria-label='Todo list']")?.click();

  expect(root.querySelectorAll("ul > li")).toHaveLength(2);
  const boxes = root.querySelectorAll<HTMLInputElement>('input[type="checkbox"][data-z-task-checkbox="true"]');
  expect(boxes).toHaveLength(2);
  expect([...boxes].map((box) => box.checked)).toEqual([false, false]);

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

test("detach removes the toolbar shell and stops later mouseups", () => {
  const { parent, host, toolbar, mouseup, detach } = setup();
  selectText(host, rect(200, 100, 80, 16));
  mouseup();
  expect(toolbar()).toBeTruthy();

  detach();
  expect(parent.querySelector(".floating-toolbar-shell")).toBeNull();

  mouseup();
  expect(parent.querySelector(".floating-toolbar-shell")).toBeNull();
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
  client.insertText(1, "Zettel is different.", 1_785_000_000_000);

  const root = document.createElement("div");
  document.body.append(root);
  const editor = createEditor({
    agent: "julian", doc: client.doc, showBlock: isBodyBlock,
    alloc: seatAllocator("julian", client.files().map((f) => f.name)),
  }).mount(root);

  const writer = createWriter({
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
    host: root,
    editor: () => editor,
    getSelection: () => editor.selectionOffsets(),
    onComment: (from, to) => { mintedHandle = writer.comment(from, to); },
  });

  root.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  root.parentElement!.querySelector<HTMLButtonElement>("[aria-label='Comment on selection']")?.click();

  expect(mintedHandle).not.toBeNull();
  const thread = readThreads(editor.doc).find((t) => t.handle === mintedHandle);
  expect(thread?.anchorText).toBe(selected);

  detach();
  editor.destroy();
});

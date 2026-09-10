// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Editor } from "@zettel/editor";
import { createAllocator, doc, marker, pid, text } from "@zettel/model";
import { afterEach, expect, test, vi } from "vitest";
import { createEditorMount } from "../editor-mount.ts";
import type { EditorMount } from "../editor-mount-contract.ts";
import type { EditorMountSession } from "../editor-mount.ts";
import { registeredSurfaceCount, resetSurfaceRegistry } from "../surfaces.ts";
import { withShellToolbar } from "./toolbar.ts";

const css = readFileSync(resolve(process.cwd(), "tools/newsprint/web/.shell/toolbar.css"), "utf8");

const rect = (left: number, top: number, width: number, height: number): DOMRect => ({
  left, top, width, height,
  right: left + width,
  bottom: top + height,
  x: left,
  y: top,
  toJSON: () => ({}),
} as DOMRect);

const selectText = (host: HTMLElement): void => {
  host.textContent = "Selected words";
  const range = document.createRange();
  range.setStart(host.firstChild!, 0);
  range.setEnd(host.firstChild!, 8);
  Object.defineProperty(range, "getBoundingClientRect", { value: () => rect(200, 100, 80, 16) });
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
};

const placeCaretAtEnd = (host: HTMLElement): void => {
  const text = host.querySelector("p")!.firstChild!;
  const range = document.createRange();
  range.setStart(text, text.textContent!.length);
  range.collapse(true);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
};

afterEach(() => {
  window.getSelection()?.removeAllRanges();
  document.body.replaceChildren();
  resetSurfaceRegistry();
});

test("the shell adapter mounts the existing format/link toolbar and tears it down with the editor", () => {
  let selection: { from: number; to: number } | null = { from: 0, to: 8 };
  const destroy = vi.fn();
  const editor = {
    selectionOffsets: () => selection,
    bold: vi.fn(),
    destroy,
  } as unknown as Editor;
  const mount = vi.fn<EditorMount>(() => editor);
  const createMount = vi.fn((_session: EditorMountSession): EditorMount => mount);
  const wrapped = withShellToolbar(createMount);
  const host = document.createElement("div");
  document.body.append(host);

  const mounted = wrapped({ agent: "agent/toolbar-test", shelf: () => null })(doc(), host, {
    onCommit: vi.fn(),
    onPassageArrival: vi.fn(),
    onRefusal: vi.fn(),
  });

  expect(createMount).toHaveBeenCalledOnce();
  expect(mount).toHaveBeenCalledOnce();
  expect(registeredSurfaceCount()).toBe(1);
  expect(document.querySelector(".floating-toolbar-shell")?.parentElement).toBe(document.body);

  selectText(host);
  host.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  const toolbar = document.querySelector<HTMLElement>(".floating-toolbar")!;
  expect(toolbar.classList.contains("is-open")).toBe(true);
  expect(toolbar.querySelector("[aria-label='Bold']")).not.toBeNull();
  expect(toolbar.querySelector("[aria-label='Edit link']")).not.toBeNull();
  expect(toolbar.querySelector("[aria-label='Comment on selection']")).toBeNull();

  toolbar.querySelector<HTMLButtonElement>("[aria-label='Bold']")!.click();
  expect(editor.bold).toHaveBeenCalledOnce();

  selection = { from: 4, to: 4 };
  window.getSelection()!.collapse(host.firstChild, 4);
  host.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  expect(toolbar.classList.contains("is-open")).toBe(false);

  mounted.destroy();
  expect(destroy).toHaveBeenCalledOnce();
  expect(document.querySelector(".floating-toolbar-shell")).toBeNull();
  expect(registeredSurfaceCount()).toBe(0);
});

test("the shell adapter routes Markdown input rules and heading shortcuts to the mounted editor", () => {
  const host = document.createElement("main");
  document.body.append(host);
  const alloc = createAllocator("agent/shortcut-test", 100);
  const editor = withShellToolbar(createEditorMount)({
    agent: "agent/shortcut-test",
    alloc,
    shelf: () => null,
  })(
    doc(marker(pid("seed", 0), "paragraph"), text(pid("seed", 1), "-")),
    host,
    { onCommit: vi.fn(), onPassageArrival: vi.fn(), onRefusal: vi.fn() },
  );

  placeCaretAtEnd(host);
  const space = new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true });
  host.dispatchEvent(space);
  expect(space.defaultPrevented).toBe(true);
  expect(host.querySelector("ul > li")).not.toBeNull();

  editor.setDoc(doc(marker(pid("next", 0), "paragraph"), text(pid("next", 1), "Title")));
  placeCaretAtEnd(host);
  const heading = new KeyboardEvent("keydown", {
    key: "1", metaKey: true, altKey: true, bubbles: true, cancelable: true,
  });
  host.dispatchEvent(heading);
  expect(heading.defaultPrevented).toBe(true);
  expect(host.querySelector("h1")?.textContent).toBe("Title");

  editor.destroy();
  const afterDestroy = new KeyboardEvent("keydown", {
    key: "1", metaKey: true, altKey: true, bubbles: true, cancelable: true,
  });
  host.dispatchEvent(afterDestroy);
  expect(afterDestroy.defaultPrevented).toBe(false);
});

test("toolbar.css consumes the ruled tokens and pins the Paper button treatments", () => {
  expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
  expect([...css.matchAll(/border-radius:\s*([^;]+);/g)].map((match) => match[1]!.trim()))
    .toEqual(["var(--radius-control)", "var(--radius-control)", "var(--radius-control)"]);
  expect([...css.matchAll(/font-family:\s*([^;]+);/g)].every((match) => match[1]!.trim().startsWith("var(")))
    .toBe(true);
  expect([...css.matchAll(/font-size:\s*([^;]+);/g)].map((match) => match[1]!.trim()))
    .toEqual(["var(--size-kicker)", "var(--size-kicker)", "var(--size-kicker)"]);
  expect(css).toMatch(/\[data-toolbar-treatment="accept"\][^{]*\{[^}]*border-color:\s*var\(--action\);[^}]*background:\s*var\(--action\);[^}]*color:\s*var\(--action-ink\);/s);
  expect(css).toMatch(/\[data-toolbar-treatment="reject"\][^{]*\{[^}]*border-color:\s*var\(--action\);[^}]*border-radius:\s*var\(--radius-control\);[^}]*background:\s*transparent;[^}]*color:\s*var\(--action\);/s);
  expect(css).toMatch(/\.floating-toolbar-btn\[aria-pressed="true"\][^{]*\{[^}]*border-color:\s*var\(--action\);[^}]*background:\s*color-mix\(in srgb, var\(--action\) 18%, var\(--paper-raised\)\);[^}]*color:\s*var\(--action\);[^}]*box-shadow:\s*inset 0 -2px 0 var\(--action\);/s);
  expect(css).toMatch(/@media\s*\(prefers-reduced-motion:\s*reduce\)[^{]*\{[^}]*\.floating-toolbar[^}]*transition:\s*none;[^}]*transform:\s*none;/s);
});

// @vitest-environment jsdom
import { test, expect, beforeEach, afterEach } from "vitest";
import { createEditor } from "./index.js";

// Editor re-exposes MountHandle.selectionOffsets (ADR 017's deferred production
// selection->model-offset seam) so a consumer can read the live DOM selection as a
// `[from, to)` model range -- the exact input buildComment needs to file a comment. Before
// this, the only DOM->offset accessor was MountHandle.debugResolveDomPoint (TEST/DEBUG
// ONLY), and createEditor keeps its MountHandle private, so no production path existed.

let el: HTMLElement;
beforeEach(() => { el = document.createElement("div"); document.body.appendChild(el); });
afterEach(() => { el.remove(); });

test("editor.selectionOffsets() returns the current selection as model offsets", () => {
  const e = createEditor();
  e.mount(el);
  e.type("hello");
  e.selectAll();
  // "hello" occupies model offsets 1..5 (the paragraph marker is offset 0), so a full
  // select-all is the range [1, 6).
  expect(e.selectionOffsets()).toEqual({ from: 1, to: 6 });
});

test("editor.selectionOffsets() returns null when there is no selection", () => {
  const e = createEditor();
  e.mount(el);
  e.type("hello");
  window.getSelection()?.removeAllRanges();
  expect(e.selectionOffsets()).toBeNull();
});

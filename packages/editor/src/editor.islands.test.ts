// @vitest-environment jsdom
// The editor "batteries" contract (Task 3): createEditor registers the built-in island
// types (table + figure) by default, before the first mount, so an app using
// `@zettel/editor` gets working islands with zero explicit registration. Three things are
// pinned here:
//   1. built-ins-by-default: a table island doc mounts and renders a real <table>, with NO
//      explicit register call anywhere in this test.
//   2. PIN A -- the humane ￼ fallback: an UNKNOWN island type never crashes mount/render.
//   3. PIN B -- idempotent registration: calling registerTableIsland() twice is a safe no-op.
import { test, expect } from "vitest";
import { doc, marker, text, island, pid, requireIsland, type Doc } from "@zettel/model";
import { tableIsland, cellKey, registerTableIsland } from "@zettel/island-table";
import { createEditor } from "./index.js";

const ISLAND = pid("t", 0);
const ROW0 = pid("r", 0);
const COL0 = pid("c", 0);

// A valid editor seed: a paragraph marker followed by a 1x1 table island (mirrors
// view-dom's mount.table.test.ts oneByOneTableDoc -- an island renders inline within its
// block, so it needs its own marker to be a well-formed top-level block).
const oneByOneTableDoc = (): Doc => {
  const cell = doc(marker(pid("m", 0), "paragraph"), text(pid("x", 0), "A"));
  const t = tableIsland(ISLAND, [ROW0], [COL0], { [cellKey(ROW0, COL0)]: cell });
  return doc(marker(pid("p", 0), "paragraph"), t);
};

test("createEditor registers the built-in islands by default: a table island mounts and renders a real <table>, with no explicit register call in this test", () => {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const editor = createEditor({ doc: oneByOneTableDoc() });
  editor.mount(el);
  expect(el.querySelector("table")).not.toBeNull();
  el.remove();
});

// PIN A -- the humane ￼ fallback. The registry `defineIslandView` writes into is a global
// Map that OTHER tests in this suite (and in view-dom) register "table"/"figure" into, so a
// "table specifically unregistered" assertion is unreliable here: by the time this test
// runs, some earlier test may well have already registered "table" globally, and
// `registerBuiltinIslands: false` only skips THIS editor's own registration call -- it
// can't un-register a type another test already registered process-wide. An island type
// that is DELIBERATELY UNKNOWN ("nope") is never registered by anyone, so it proves the
// exact same humane-fallback contract deterministically, independent of suite order: an
// unregistered island type renders the ￼ placeholder and never throws.
test("PIN A: an unregistered (unknown) island type renders the ￼ placeholder and never throws, even with registerBuiltinIslands: false", () => {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const unknownDoc: Doc = doc(marker(pid("p", 0), "paragraph"), island(pid("z", 0), "nope", {}, {}));
  expect(() => {
    const editor = createEditor({ registerBuiltinIslands: false, doc: unknownDoc });
    editor.mount(el);
  }).not.toThrow();
  expect(el.textContent).toContain("￼"); // ￼ object replacement character
  el.remove();
});

// PIN B -- idempotent registration. registerTableIsland() is a Map.set under the hood
// (documented at its call site in @zettel/island-table); calling it twice must not throw,
// and a table built afterward must still project/render identically (a live <table> with
// its cell content intact) -- the second call is a pure no-op, not a corrupting re-set.
test("PIN B: registerTableIsland() is idempotent -- calling it twice doesn't throw, and a table still renders identically afterward", () => {
  expect(() => {
    registerTableIsland();
    registerTableIsland();
  }).not.toThrow();

  const el = document.createElement("div");
  document.body.appendChild(el);
  const editor = createEditor({ doc: oneByOneTableDoc() });
  editor.mount(el);
  const table = el.querySelector("table");
  expect(table).not.toBeNull();
  expect(el.querySelector("td")?.textContent).toBe("A");
  el.remove();
});


test("resizing a nested image dispatches into its caption and undo restores it", () => {
  const outer = pid("image", 1), inner = pid("image", 3);
  const asset = `assets/${"a".repeat(64)}.png`;
  const nested = doc(marker(pid("image", 2), "paragraph"), island(inner, "figure", { asset }, {}));
  const seed = doc(marker(pid("image", 0), "paragraph"), island(outer, "figure", { asset }, { caption: nested }));
  const el = document.createElement("div");
  document.body.append(el);
  const editor = createEditor({ doc: seed }).mount(el);
  try {
    const figure = el.querySelector<HTMLElement>("figcaption figure")!;
    Object.defineProperty(figure, "clientWidth", { value: 600 });
    figure.querySelector("img")!.getBoundingClientRect = () => ({ width: 200 }) as DOMRect;
    figure.querySelector(".figure-resize")!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    const caption = () => requireIsland(editor.doc, outer).island.slots["caption"]!;
    expect(requireIsland(caption(), inner).island.props["width"]).toBe(190);
    expect(requireIsland(editor.doc, outer).island.props["width"]).toBeUndefined();
    editor.undo();
    expect(requireIsland(caption(), inner).island.props["width"]).toBeNull();
  } finally { editor.destroy(); el.remove(); }
});

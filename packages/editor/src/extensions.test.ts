// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test } from "vitest";
import { pid, positionIdAt, spliceAt } from "@zettel/model";
import { blocks, kit } from "@zettel/kit";
import { review } from "@zettel/review";
import {
  anchorAt, createEditor, defineMark, insertText, keymap, view,
  type Command, type Decoration, type Editor, type Extension,
} from "./index.js";

let el: HTMLElement;
let editor: Editor | undefined;

beforeEach(() => {
  el = document.createElement("div");
  document.body.append(el);
});

afterEach(() => {
  editor?.destroy();
  editor = undefined;
  el.remove();
});

const firstBlockId = (e: Editor) => {
  for (const r of e.doc.store.runs()) {
    if (r.kind === "marker" && !r.deleted) return r.id;
  }
  throw new Error("no live marker");
};

test("extensions compose kit + review cleanly without manual spreading", () => {
  const kitAsExt: Extension = kit;
  const reviewAsExt: Extension = review;
  editor = createEditor({ extensions: [kitAsExt, reviewAsExt] }).mount(el);
  expect(editor.schema.textBlock).toBe("paragraph");
  expect(editor.schema.mark("suggest-insert")).toBeDefined();
  expect(editor.schema.mark("in-reply-to")).toBeDefined();
  editor.type("hello");
  expect(el.querySelector("p")?.textContent).toBe("hello");
});

test("later extension overrides earlier extension views and takes key priority", () => {
  const customParagraph = view(blocks.paragraph, () => {
    const p = document.createElement("p");
    p.dataset["custom"] = "yes";
    return p;
  });
  const typeWord = (word: string): Command => (s) =>
    s.selection.kind === "cursor" ? insertText(s, s.selection.block, s.selection.offset, word) : null;
  const overrideExt: Extension = {
    views: [customParagraph],
    keys: [keymap({ "Mod-k": [typeWord("EXT")] })],
  };
  const topKeys = keymap({ "Mod-k": [typeWord("TOP")] });

  // Later extension overrides kit's paragraph view and binds Mod-k.
  editor = createEditor({ extensions: [kit, overrideExt] }).mount(el);
  expect(el.querySelector('p[data-custom="yes"]')).not.toBeNull();
  editor.type("a");
  el.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, cancelable: true, bubbles: true }));
  expect(el.textContent).toBe("aEXT");
  editor.destroy();

  // Explicit opts.keys overrides all extensions.
  editor = createEditor({ extensions: [kit, overrideExt], keys: [topKeys] }).mount(el);
  editor.type("a");
  el.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, cancelable: true, bubbles: true }));
  expect(el.textContent).toBe("aTOP");
});

test("extension setup runs at construction and its teardown runs once on destroy", () => {
  const events: string[] = [];
  const ext: Extension = {
    setup(e) {
      events.push(`setup:${e.peer}`);
      const stop = e.onCommit(() => events.push("commit"));
      return () => {
        stop();
        events.push("teardown");
      };
    },
  };
  editor = createEditor({ peer: "p1", extensions: [kit, ext] });
  expect(events).toEqual(["setup:p1"]);
  editor.type("hi");
  expect(events).toEqual(["setup:p1", "commit"]);
  editor.destroy();
  editor.destroy(); // idempotent
  expect(events).toEqual(["setup:p1", "commit", "teardown"]);
  editor = undefined;
});

test("duplicate views inside one layer are still refused", () => {
  const glowDef = defineMark("glow", { expands: true });
  const glowView = view(glowDef, () => document.createElement("span"));
  expect(() => createEditor({ extensions: [kit], views: [glowView, glowView] }).mount(el)).toThrow(/listed twice/);
});

test("addDecorations composes multiple sources dynamically before and after mount", () => {
  const extDeco: Extension = {
    decorations: (d) => {
      const m = [...d.store.runs()].find((r) => r.kind === "marker" && !r.deleted);
      return m && m.kind === "marker" ? [{ block: m.id, from: 0, to: 2, className: "from-ext" }] : [];
    },
  };
  editor = createEditor({ extensions: [kit, extDeco] });
  editor.type("abcdef");
  const blk = firstBlockId(editor);

  // Registered before mount: painted as soon as mount(el) runs.
  const removePre = editor.addDecorations((): readonly Decoration[] => [{ block: blk, from: 2, to: 4, className: "pre-mount" }]);
  editor.mount(el);
  expect(el.querySelector("span.from-ext")?.textContent).toBe("ab");
  expect(el.querySelector("span.pre-mount")?.textContent).toBe("cd");

  // Registered after mount: refreshes immediately.
  const removePost = editor.addDecorations((): readonly Decoration[] => [{ block: blk, from: 4, to: 6, className: "post-mount" }]);
  expect(el.querySelector("span.post-mount")?.textContent).toBe("ef");

  // Removing one source refreshes and leaves the others intact (and is idempotent).
  removePre();
  removePre();
  expect(el.querySelector("span.pre-mount")).toBeNull();
  expect(el.querySelector("span.from-ext")?.textContent).toBe("ab");
  expect(el.querySelector("span.post-mount")?.textContent).toBe("ef");

  removePost();
  expect(el.querySelector("span.post-mount")).toBeNull();
  expect(el.querySelector("span.from-ext")?.textContent).toBe("ab");
});

test("onSelectionChange fires on headless and mounted moves, deduplicates, and ignores refresh", () => {
  editor = createEditor(kit);
  const seen: ({ from: number; to: number; backward?: boolean } | null)[] = [];
  const off = editor.onSelectionChange(() => seen.push(editor!.selectionOffsets()));

  editor.type("hello");
  const blk = firstBlockId(editor);
  editor.select({ anchor: { block: blk, offset: 2 } });
  editor.select({ anchor: { block: blk, offset: 2 } }); // duplicate: no-op
  editor.selectAll();
  expect(seen).toEqual([
    { from: 6, to: 6 },
    { from: 3, to: 3 },
    { from: 1, to: 6 },
  ]);

  // Same listener carries seamlessly into mount(el).
  seen.length = 0;
  editor.mount(el);
  editor.select({ anchor: { block: blk, offset: 1 } });
  expect(seen).toEqual([{ from: 2, to: 2 }]);

  // refresh() with undisturbed caret does NOT fire spurious selection changes.
  editor.refresh();
  expect(seen).toEqual([{ from: 2, to: 2 }]);

  // selectAll() when mounted fires once.
  editor.selectAll();
  expect(seen).toEqual([{ from: 2, to: 2 }, { from: 1, to: 6 }]);

  // DOM selectionchange (user click / arrow move) fires once and deduplicates repeats.
  const textNode = el.querySelector("p")!.firstChild!;
  const range = document.createRange();
  range.setStart(textNode, 4);
  range.collapse(true);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
  document.dispatchEvent(new Event("selectionchange"));
  document.dispatchEvent(new Event("selectionchange"));
  expect(seen).toEqual([{ from: 2, to: 2 }, { from: 1, to: 6 }, { from: 5, to: 5 }]);

  off();
  editor.select({ anchor: { block: blk, offset: 0 } });
  expect(seen).toHaveLength(3);
});

test("rectAt and selectionRect return null headlessly and frozen Rects when mounted", () => {
  editor = createEditor(kit);
  editor.type("hello");
  const blk = firstBlockId(editor);
  const anchor = anchorAt(editor.doc, 3, "after");

  // Headless: always null.
  expect(editor.rectAt({ block: blk, offset: 2 })).toBeNull();
  expect(editor.rectAt(anchor)).toBeNull();
  expect(editor.selectionRect()).toBeNull();

  // Mounted: returns frozen Rect for valid EditPoint and Anchor, null for absent ids.
  editor.mount(el);
  const rPoint = editor.rectAt({ block: blk, offset: 2 });
  const rAnchor = editor.rectAt(anchor);
  expect(rPoint).not.toBeNull();
  expect(Object.isFrozen(rPoint)).toBe(true);
  expect(rAnchor).not.toBeNull();
  expect(Object.keys(rPoint!).sort()).toEqual(["bottom", "height", "left", "right", "top", "width"]);
  expect(editor.rectAt({ block: pid("missing", 0), offset: 0 })).toBeNull();
  expect(editor.rectAt({ ref: pid("missing", 0), bias: "after" })).toBeNull();

  // selectionRect returns null when selection is outside the editor, and a Rect when inside.
  window.getSelection()?.removeAllRanges();
  expect(editor.selectionRect()).toBeNull();

  editor.select({ anchor: { block: blk, offset: 1 }, focus: { block: blk, offset: 4 } });
  const rSel = editor.selectionRect();
  expect(rSel).not.toBeNull();
  expect(Object.isFrozen(rSel)).toBe(true);

  // Empty block collapsed caret still resolves to a Rect without throwing.
  const emptyEl = document.createElement("div");
  document.body.append(emptyEl);
  const emptyEditor = createEditor(kit).mount(emptyEl);
  const emptyBlk = firstBlockId(emptyEditor);
  emptyEditor.select({ anchor: { block: emptyBlk, offset: 0 } });
  expect(emptyEditor.selectionRect()).not.toBeNull();
  expect(emptyEditor.rectAt({ block: emptyBlk, offset: 0 })).not.toBeNull();
  emptyEditor.destroy();
  emptyEl.remove();

  // Anchors on tombstoned positions still resolve to their collapse-point Rect.
  const savedAnchor = anchorAt(editor.doc, 3, "after");
  const targetId = positionIdAt(editor.doc, 2); // "after" binds to the position preceding offset 3
  expect(savedAnchor.ref).toEqual(targetId);
  editor.dispatch(spliceAt(editor.doc, 2, 1, undefined, undefined, undefined, pid(editor.peer, 999)));
  expect(editor.rectAt(savedAnchor)).not.toBeNull();
});

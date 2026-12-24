// @vitest-environment jsdom
// The kit's Backspace and Delete: joining list items, after a details, and pulling the next item up.
// Core's `join`, block handles, the keymap dispatch and `keys: []` are in
// packages/view-dom/src/join.test.ts.
import { afterEach, beforeEach, expect, test } from "vitest";
import { doc, docAtPath, marker, pid, text, type Doc, type Schema } from "@zettel/model";
import { project } from "@zettel/projection";
import { builtinIslandsForTest, cellKey, figureIsland, tableIsland, testSchema } from "@zettel/test-islands";
import type { MountHandle } from "@zettel/view-dom";
import { probe } from "@zettel/view-dom/testing";
import { mount } from "@zettel/test-islands/bound";
import { kit } from "./index.js";

let root: HTMLElement;
let handle: MountHandle | undefined;
beforeEach(() => { root = document.body.appendChild(document.createElement("div")); });
afterEach(() => { handle?.destroy(); handle = undefined; root.remove(); window.getSelection()?.removeAllRanges(); });

const h = (): MountHandle => {
  if (handle === undefined) throw new Error("nothing mounted");
  return handle;
};
const start = (d: Doc, opts: Parameters<typeof mount>[2] = {}): MountHandle => {
  handle?.destroy();
  handle = mount(root, d, { views: [...kit.views, ...builtinIslandsForTest], schema: testSchema, ...opts });
  return handle;
};
const caretAt = (lo: number): void => probe(h()).debugWriteSelection({ lo, hi: lo });
const key = (k: string, on: Element = root, shiftKey = false): KeyboardEvent => {
  const e = new KeyboardEvent("keydown", { key: k, shiftKey, cancelable: true, bubbles: true });
  on.dispatchEvent(e);
  return e;
};
// The drawn structure: each block as `type "text"`, children indented under it.
const shape = (d: Doc = h().getDoc(), schema: Schema = testSchema): string => {
  const out: string[] = [];
  const walk = (nodes: readonly { blockType: string; inline?: readonly { kind: string; text?: string }[]; children: readonly unknown[] }[], depth: number): void => {
    for (const n of nodes) {
      const own = (n.inline ?? []).map((i) => (i.kind === "text" ? i.text : `[${i.kind}]`)).join("");
      out.push(`${"  ".repeat(depth)}${n.blockType}${own === "" ? "" : ` "${own}"`}`);
      walk(n.children as typeof nodes, depth + 1);
    }
  };
  walk(project(d, undefined, { schema }).children, 0);
  return out.join("\n");
};

test("Backspace in an empty block after a details that ends in a table", () => {
  const ROW = pid("r", 0), COL = pid("c", 0);
  const details = pid("d", 0);
  start(doc(
    marker(details, "details"), text(pid("d", 1), "Why"),
    marker(pid("p", 0), "paragraph", {}, details), text(pid("p", 1), "One"),
    tableIsland(pid("t", 0), [ROW], [COL], { [cellKey(ROW, COL)]: doc(marker(pid("m", 0), "paragraph"), text(pid("x", 0), "cell")) }),
    marker(pid("e", 0), "paragraph"),
  ));
  const before = shape();
  expect(before).toBe('details "Why"\n  paragraph "One[island]"\nparagraph');
  caretAt(10);
  expect(key("Backspace").defaultPrevented).toBe(true);
  expect(shape()).toBe('details "Why"\n  paragraph "One[island]"');
  expect(h().selectionOffsets()).toEqual({ from: 8, to: 9 });
  h().undo();
  expect([shape(), h().selectionOffsets()]).toEqual([before, { from: 10, to: 10 }]);
  h().redo();
  expect(h().selectionOffsets()).toEqual({ from: 8, to: 9 });
});

// list [ "a", "b" ]: "b" starts at 4.
const twoItems = (p = "i"): Doc => doc(
  marker(pid(p, 0), "list"),
  marker(pid(p, 10), "list-item", {}, pid(p, 0)), text(pid(p, 11), "a"),
  marker(pid(p, 20), "list-item", {}, pid(p, 0)), text(pid(p, 21), "b"),
);
const beforeInput = (inputType: string) => (): InputEvent => {
  const e = new InputEvent("beforeinput", { inputType, cancelable: true, bubbles: true });
  root.dispatchEvent(e);
  return e;
};
const deleteForward = beforeInput("deleteContentForward");

test("Shift-Backspace at a list item's start joins as Backspace does", () => {
  start(twoItems());
  caretAt(4);
  expect(key("Backspace", root, true).defaultPrevented).toBe(true);
  expect([shape(), h().selectionOffsets()]).toEqual(['list\n  list-item "ab"', { from: 3, to: 3 }]);
});

test("Backspace in a list inside a table cell joins in that cell", () => {
  const T = pid("t", 0), ROW = pid("r", 0), COL = pid("c", 0);
  start(doc(marker(pid("p", 0), "paragraph"), tableIsland(T, [ROW], [COL], { [cellKey(ROW, COL)]: twoItems("s") })));
  const td = root.querySelector(`[data-z-slot="t:0|${cellKey(ROW, COL)}"]`)!;
  const b = [...td.querySelectorAll("li")][1]!.firstChild!;
  window.getSelection()!.setBaseAndExtent(b, 0, b, 0);
  const cell = (): string => shape(docAtPath(h().getDoc(), [{ islandId: T, slotId: cellKey(ROW, COL) }]));
  const path = [{ islandId: T, slotId: cellKey(ROW, COL) }];
  expect(key("Backspace", td).defaultPrevented).toBe(true);
  expect([cell(), h().activeSelection()]).toEqual(['list\n  list-item "ab"', { from: 3, to: 3, path }]);
  h().undo();
  expect([cell(), h().activeSelection()]).toEqual(['list\n  list-item "a"\n  list-item "b"', { from: 4, to: 4, path }]);
});

test("a list item stored before its list's marker: Backspace is claimed by exactly one rule", () => {
  const L = pid("l", 0);
  const d = doc(
    marker(pid("a", 0), "list-item", {}, L), text(pid("a", 1), "a"),
    marker(L, "list"),
    marker(pid("b", 0), "list-item", {}, L), text(pid("b", 1), "b"),
  );
  start(d);
  expect(shape()).toBe('list\n  list-item "a"\n  list-item "b"');
  caretAt(4);
  expect(key("Backspace").defaultPrevented).toBe(true);
  // "b" is drawn second but the block before it is its list: core outdents it, and no command joins it.
  expect([shape(), h().selectionOffsets()]).toEqual(['list\n  list-item "a"\nparagraph "b"', { from: 4, to: 4 }]);

  start(d);
  caretAt(1);
  expect(key("Backspace").defaultPrevented).toBe(true);
  expect([h().getDoc(), probe(h()).bailed()]).toEqual([d, 1]);

  // Drawn in a shadow list, an item has no parent a command can name, so it is never "first":
  // it joins the paragraph before it.
  start(doc(
    marker(pid("p", 0), "paragraph"), text(pid("p", 1), "p"),
    marker(pid("a", 0), "list-item", {}, pid("z", 9)), text(pid("a", 1), "a"),
  ));
  caretAt(3);
  expect(key("Backspace").defaultPrevented).toBe(true);
  expect([shape(), h().selectionOffsets()]).toEqual(['paragraph "pa"', { from: 2, to: 2 }]);
});

const deleteAtEnd = (d: Doc, at: number, shiftKey = false): KeyboardEvent => {
  start(d);
  caretAt(at);
  return key("Delete", root, shiftKey);
};

test("Delete at the end of a list item before a nested list changes nothing and is prevented", () => {
  const L = pid("l", 0), A = pid("a", 0), L2 = pid("l", 10);
  const d = doc(
    marker(L, "list"),
    marker(A, "list-item", {}, L), text(pid("a", 1), "a"),
    marker(L2, "list", {}, A),
    marker(pid("c", 0), "list-item", {}, L2), text(pid("c", 1), "c"),
  );
  for (const shift of [false, true]) {
    expect(deleteAtEnd(d, 3, shift).defaultPrevented).toBe(true);
    expect(deleteForward().defaultPrevented).toBe(true);
    expect([h().getDoc(), probe(h()).bailed()]).toEqual([d, 1]);
  }
});

// list [ "a😀", "b" ]: the emoji is two positions, so "a😀" ends at 5 and "b" starts at 6.
const emojiItems = (): Doc => doc(
  marker(pid("l", 0), "list"),
  marker(pid("a", 0), "list-item", {}, pid("l", 0)), text(pid("a", 1), "a😀"),
  marker(pid("b", 0), "list-item", {}, pid("l", 0)), text(pid("b", 1), "b"),
);

test("Delete at the end of a list item that ends in an emoji pulls the next item up", () => {
  expect(deleteAtEnd(emojiItems(), 5).defaultPrevented).toBe(true);
  expect([shape(), h().selectionOffsets()]).toEqual(['list\n  list-item "a😀b"', { from: 5, to: 5 }]);
});

test("Backspace joins onto a block that ends in an emoji and the caret lands after it", () => {
  start(emojiItems());
  caretAt(6);
  expect(key("Backspace").defaultPrevented).toBe(true);
  expect([shape(), h().selectionOffsets()]).toEqual(['list\n  list-item "a😀b"', { from: 5, to: 5 }]);
  const caret = window.getSelection()!;
  expect(caret.anchorNode!.textContent!.slice(0, caret.anchorOffset)).toBe("a😀");
});

test("Delete at the end of a list item before a level-2 heading changes nothing (kept oversight)", () => {
  const d = doc(
    marker(pid("l", 0), "list"),
    marker(pid("a", 0), "list-item", {}, pid("l", 0)), text(pid("a", 1), "a"),
    marker(pid("h", 0), "heading-2"), text(pid("h", 1), "h"),
  );
  expect(deleteAtEnd(d, 3).defaultPrevented).toBe(true);
  expect([h().getDoc(), probe(h()).bailed()]).toEqual([d, 1]);
  const heading = doc(
    marker(pid("l", 0), "list"),
    marker(pid("a", 0), "list-item", {}, pid("l", 0)), text(pid("a", 1), "a"),
    marker(pid("h", 0), "heading"), text(pid("h", 1), "h"),
  );
  expect(deleteAtEnd(heading, 3, true).defaultPrevented).toBe(true);
  expect([shape(), h().selectionOffsets()]).toEqual(['list\n  list-item "ah"', { from: 3, to: 3 }]);
});

// "Before" (its end at 7), a details "Sum" (its start at 8) holding "Hidden", then "After".
const beforeDetails = (type: string): Doc => doc(
  marker(pid("b", 0), type), text(pid("b", 1), "Before"),
  marker(pid("d", 0), "details"), text(pid("d", 10), "Sum"),
  marker(pid("h", 0), "paragraph", {}, pid("d", 0)), text(pid("h", 1), "Hidden"),
  marker(pid("a", 0), "paragraph"), text(pid("a", 1), "After"),
);

// Julian 2026-12-22 ('Refuse both keys'): joined, the summary went onto the line above, the
// details was gone and its hidden body became a top-level paragraph.
for (const type of ["paragraph", "code"]) {
  test(`Delete at the end of a ${type} before a details changes nothing and is prevented`, () => {
    const d = beforeDetails(type);
    for (const shift of [false, true]) {
      expect(deleteAtEnd(d, 7, shift).defaultPrevented).toBe(true);
      expect(h().getDoc()).toEqual(d);
    }
  });
  test(`Backspace at the start of a details' summary after a ${type} changes nothing and is prevented`, () => {
    const d = beforeDetails(type);
    for (const shift of [false, true]) {
      start(d);
      caretAt(8);
      expect(key("Backspace", root, shift).defaultPrevented).toBe(true);
      expect(h().getDoc()).toEqual(d);
    }
  });
}

// The word and line deletes are refused there too (2026-12-22, hunt 3): unprevented, Alt+Backspace
// at the summary's start and Alt+Delete before the details dissolved it in every engine, and
// Chromium's Alt+Delete deleted the hidden body with it. Mod is Cmd or Ctrl, Windows' word delete.
for (const held of ["altKey", "metaKey", "ctrlKey"] as const) {
  test(`Backspace and Delete with ${held} at a details' seam change nothing and are prevented`, () => {
    const d = beforeDetails("paragraph");
    start(d);
    caretAt(8);
    const back = new KeyboardEvent("keydown", { key: "Backspace", [held]: true, cancelable: true, bubbles: true });
    root.dispatchEvent(back);
    caretAt(7);
    const forward = new KeyboardEvent("keydown", { key: "Delete", [held]: true, cancelable: true, bubbles: true });
    root.dispatchEvent(forward);
    expect([back.defaultPrevented, forward.defaultPrevented, h().getDoc()]).toEqual([true, true, d]);
  });
  test(`Backspace and Delete with ${held} away from a details' seam are left to the browser`, () => {
    start(beforeDetails("paragraph"));
    caretAt(9);
    const back = new KeyboardEvent("keydown", { key: "Backspace", [held]: true, cancelable: true, bubbles: true });
    root.dispatchEvent(back);
    caretAt(6);
    const forward = new KeyboardEvent("keydown", { key: "Delete", [held]: true, cancelable: true, bubbles: true });
    root.dispatchEvent(forward);
    expect([back.defaultPrevented, forward.defaultPrevented]).toEqual([false, false]);
  });
}

// Inside the text the keys delete a letter, a details next to it or not.
test("Backspace inside a details' summary deletes a letter", () => {
  start(beforeDetails("paragraph"));
  caretAt(9);
  if (!key("Backspace").defaultPrevented) root.dispatchEvent(new InputEvent("beforeinput", { inputType: "deleteContentBackward", cancelable: true, bubbles: true }));
  expect(shape()).toBe('paragraph "Before"\ndetails "um"\n  paragraph "Hidden"\nparagraph "After"');
});
test("Delete inside the block before a details deletes a letter", () => {
  start(beforeDetails("paragraph"));
  caretAt(6);
  if (!key("Delete").defaultPrevented) deleteForward();
  expect(shape()).toBe('paragraph "Befor"\ndetails "Sum"\n  paragraph "Hidden"\nparagraph "After"');
});

// An empty line before a details still goes on Backspace at the summary's start (removeEmptyBefore
// comes first).
test("Backspace at the start of a details' summary after an empty paragraph removes that paragraph", () => {
  start(doc(
    marker(pid("b", 0), "paragraph"), text(pid("b", 1), "Before"),
    marker(pid("e", 0), "paragraph"),
    marker(pid("d", 0), "details"), text(pid("d", 10), "Sum"),
    marker(pid("h", 0), "paragraph", {}, pid("d", 0)), text(pid("h", 1), "Hidden"),
  ));
  caretAt(9);
  expect(key("Backspace").defaultPrevented).toBe(true);
  expect(shape()).toBe('paragraph "Before"\ndetails "Sum"\n  paragraph "Hidden"');
});

// Delete in an empty line just before a details removes that line, and the caret goes to the
// summary's start (Julian 2026-12-23, 'Remove the empty line'): since 'Refuse both keys' it did nothing.
const emptyBeforeDetails = (lead: boolean, type = "paragraph"): Doc => doc(
  ...(lead ? [marker(pid("b", 0), "paragraph"), text(pid("b", 1), "Before")] : []),
  marker(pid("e", 0), type),
  marker(pid("d", 0), "details"), text(pid("d", 10), "Sum"),
  marker(pid("h", 0), "paragraph", {}, pid("d", 0)), text(pid("h", 1), "Hidden"),
);
test("Delete in an empty line before a details removes the line, and typing lands at the summary's start", async () => {
  const out: string[] = [];
  for (const [lead, at] of [[true, 8], [false, 1]] as const) {
    for (const shift of [false, true]) {
      start(emptyBeforeDetails(lead));
      caretAt(at);
      const e = key("Delete", root, shift);
      const removed = shape();
      // A typed letter is a later task: in the same one, a claimed key takes the input as its pair.
      await Promise.resolve();
      const t = new InputEvent("beforeinput", { inputType: "insertText", data: "X", cancelable: true, bubbles: true });
      root.dispatchEvent(t);
      out.push(`${e.defaultPrevented} | ${removed} | ${shape()}`);
    }
  }
  const before = 'paragraph "Before"\n';
  const gone = 'details "Sum"\n  paragraph "Hidden"', typed = 'details "XSum"\n  paragraph "Hidden"';
  expect(out).toEqual([
    `true | ${before}${gone} | ${before}${typed}`, `true | ${before}${gone} | ${before}${typed}`,
    `true | ${gone} | ${typed}`, `true | ${gone} | ${typed}`,
  ]);
});
test("Delete in an empty code block before a details still changes nothing: only an empty text block goes", () => {
  const d = emptyBeforeDetails(true, "code");
  expect(deleteAtEnd(d, 8).defaultPrevented).toBe(true);
  expect(h().getDoc()).toEqual(d);
});
test("Delete at the end of a line with text, after another line and before a details, still changes nothing", () => {
  // "Before" 0..6, "Line" 7..11 (its end at 12), then the details.
  const d = doc(
    marker(pid("b", 0), "paragraph"), text(pid("b", 1), "Before"),
    marker(pid("l", 0), "paragraph"), text(pid("l", 1), "Line"),
    marker(pid("d", 0), "details"), text(pid("d", 10), "Sum"),
    marker(pid("h", 0), "paragraph", {}, pid("d", 0)), text(pid("h", 1), "Hidden"),
  );
  expect(deleteAtEnd(d, 12).defaultPrevented).toBe(true);
  expect(h().getDoc()).toEqual(d);
});
// Only an empty line in the details' own parent goes, as Backspace at the summary removes only that
// one: the last line of a quote or of a details' body stays, so a quote is never left empty.
test("Delete in an empty last line of a quote or a details' body, before a details, still changes nothing", () => {
  const next = [marker(pid("d", 0), "details"), text(pid("d", 10), "Sum"), marker(pid("h", 0), "paragraph", {}, pid("d", 0)), text(pid("h", 1), "Hidden")];
  for (const [d, at] of [
    // A quote 0 holding only the empty line 1: its caret at 2.
    [doc(marker(pid("q", 0), "blockquote"), marker(pid("e", 0), "paragraph", {}, pid("q", 0)), ...next), 2],
    // A details "S1" (0..2) whose body is "B" (3..4) then the empty line 5: its caret at 6.
    [doc(marker(pid("x", 0), "details"), text(pid("x", 10), "S1"), marker(pid("b", 0), "paragraph", {}, pid("x", 0)), text(pid("b", 1), "B"), marker(pid("e", 0), "paragraph", {}, pid("x", 0)), ...next), 6],
  ] as const) {
    expect(deleteAtEnd(d, at).defaultPrevented).toBe(true);
    expect(h().getDoc()).toEqual(d);
  }
});
test("one undo after Delete removes the empty line before a details gives the line back", () => {
  const d = emptyBeforeDetails(true);
  deleteAtEnd(d, 8);
  expect(shape()).toBe('paragraph "Before"\ndetails "Sum"\n  paragraph "Hidden"');
  h().undo();
  expect(shape()).toBe('paragraph "Before"\nparagraph\ndetails "Sum"\n  paragraph "Hidden"');
});
// Alt-Delete and Mod-Delete ask the same command, so the word and line deletes remove the line too.
test("Alt+Delete in an empty line before a details removes the line, as Delete does", () => {
  start(emptyBeforeDetails(true));
  caretAt(8);
  const e = new KeyboardEvent("keydown", { key: "Delete", altKey: true, cancelable: true, bubbles: true });
  root.dispatchEvent(e);
  expect([e.defaultPrevented, shape()]).toEqual([true, 'paragraph "Before"\ndetails "Sum"\n  paragraph "Hidden"']);
});

// A figure (1) on its own line, then a details (2) "Sum" (3..5) holding "Hidden", or with no summary.
const figureThenDetails = (summary: boolean): Doc => doc(
  marker(pid("b", 0), "paragraph"),
  figureIsland(pid("f", 0), doc(marker(pid("fm", 0), "paragraph"), text(pid("fm", 1), "image")), doc(marker(pid("fc", 0), "paragraph"))),
  marker(pid("d", 0), "details"), ...(summary ? [text(pid("d", 10), "Sum")] : []),
  marker(pid("h", 0), "paragraph", {}, pid("d", 0)), text(pid("h", 1), "Hidden"),
);

// With an island at the seam the keys are left to the editor, as without a details: Backspace
// selects the figure, Delete moves the caret into the summary. With no summary there is no seam.
test("next to a figure, Backspace at a details' summary selects the figure and Delete before it moves into the summary", async () => {
  const d = figureThenDetails(true);
  start(d);
  caretAt(3);
  if (!key("Backspace").defaultPrevented) root.dispatchEvent(new InputEvent("beforeinput", { inputType: "deleteContentBackward", cancelable: true, bubbles: true }));
  expect([h().getDoc(), h().selectionOffsets()]).toEqual([d, { from: 1, to: 2 }]);
  await Promise.resolve();
  caretAt(2);
  if (!key("Delete").defaultPrevented) deleteForward();
  expect([h().getDoc(), h().selectionOffsets()]).toEqual([d, { from: 3, to: 3 }]);
});
test("next to a figure, a details with no summary is kept by Backspace and by Delete", () => {
  const d = figureThenDetails(false);
  for (const [at, k] of [[3, "Backspace"], [2, "Delete"]] as const) {
    start(d);
    caretAt(at);
    expect(key(k).defaultPrevented).toBe(true);
    expect(h().getDoc()).toEqual(d);
  }
});

// The kit's own block that stays: a blockquote's text joins the details' last line, and the quote is
// made again around its paragraph.
test("Backspace at a blockquote's own text, after a details, joins it onto the details' last line and keeps the quote", async () => {
  start(doc(
    marker(pid("d", 0), "details"), text(pid("d", 1), "Sum"), marker(pid("h", 0), "paragraph", {}, pid("d", 0)), text(pid("h", 1), "Hidden"),
    marker(pid("q", 0), "blockquote"), text(pid("q", 1), "Quote"), marker(pid("i", 0), "paragraph", {}, pid("q", 0)), text(pid("i", 1), "Inside"),
  ));
  caretAt(12);
  expect(key("Backspace").defaultPrevented).toBe(true);
  expect([shape(), h().selectionOffsets()]).toEqual([shape(doc(
    marker(pid("d", 0), "details"), text(pid("d", 1), "Sum"), marker(pid("h", 0), "paragraph", {}, pid("d", 0)), text(pid("h", 1), "HiddenQuote"),
    marker(pid("n", 0), "blockquote"), marker(pid("i", 0), "paragraph", {}, pid("n", 0)), text(pid("i", 1), "Inside"),
  )), { from: 11, to: 11 }]);
});

// A blockquote's own text, after a details whose last line is a figure, is not joined onto the
// figure's line (an island owns its line): the key is left to the editor, which selects the figure.
test("Backspace at a blockquote's own text, after a details ending in a figure, selects the figure and keeps the quote", async () => {
  const d = doc(
    marker(pid("d", 0), "details"), text(pid("d", 1), "Sum"), marker(pid("h", 0), "paragraph", {}, pid("d", 0)),
    figureIsland(pid("f", 0), doc(marker(pid("fm", 0), "paragraph"), text(pid("fm", 1), "image")), doc(marker(pid("fc", 0), "paragraph"))),
    marker(pid("q", 0), "blockquote"), text(pid("q", 1), "Quote"), marker(pid("i", 0), "paragraph", {}, pid("q", 0)), text(pid("i", 1), "Inside"),
  );
  start(d);
  caretAt(7);
  if (!key("Backspace").defaultPrevented) root.dispatchEvent(new InputEvent("beforeinput", { inputType: "deleteContentBackward", cancelable: true, bubbles: true }));
  await Promise.resolve();
  expect([h().getDoc(), h().selectionOffsets()]).toEqual([d, { from: 5, to: 6 }]);
});

// joinAfterDetails would join a childless details onto the last line of the details before it.
test("Backspace at the summary of a childless details right after another details changes nothing", () => {
  const D = pid("d", 0), E = pid("e", 0);
  const d = doc(
    marker(D, "details"), text(pid("d", 10), "One"), marker(pid("h", 0), "paragraph", {}, D), text(pid("h", 1), "Body"),
    marker(E, "details"), text(pid("e", 10), "Two"),
  );
  start(d);
  caretAt(10);
  expect(key("Backspace").defaultPrevented).toBe(true);
  expect(h().getDoc()).toEqual(d);
});

// The word and line deletes keep a details right after another details too, with or without a
// body: the details guard is asked before the join, which would take the second details' line.
test("Alt+ and Mod+Backspace at the summary of a details right after another details change nothing", () => {
  const D = pid("d", 0), E = pid("e", 0);
  for (const body of [false, true]) {
    const d = doc(
      marker(D, "details"), text(pid("d", 10), "One"), marker(pid("h", 0), "paragraph", {}, D), text(pid("h", 1), "Body"),
      marker(E, "details"), text(pid("e", 10), "Two"), ...(body ? [marker(pid("b", 0), "paragraph", {}, E), text(pid("b", 1), "More")] : []),
    );
    for (const mods of [{ altKey: true }, { metaKey: true }, { altKey: true, shiftKey: true }, { metaKey: true, shiftKey: true }]) {
      start(d);
      caretAt(10);
      const e = new KeyboardEvent("keydown", { key: "Backspace", ...mods, cancelable: true, bubbles: true });
      root.dispatchEvent(e);
      expect([e.defaultPrevented, h().getDoc()]).toEqual([true, d]);
    }
  }
});

// Julian 2026-12-22 ('Fix bug B', 'List items and paragraphs'): Delete at the end of a line just
// before a list pulls that list's first item onto the line. Found in hunt 3: Delete at the end of
// 'Another bullet', before the numbered list, changed nothing.
const L = pid("l", 0), O = pid("o", 0);
// list > "Bullet" (its end at 8), then ordered-list > "First", "Second".
const bulletThenNumbers = (): Doc => doc(
  marker(L, "list"), marker(pid("a", 0), "list-item", {}, L), text(pid("a", 1), "Bullet"),
  marker(O, "ordered-list"), marker(pid("f", 0), "list-item", {}, O), text(pid("f", 1), "First"),
  marker(pid("s", 0), "list-item", {}, O), text(pid("s", 1), "Second"),
);
// "p" (its end at 2), then a list of `items`.
const paragraphThenList = (...items: string[]): Doc => doc(
  marker(pid("p", 0), "paragraph"), text(pid("p", 1), "p"),
  marker(L, "list"), ...items.flatMap((t, i) => [marker(pid("i", 10 * i), "list-item", {}, L), text(pid("i", 10 * i + 1), t)]),
);
for (const [where, make, at, after] of [
  ["a list item before a numbered list", bulletThenNumbers, 8, 'list\n  list-item "BulletFirst"\nordered-list\n  list-item "Second"'],
  ["a paragraph before a two-item list", () => paragraphThenList("a", "b"), 2, 'paragraph "pa"\nlist\n  list-item "b"'],
  ["a paragraph before a one-item list", () => paragraphThenList("a"), 2, 'paragraph "pa"'],
] as const) {
  test(`Delete at the end of ${where} pulls its first item onto the line`, () => {
    for (const shift of [false, true]) {
      expect(deleteAtEnd(make(), at, shift).defaultPrevented).toBe(true);
      expect([shape(), h().selectionOffsets()]).toEqual([after, { from: at, to: at }]);
    }
  });
}
test("Delete inside a list item before a numbered list deletes a letter", () => {
  start(bulletThenNumbers());
  caretAt(7);
  if (!key("Delete").defaultPrevented) deleteForward();
  expect(shape()).toBe('list\n  list-item "Bulle"\nordered-list\n  list-item "First"\n  list-item "Second"');
});
test("one undo after Delete pulls a list's first item gives the lists back", () => {
  start(bulletThenNumbers());
  caretAt(8);
  key("Delete");
  expect(shape()).toBe('list\n  list-item "BulletFirst"\nordered-list\n  list-item "Second"');
  h().undo();
  expect(shape()).toBe('list\n  list-item "Bullet"\nordered-list\n  list-item "First"\n  list-item "Second"');
});

// Where a list would change depth Delete stays as it was: the first item holds a sub-list, or the
// list sits inside an item. A list inside a quote is pulled from within the quote.
const N = pid("n", 0), I = pid("i", 0), B = pid("bl", 0), Q = pid("q", 0);
test("Delete at the end of a paragraph before a list whose first item has a sub-list changes nothing", () => {
  const d = doc(
    marker(pid("p", 0), "paragraph"), text(pid("p", 1), "p"),
    marker(L, "list"), marker(pid("a", 0), "list-item", {}, L), text(pid("a", 1), "a"),
    marker(N, "list", {}, pid("a", 0)), marker(pid("na", 0), "list-item", {}, N), text(pid("na", 1), "n"),
  );
  deleteAtEnd(d, 2);
  deleteForward();
  expect(h().getDoc()).toEqual(d);
});
test("Delete at the end of a sub-bullet before a numbered list in the same item changes nothing", () => {
  const d = doc(
    marker(L, "list"), marker(I, "list-item", {}, L), text(pid("i", 1), "i"),
    marker(B, "list", {}, I), marker(pid("s", 0), "list-item", {}, B), text(pid("s", 1), "s"),
    marker(O, "ordered-list", {}, I), marker(pid("f", 0), "list-item", {}, O), text(pid("f", 1), "f"),
    marker(pid("g", 0), "list-item", {}, O), text(pid("g", 1), "g"),
  );
  deleteAtEnd(d, 6);
  deleteForward();
  expect(h().getDoc()).toEqual(d);
});
test("Delete at the end of a quote's paragraph before a list in the quote pulls its first item", () => {
  start(doc(
    marker(Q, "blockquote"), marker(pid("p", 0), "paragraph", {}, Q), text(pid("p", 1), "q"),
    marker(L, "list", {}, Q), marker(pid("a", 0), "list-item", {}, L), text(pid("a", 1), "a"),
    marker(pid("b", 0), "list-item", {}, L), text(pid("b", 1), "b"),
  ));
  caretAt(3);
  expect(key("Delete").defaultPrevented).toBe(true);
  expect(shape()).toBe('blockquote\n  paragraph "qa"\n  list\n    list-item "b"');
});
test("Delete at the end of a details' summary before the list it holds changes nothing", () => {
  const d = doc(
    marker(pid("d", 0), "details"), text(pid("d", 1), "Sum"),
    marker(L, "list", {}, pid("d", 0)), marker(pid("a", 0), "list-item", {}, L), text(pid("a", 1), "a"),
    marker(pid("b", 0), "list-item", {}, L), text(pid("b", 1), "b"),
  );
  deleteAtEnd(d, 4);
  deleteForward();
  expect(h().getDoc()).toEqual(d);
});

// With an island at the seam the key is left to the editor: join refuses, so nothing is pulled.
const figure = (k: string) => figureIsland(pid(k, 0), doc(marker(pid(k + "m", 0), "paragraph"), text(pid(k + "m", 1), "image")), doc(marker(pid(k + "c", 0), "paragraph")));
test("Delete after a figure line, before a list, leaves the key to the editor", () => {
  const d = doc(marker(pid("p", 0), "paragraph"), figure("f"), marker(L, "list"), marker(pid("a", 0), "list-item", {}, L), text(pid("a", 1), "a"));
  start(d);
  caretAt(2);
  expect([key("Delete").defaultPrevented, h().getDoc()]).toEqual([false, d]);
});
test("Delete before a list whose first item is a figure leaves the key to the editor", () => {
  const d = doc(
    marker(pid("p", 0), "paragraph"), text(pid("p", 1), "p"),
    marker(L, "list"), marker(pid("a", 0), "list-item", {}, L), figure("g"),
    marker(pid("b", 0), "list-item", {}, L), text(pid("b", 1), "b"),
  );
  start(d);
  caretAt(2);
  expect([key("Delete").defaultPrevented, h().getDoc()]).toEqual([false, d]);
});

// Backspace at the start of an empty details' summary, its body only empty lines or none, removes
// the details: the caret goes to the end of the block before, and the document's first block becomes
// an empty line (Julian 2026-12-23, 'Remove it only when empty'). Since 'Refuse both keys' it did nothing.
const BEFORE = [marker(pid("b", 0), "paragraph"), text(pid("b", 1), "Before")]; // "Before" 0..6, its end at 7
const emptyLine = (n: number): ReturnType<typeof marker> => marker(pid(`e${n}`, 0), "paragraph", {}, pid("d", 0));
test("Backspace in an empty details removes it, and typing lands where the caret went", async () => {
  const cases: [Doc, number][] = [
    [doc(...BEFORE, marker(pid("d", 0), "details"), emptyLine(0)), 8],
    [doc(...BEFORE, marker(pid("d", 0), "details")), 8],
    [doc(...BEFORE, marker(pid("d", 0), "details"), emptyLine(0), emptyLine(1)), 8],
    [doc(marker(pid("d", 0), "details"), emptyLine(0)), 1],
    // First, with a line after it: the details becomes an empty line, not the line after.
    [doc(marker(pid("d", 0), "details"), emptyLine(0), marker(pid("a", 0), "paragraph"), text(pid("a", 1), "After")), 1],
    // Inside a details "Out" (0..3), as its only body block: the caret goes to the end of "Out".
    [doc(marker(pid("o", 0), "details"), text(pid("o", 1), "Out"), marker(pid("d", 0), "details", {}, pid("o", 0)), marker(pid("e0", 0), "paragraph", {}, pid("d", 0))), 5],
  ];
  const out: string[] = [];
  for (const [d, at] of cases) {
    start(d);
    caretAt(at);
    const e = key("Backspace");
    const removed = shape();
    await Promise.resolve();
    root.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data: "X", cancelable: true, bubbles: true }));
    out.push(`${e.defaultPrevented} | ${removed} | ${shape()}`);
  }
  expect(out).toEqual([
    'true | paragraph "Before" | paragraph "BeforeX"',
    'true | paragraph "Before" | paragraph "BeforeX"',
    'true | paragraph "Before" | paragraph "BeforeX"',
    'true | paragraph | paragraph "X"',
    'true | paragraph\nparagraph "After" | paragraph "X"\nparagraph "After"',
    'true | details "Out" | details "OutX"',
  ]);
});
test("one undo after Backspace removes an empty details gives it back", () => {
  start(doc(...BEFORE, marker(pid("d", 0), "details"), emptyLine(0)));
  caretAt(8);
  key("Backspace");
  expect(shape()).toBe('paragraph "Before"');
  h().undo();
  expect(shape()).toBe('paragraph "Before"\ndetails\n  paragraph');
});
// Anything with text, or a block other than an empty line, keeps the details: Backspace changes nothing.
test("Backspace in an empty summary over a body that holds text or another block still changes nothing", () => {
  for (const d of [
    doc(...BEFORE, marker(pid("d", 0), "details"), emptyLine(0), text(pid("t", 0), "Hidden")),
    doc(...BEFORE, marker(pid("d", 0), "details"), emptyLine(0), marker(pid("e1", 0), "heading", {}, pid("d", 0))),
    doc(...BEFORE, marker(pid("d", 0), "details"), emptyLine(0), marker(pid("i", 0), "details", {}, pid("d", 0))),
  ]) {
    start(d);
    caretAt(8);
    expect(key("Backspace").defaultPrevented).toBe(true);
    expect(h().getDoc()).toEqual(d);
  }
});
// Alt-Backspace and Mod-Backspace ask the same command, so the word and line deletes remove it too.
test("Alt+Backspace in an empty details removes it, as Backspace does", () => {
  start(doc(...BEFORE, marker(pid("d", 0), "details"), emptyLine(0)));
  caretAt(8);
  const e = new KeyboardEvent("keydown", { key: "Backspace", altKey: true, cancelable: true, bubbles: true });
  root.dispatchEvent(e);
  expect([e.defaultPrevented, shape()]).toEqual([true, 'paragraph "Before"']);
});

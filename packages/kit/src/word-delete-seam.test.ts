// @vitest-environment jsdom
// A word or line delete at a line's edge does what the character delete does there (Julian
// 2026-12-24, 'Join only, everywhere'). Measured on main: Firefox and WebKit aimed Alt+Backspace at
// the start of a line, and Alt+Delete at its end, across the line break and on to the next word,
// so the join took that word too; Chromium only joined.
import { afterEach, beforeEach, expect, test } from "vitest";
import { doc, marker, offsetOf, pid, positionCount, text, type Doc, type PositionId } from "@zettel/model";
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

const shape = (d: Doc): string => {
  const out: string[] = [];
  const walk = (nodes: readonly { blockType: string; inline?: readonly { kind: string; text?: string }[]; children: readonly unknown[] }[], depth: number): void => {
    for (const n of nodes) {
      const own = (n.inline ?? []).map((i) => (i.kind === "text" ? i.text : `[${i.kind}]`)).join("");
      out.push(`${"  ".repeat(depth)}${n.blockType}${own === "" ? "" : ` "${own}"`}`);
      walk(n.children as typeof nodes, depth + 1);
    }
  };
  walk(project(d, undefined, { schema: testSchema }).children, 0);
  return out.join(" | ");
};

// The text nodes the editor draws, in document order.
const texts = (): Text[] => {
  const out: Text[] = [];
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = w.nextNode(); n !== null; n = w.nextNode()) if ((n.textContent ?? "") !== "") out.push(n as Text);
  return out;
};
// What Firefox and WebKit aim a word delete at from a caret at a line's edge: across the line
// break to the start of the last word before it, or the end of the first word after it.
const wordTarget = (backward: boolean): StaticRange | undefined => {
  const s = window.getSelection()!;
  const all = texts();
  const at = s.anchorNode!;
  const i = all.findIndex((t) => t === at);
  const pos = at.compareDocumentPosition.bind(at);
  const other = backward
    ? [...all].reverse().find((t) => t !== at && (pos(t) & Node.DOCUMENT_POSITION_PRECEDING) !== 0)
    : all.find((t, j) => t !== at && (i < 0 ? (pos(t) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0 : j > i));
  if (other === undefined) return undefined;
  const data = other.data;
  return backward
    ? new StaticRange({ startContainer: other, startOffset: data.trimEnd().lastIndexOf(" ") + 1, endContainer: at, endOffset: s.anchorOffset })
    : new StaticRange({ startContainer: at, startOffset: s.anchorOffset, endContainer: other, endOffset: data.indexOf(" ") < 0 ? data.length : data.indexOf(" ") });
};

type Gesture = { readonly label: string; readonly mods: KeyboardEventInit; readonly inputType: string };
const back: readonly Gesture[] = [
  { label: "Alt", mods: { altKey: true }, inputType: "deleteWordBackward" },
  { label: "Alt-Shift", mods: { altKey: true, shiftKey: true }, inputType: "deleteWordBackward" },
  { label: "Mod", mods: { metaKey: true }, inputType: "deleteSoftLineBackward" },
  { label: "Mod-Shift", mods: { metaKey: true, shiftKey: true }, inputType: "deleteSoftLineBackward" },
];
const forward: readonly Gesture[] = back.map((g) => ({ ...g, inputType: g.inputType.replace("Backward", "Forward") }));

// The document and caret a gesture leaves, from `caret` in `d`: the key, then, unclaimed, its input.
const run = async (d: Doc, caret: number, key: string, mods: KeyboardEventInit, inputType: string, aimed: boolean): Promise<string> => {
  handle?.destroy();
  root.replaceChildren();
  handle = mount(root, d, { views: [...kit.views, ...builtinIslandsForTest], schema: testSchema });
  probe(handle).debugWriteSelection({ lo: caret, hi: caret });
  const k = new KeyboardEvent("keydown", { key, ...mods, cancelable: true, bubbles: true });
  root.dispatchEvent(k);
  if (!k.defaultPrevented) {
    const e = new InputEvent("beforeinput", { inputType, cancelable: true, bubbles: true });
    const target = aimed ? wordTarget(key === "Backspace") : undefined;
    if (target !== undefined) Object.defineProperty(e, "getTargetRanges", { value: () => [target] });
    root.dispatchEvent(e);
  }
  await Promise.resolve();
  const sel = handle.selectionOffsets();
  const focus = document.activeElement === null ? "none" : `${document.activeElement.tagName}.${document.activeElement.className}`;
  return `${shape(handle.getDoc())} #${positionCount(handle.getDoc())} @${sel?.from}-${sel?.to} focus=${focus}`;
};

const P = (id: string, s: string, parent?: PositionId) => [marker(pid(id, 0), "paragraph", {}, parent), text(pid(id, 1), s)] as const;
const L = pid("L", 0), O = pid("O", 0), Q = pid("Q", 0), D = pid("D", 0);
const item = (id: string, s: string, list: PositionId) => [marker(pid(id, 0), "list-item", {}, list), text(pid(id, 1), s)] as const;
const at = (d: Doc, id: string, end: boolean, len = 0): number => offsetOf(d, pid(id, 1))! + (end ? len : 0);

// A figure on a line of its own between two paragraphs, for a caret on the figure's line.
const FIG = doc(...P("a", "One two"), marker(pid("g", 0), "paragraph"), figureIsland(pid("f", 0), doc(marker(pid("fm", 0), "paragraph"), text(pid("fm", 1), "image")), doc(marker(pid("fc", 0), "paragraph"))), ...P("b", "After word"));
const figLine = offsetOf(FIG, pid("g", 0))! + 1;

// Each seam: the document, and the text block whose start (Backspace) or end (Delete) the caret is
// at, or the caret itself.
const seams: readonly { readonly name: string; readonly d: Doc; readonly back?: string | number; readonly fwd?: readonly [string, number] | number }[] = [
  { name: "paragraph > paragraph", d: doc(...P("a", "One two"), ...P("b", "Three four")), back: "b", fwd: ["a", 7] },
  { name: "item > item", d: doc(marker(O, "ordered-list"), ...item("a", "First", O), ...item("b", "Second", O)), back: "b", fwd: ["a", 5] },
  { name: "bullet > numbered list", d: doc(marker(L, "list"), ...item("a", "Another bullet", L), marker(O, "ordered-list"), ...item("b", "First", O), ...item("c", "Second", O)), back: "b", fwd: ["a", 14] },
  { name: "paragraph > quote holding a paragraph", d: doc(...P("a", "One two"), marker(Q, "blockquote"), text(pid("Q", 1), "Quote here"), ...P("i", "Inside", Q)), back: "Q", fwd: ["a", 7] },
  { name: "details > paragraph", d: doc(marker(D, "details"), text(pid("D", 1), "Why"), ...P("h", "One two", D), ...P("b", "After word")), back: "b", fwd: ["h", 7] },
  { name: "the first block", d: doc(...P("a", "One two"), ...P("b", "Three")), back: "a" },
  { name: "the last block", d: doc(...P("a", "One"), ...P("b", "Three four")), fwd: ["b", 10] },
  { name: "a figure before", d: doc(...P("a", "One"), marker(pid("g", 0), "paragraph"), figureIsland(pid("f", 0), doc(marker(pid("fm", 0), "paragraph"), text(pid("fm", 1), "image")), doc(marker(pid("fc", 0), "paragraph"))), ...P("b", "After word")), back: "b" },
  { name: "a figure after", d: doc(...P("a", "One two"), marker(pid("g", 0), "paragraph"), figureIsland(pid("f", 0), doc(marker(pid("fm", 0), "paragraph"), text(pid("fm", 1), "image")), doc(marker(pid("fc", 0), "paragraph"))), ...P("b", "After")), fwd: ["a", 7] },
  { name: "a table before", d: doc(...P("a", "One"), marker(pid("g", 0), "paragraph"), tableIsland(pid("t", 0), [pid("r", 0)], [pid("c", 0)], { [cellKey(pid("r", 0), pid("c", 0))]: doc(marker(pid("m", 0), "paragraph"), text(pid("x", 0), "cell")) }), ...P("b", "After word")), back: "b" },
  { name: "a nested first item", d: doc(marker(L, "list"), ...item("a", "One two", L), marker(O, "list", {}, pid("a", 0)), ...item("b", "Inner word", O)), back: "b", fwd: ["a", 7] },
  { name: "a details inside a details, a paragraph after it", d: doc(marker(Q, "details"), text(pid("Q", 1), "Outer"), marker(D, "details", {}, Q), text(pid("D", 1), "Why"), ...P("h", "One two", D), ...P("b", "After word", Q)), back: "b", fwd: ["h", 7] },
  { name: "the figure's own line", d: FIG, back: figLine, fwd: figLine + 1 },
  { name: "an empty line between two lines", d: doc(...P("a", "One two"), marker(pid("e", 0), "paragraph"), ...P("b", "Three four")), back: offsetOf(doc(...P("a", "One two"), marker(pid("e", 0), "paragraph")), pid("e", 0))! + 1, fwd: offsetOf(doc(...P("a", "One two"), marker(pid("e", 0), "paragraph")), pid("e", 0))! + 1 },
  { name: "an empty line before the caret's line", d: doc(...P("a", "One two"), marker(pid("e", 0), "paragraph"), ...P("b", "Three four")), back: "b", fwd: ["a", 7] },
  { name: "a list whose first item holds a list", d: doc(...P("a", "One two"), marker(L, "list"), ...item("b", "Item", L), marker(O, "list", {}, pid("b", 0)), ...item("c", "Sub", O)), fwd: ["a", 7] },
];

test("Alt+ and Mod+Backspace at a line's start, and Alt+ and Mod+Delete at its end, do what Backspace and Delete do there", async () => {
  const want: string[] = [], got: string[] = [];
  for (const s of seams) {
    if (s.back !== undefined) {
      const caret = typeof s.back === "number" ? s.back : at(s.d, s.back, false);
      const plain = await run(s.d, caret, "Backspace", {}, "deleteContentBackward", false);
      for (const g of back) {
        want.push(`${s.name} ${g.label}-Backspace: ${plain}`);
        got.push(`${s.name} ${g.label}-Backspace: ${await run(s.d, caret, "Backspace", g.mods, g.inputType, true)}`);
      }
    }
    if (s.fwd !== undefined) {
      const caret = typeof s.fwd === "number" ? s.fwd : at(s.d, s.fwd[0], true, s.fwd[1]);
      const plain = await run(s.d, caret, "Delete", {}, "deleteContentForward", false);
      for (const g of forward) {
        want.push(`${s.name} ${g.label}-Delete: ${plain}`);
        got.push(`${s.name} ${g.label}-Delete: ${await run(s.d, caret, "Delete", g.mods, g.inputType, true)}`);
      }
    }
  }
  expect(got).toEqual(want);
});

test("mid-line, Alt+ and Mod+Backspace and Delete are left to the browser", async () => {
  const d = doc(...P("a", "One two"), ...P("b", "Three four"));
  const out: string[] = [];
  for (const [key, g] of [...back.map((g) => ["Backspace", g] as const), ...forward.map((g) => ["Delete", g] as const)]) {
    handle?.destroy();
    root.replaceChildren();
    handle = mount(root, d, { views: [...kit.views, ...builtinIslandsForTest], schema: testSchema });
    probe(handle).debugWriteSelection({ lo: at(d, "b", false) + 3, hi: at(d, "b", false) + 3 });
    const k = new KeyboardEvent("keydown", { key, ...g.mods, cancelable: true, bubbles: true });
    root.dispatchEvent(k);
    out.push(`${g.label}-${key} claimed=${k.defaultPrevented}`);
  }
  expect(out).toEqual([...back.map((g) => `${g.label}-Backspace claimed=false`), ...forward.map((g) => `${g.label}-Delete claimed=false`)]);
});

test("one undo after Alt+Backspace or Alt+Delete joins two lines gives them back", async () => {
  const d = doc(...P("a", "One two"), ...P("b", "Three four"));
  for (const [key, caret, inputType] of [["Backspace", at(d, "b", false), "deleteWordBackward"], ["Delete", at(d, "a", true, 7), "deleteWordForward"]] as const) {
    await run(d, caret, key, { altKey: true }, inputType, true);
    expect(shape(handle!.getDoc())).toBe('paragraph "One twoThree four"');
    handle!.undo();
    expect(shape(handle!.getDoc())).toBe(shape(d));
  }
});

test("after Alt+ or Mod+Backspace selects a figure, a second Backspace removes it as after two Backspaces", async () => {
  const d = seams.find((s) => s.name === "a figure before")!.d;
  const caret = at(d, "b", false);
  const twice = async (mods: KeyboardEventInit, inputType: string, aimed: boolean): Promise<string> => {
    await run(d, caret, "Backspace", mods, inputType, aimed);
    const el = document.activeElement ?? root;
    const k = new KeyboardEvent("keydown", { key: "Backspace", cancelable: true, bubbles: true });
    el.dispatchEvent(k);
    if (!k.defaultPrevented) el.dispatchEvent(new InputEvent("beforeinput", { inputType: "deleteContentBackward", cancelable: true, bubbles: true }));
    await Promise.resolve();
    const sel = handle!.selectionOffsets();
    return `${shape(handle!.getDoc())} @${sel?.from}-${sel?.to}`;
  };
  const plain = await twice({}, "deleteContentBackward", false);
  expect(plain).not.toContain("[island]");
  for (const g of back) expect(`${g.label}: ${await twice(g.mods, g.inputType, true)}`).toBe(`${g.label}: ${plain}`);
});

// A cell's lines: Alt+ and Mod+Backspace at the cell's first line change nothing and keep the
// browser from reaching out of the cell; at its second line they join within it, as Backspace does.
test("in a table cell, Alt+ and Mod+Backspace at the first line change nothing, at the second they join", () => {
  const T = pid("t", 0), row = pid("r", 0), col = pid("c", 0);
  const cell = doc(marker(pid("m", 0), "paragraph"), text(pid("x", 0), "One two"), marker(pid("m", 1), "paragraph"), text(pid("x", 1), "Three"));
  const slot = `${T.peer}:${T.counter}|${cellKey(row, col)}`;
  for (const g of back) {
    for (const [line, want] of [[0, "One two|Three"], [1, "One twoThree"]] as const) {
      handle?.destroy();
      root.replaceChildren();
      handle = mount(root, doc(...P("a", "Outer word"), marker(pid("g", 0), "paragraph"), tableIsland(T, [row], [col], { [cellKey(row, col)]: cell })), { views: [...kit.views, ...builtinIslandsForTest], schema: testSchema });
      const td = root.querySelector<HTMLElement>(`[data-z-slot="${slot}"]`)!;
      const node = td.querySelectorAll("p")[line]!.firstChild!;
      td.focus();
      window.getSelection()!.collapse(node, 0);
      document.dispatchEvent(new Event("selectionchange"));
      const k = new KeyboardEvent("keydown", { key: "Backspace", ...g.mods, cancelable: true, bubbles: true });
      td.dispatchEvent(k);
      const cellNow = [...td.querySelectorAll("p")].map((p) => p.textContent).join("|");
      expect(`${g.label} line ${line}: claimed=${k.defaultPrevented} ${shape(handle.getDoc()).split(" | ")[0]} cell=${cellNow}`).toBe(`${g.label} line ${line}: claimed=true paragraph "Outer word" cell=${want}`);
    }
  }
});

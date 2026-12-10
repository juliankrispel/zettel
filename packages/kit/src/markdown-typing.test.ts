// @vitest-environment jsdom
// The markdown typing rules, typed with real beforeinput events into a `createEditor(kit)` surface
// with the island views listed: the document after, the caret after, and after one undo.
import { afterEach, beforeEach, expect, test } from "vitest";
import { applyOp, attributesAt, defineBlock, doc, docAtPath, marker, materialize, pid, setIslandAttr, text, turnInto, type Doc, type PositionId } from "@zettel/model";
import { project } from "@zettel/projection";
import { cellKey, table, tableIsland } from "@zettel/island-table";
import { figure, figureIsland } from "@zettel/island-figure";
import { mount } from "@zettel/view-dom";
import { probe } from "@zettel/view-dom/testing";
import { carriedMarks } from "@zettel/test-islands/bound";
import { bindings, kit, markdownTyping } from "./index.js";
import { createEditor, keymap, schemaOf, type Editor, type Keymap, type Vocabulary } from "@zettel/editor";

const builtinViews = [...kit.views, table, figure];
const withIslands: Vocabulary = { ...kit, views: builtinViews };
// The kit's keys without its Markdown typing.
const defaultKeys: readonly Keymap[] = [keymap(bindings)];

let el: HTMLElement;
let editor: Editor | undefined;
beforeEach(() => { el = document.body.appendChild(document.createElement("div")); });
afterEach(() => { editor?.destroy(); editor = undefined; el.remove(); window.getSelection()?.removeAllRanges(); });

const ed = (): Editor => {
  if (editor === undefined) throw new Error("nothing mounted");
  return editor;
};
const start = (d?: Doc, opts: Parameters<typeof createEditor>[0] = {}): Editor => {
  editor?.destroy();
  editor = createEditor({ ...withIslands, peer: "me", ...(d === undefined ? {} : { doc: d }), ...opts }).mount(el);
  return editor;
};

// The caret after the `at`th character of `host`'s text; in a surface with no text, in its block.
const caret = (at: number, host: Element = el): void => {
  const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
  let left = at;
  const sel = window.getSelection()!;
  for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) {
    const len = (n as Text).data.length;
    if (left <= len) { sel.setBaseAndExtent(n, left, n, left); return; }
    left -= len;
  }
  const block = host.querySelector("[data-z]")!;
  sel.setBaseAndExtent(block, 0, block, 0);
};
const input = (inputType: string, data: string | null = null, on: Element = el): InputEvent => {
  const e = new InputEvent("beforeinput", { inputType, data, cancelable: true, bubbles: true });
  on.dispatchEvent(e);
  return e;
};
const type = (s: string, on: Element = el): void => { for (const ch of s) input("insertText", ch, on); };
const enter = (): void => {
  el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", cancelable: true, bubbles: true }));
  input("insertParagraph");
};
const at = (): { from: number; to: number } | null => ed().selectionOffsets();

// The drawn structure: each block as `type "text"`, with `☐`/`✓` for `checked`, its `start` and
// `lang`, children indented under it.
const shape = (d: Doc = ed().doc): string => {
  const out: string[] = [];
  const walk = (nodes: readonly { blockType?: string; kind: string; attrs?: Record<string, unknown>; inline?: readonly { kind: string; text?: string }[]; children: readonly unknown[] }[], depth: number): void => {
    for (const n of nodes) {
      const own = (n.inline ?? []).map((i) => (i.kind === "text" ? i.text : `[${i.kind}]`)).join("");
      const a = n.attrs ?? {};
      const box = a["checked"] === true ? " ✓" : a["checked"] === false ? " ☐" : "";
      const extra = `${a["start"] === undefined ? "" : ` start=${String(a["start"])}`}${a["lang"] === undefined ? "" : ` lang=${String(a["lang"])}`}`;
      out.push(`${"  ".repeat(depth)}${n.blockType ?? n.kind}${box}${extra}${own === "" ? "" : ` "${own}"`}`);
      walk(n.children as typeof nodes, depth + 1);
    }
  };
  walk(project(d, undefined, { schema: ed().schema }).children as never, 0);
  return out.join("\n");
};

const P = pid("p", 0), Q = pid("q", 0), L = pid("l", 0), I = pid("i", 0), C = pid("c", 0);
const block = (id: PositionId, type: string, s: string, parent?: PositionId) => [marker(id, type, {}, parent), ...(s === "" ? [] : [text(pid(id.peer, 1), s)])];
// One paragraph holding `s`.
const para = (s: string): Doc => doc(...block(P, "paragraph", s));

// ── Every trigger, typed into an empty paragraph, then a space ──

test.each([
  ["#", "heading", 1], ["##", "heading-2", 1], ["###", "heading-3", 1], [">", "blockquote", 1],
  ["-", "list\n  list-item", 2], ["*", "list\n  list-item", 2], ["+", "list\n  list-item", 2],
  ["1.", "ordered-list start=1\n  list-item", 2], ["2.", "ordered-list start=2\n  list-item", 2],
  ["42.", "ordered-list start=42\n  list-item", 2], ["0.", "ordered-list start=0\n  list-item", 2],
  ["[ ]", "list\n  list-item ☐", 2], ["[x]", "list\n  list-item ✓", 2], ["[X]", "list\n  list-item ✓", 2],
  ["```", "code", 1], ["```ts", "code lang=ts", 1],
])("%j and a space: %j with the caret at its start; one undo gives back the trigger, without the space", (trigger, after, caretAt) => {
  start();
  caret(0);
  type(trigger);
  expect(input("insertText", " ").defaultPrevented).toBe(true);
  expect([shape(), at()]).toEqual([after, { from: caretAt, to: caretAt }]);
  ed().undo();
  expect([shape(), at()]).toEqual([`paragraph "${trigger}"`, { from: 1 + trigger.length, to: 1 + trigger.length }]);
});

test.each(["####", "1)", "999999999999999999999.", "-x", "[]", "[ x]", ">>"])("%j and a space is typed as it is", (trigger) => {
  start();
  caret(0);
  type(`${trigger} `);
  expect(shape()).toBe(`paragraph "${trigger} "`);
});

test("the character typed straight after a conversion lands in the converted block, at one caret", () => {
  start();
  caret(0);
  type("# T");
  expect([shape(), at()]).toEqual(['heading "T"', { from: 2, to: 2 }]);
});

test("'- ' then '[ ] ' makes one list with one unchecked item, never a second list", () => {
  start();
  caret(0);
  type("- [ ] x");
  expect(shape()).toBe('list\n  list-item ☐ "x"');
});

// ── Where a block rule fires ──

test("a block rule fires only when the text before the caret is the whole trigger, and keeps the text after it", () => {
  start(para("hello"));
  caret(3);
  type("# ");
  expect(shape()).toBe('paragraph "hel# lo"');

  start(para("hello"));
  caret(0);
  type("# ");
  expect([shape(), at()]).toEqual(['heading "hello"', { from: 1, to: 1 }]);

  start(para("42.keep me"));
  caret(3);
  type(" ");
  expect(shape()).toBe('ordered-list start=42\n  list-item "keep me"');

  for (const s of ["some text -", "a 1."]) {
    start(para(s));
    caret(s.length);
    type(" ");
    expect(shape(), s).toBe(`paragraph "${s} "`);
  }
});

test.each(["-", "1.", "#", "##", "###", ">", "`x`", "[ ]"])("nothing converts inside a code block: %j and a space", (trigger) => {
  start(doc(...block(C, "code", trigger)));
  caret(trigger.length);
  type(" ");
  expect(shape()).toBe(`code "${trigger} "`);
});

test.each(["-", "1.", "#", ">"])("on a list item %j and a space is typed as it is", (trigger) => {
  start(doc(marker(L, "list"), ...block(I, "list-item", trigger, L)));
  caret(trigger.length);
  type(" ");
  expect(shape()).toBe(`list\n  list-item "${trigger} "`);
});

test("on a list item '[ ] ' only sets checked, its children staying where they are", () => {
  start(doc(marker(L, "list"), ...block(I, "list-item", "[ ]", L), ...block(P, "paragraph", "child", I)));
  caret(3);
  type(" ");
  expect(shape()).toBe('list\n  list-item ☐\n    paragraph "child"');
  ed().undo();
  expect(shape()).toBe('list\n  list-item "[ ]"\n    paragraph "child"');
});

test("the caret asked at the start of an emptied item with a child stays on the item's own line, so typing goes into the item", () => {
  start(doc(marker(L, "list"), ...block(I, "list-item", "[ ]", L), ...block(P, "paragraph", "child", I)));
  caret(3);
  type(" ");
  const asked = at();
  type("a");
  expect([asked, shape()]).toEqual([{ from: 2, to: 2 }, 'list\n  list-item ☐ "a"\n    paragraph "child"']);

  // A command that only moves the caret to an empty item's start reads back there, in a plain item
  // and in a task item alike.
  const base = doc(marker(L, "list"), marker(I, "list-item", {}, L), ...block(P, "paragraph", "child", I));
  const moveToItem = (d: Doc) => {
    start(d);
    caret(2);
    ed().run(() => ({ selection: { anchor: { block: I, offset: 0 } } }));
    return at();
  };
  expect([moveToItem(base), moveToItem(applyOp(base, setIslandAttr(I, "checked", false, pid("k", 0))))]).toEqual([{ from: 2, to: 2 }, { from: 2, to: 2 }]);
});

test.each(["```x`", "``` `x`"])("a refused fence is not inline code either: %j and a space on a list item is typed", (s) => {
  start(doc(marker(L, "list"), ...block(I, "list-item", s, L)));
  caret(s.length);
  type(" ");
  expect(shape()).toBe(`list\n  list-item "${s} "`);
});

test("a block with children is not converted", () => {
  start(doc(...block(Q, "blockquote", "#"), ...block(P, "paragraph", "child", Q)));
  caret(1);
  type(" ");
  expect(shape()).toBe('blockquote "# "\n  paragraph "child"');
});

test("a heading typed in a quote stays in the quote", () => {
  start(doc(marker(Q, "blockquote"), ...block(P, "paragraph", "#", Q)));
  caret(1);
  type(" ");
  expect(shape()).toBe("blockquote\n  heading");
});

test("a list typed in a quote stays in the quote", () => {
  start(doc(marker(Q, "blockquote"), ...block(P, "paragraph", "-", Q)));
  caret(1);
  type(" ");
  expect([shape(), at()]).toEqual(["blockquote\n  list\n    list-item", { from: 3, to: 3 }]);
});

test("'1. ' in a list item's paragraph makes a nested ordered list", () => {
  start(doc(marker(L, "list"), marker(I, "list-item", {}, L), ...block(P, "paragraph", "1.", I)));
  caret(2);
  type(" ");
  expect([shape(), at()]).toEqual(["list\n  list-item\n    ordered-list start=1\n      list-item", { from: 4, to: 4 }]);
});

test("a paragraph whose parent the document does not hold is drawn at the top level, and converts there (the old rule refused it)", () => {
  start(doc(marker(P, "paragraph", {}, pid("missing", 0)), text(pid("p", 1), "-")));
  caret(1);
  type(" ");
  expect(shape()).toBe("list\n  list-item");
});

// ── Joining the lists around it ──

const sandwich = (kind: "list" | "ordered-list", trigger: string, checked?: boolean): Doc => {
  const d = doc(
    marker(pid("left", 0), kind), marker(pid("li", 0), "list-item", {}, pid("left", 0)), text(pid("li", 1), "one"),
    ...block(P, "paragraph", trigger),
    marker(pid("right", 0), kind), marker(pid("ri", 0), "list-item", {}, pid("right", 0)), text(pid("ri", 1), "three"),
  );
  if (checked === undefined) return d;
  return applyOp(applyOp(d, setIslandAttr(pid("li", 0), "checked", checked, pid("k", 0))), setIslandAttr(pid("ri", 0), "checked", checked, pid("k", 1)));
};

test.each([
  ["-", "list", undefined, 'list\n  list-item "one"\n  list-item\n  list-item "three"'],
  ["1.", "ordered-list", undefined, 'ordered-list\n  list-item "one"\n  list-item\n  list-item "three"'],
  ["[ ]", "list", false, 'list\n  list-item ☐ "one"\n  list-item ☐\n  list-item ☐ "three"'],
] as const)("%j between two lists of its kind makes one list", (trigger, kind, checked, after) => {
  start(sandwich(kind, trigger, checked));
  caret(3 + trigger.length);
  type(" ");
  expect([shape(), at()]).toEqual([after, { from: 6, to: 6 }]);
  ed().undo();
  expect(shape()).toBe(shape(sandwich(kind, trigger, checked)));
});

test("'- ' between two checklists makes a list of its own", () => {
  start(sandwich("list", "-", false));
  caret(4);
  type(" ");
  expect(shape()).toBe('list\n  list-item ☐ "one"\nlist\n  list-item\nlist\n  list-item ☐ "three"');
});

// ── Fences ──

test.each([
  ["```ts", "code lang=ts"], ["```", "code"], ["```  ts  ", "code lang=ts"], ["```TS", "code lang=TS"], ["```   ", "code"], ["````", "code lang=`"],
])("%j and Enter: %j, the caret at its start; one undo gives the text back", (s, after) => {
  start(para(s));
  caret(s.length);
  enter();
  expect([shape(), at()]).toEqual([after, { from: 1, to: 1 }]);
  ed().undo();
  expect(shape()).toBe(`paragraph "${s}"`);
});

test.each(["``", "`", "some prose", "-", "", "see ```ts"])("%j and Enter splits the block", (s) => {
  start(para(s));
  caret(s.length);
  enter();
  expect(shape()).toBe(`${s === "" ? "paragraph" : `paragraph "${s}"`}\nparagraph`);
});

test("a fence in a quote is refused: Enter makes another line of the quote", () => {
  start(doc(marker(Q, "blockquote"), ...block(P, "paragraph", "```", Q)));
  caret(3);
  enter();
  expect(shape()).toBe('blockquote\n  paragraph "```"\n  paragraph');
});

test("a fence in a list item's paragraph makes code inside the item", () => {
  start(doc(marker(L, "list"), marker(I, "list-item", {}, L), ...block(P, "paragraph", "```", I)));
  caret(3);
  enter();
  expect(shape()).toBe("list\n  list-item\n    code");
});

test("on a list item, a fence and Enter makes another item", () => {
  start(doc(marker(L, "list"), ...block(I, "list-item", "```", L)));
  caret(3);
  enter();
  expect(shape()).toBe('list\n  list-item "```"\n  list-item');
});

test("containment reads the parent's type after a turnInto: a fence under an item turned into a quote is refused", () => {
  const base = doc(marker(L, "list"), marker(I, "list-item", {}, L), ...block(P, "paragraph", "```", I));
  start(applyOp(base, turnInto(base, I, "blockquote", pid("t", 0))));
  caret(3);
  enter();
  // The item turned into a quote is drawn after its emptied list; Enter makes another line in it.
  expect(shape()).toBe('list\nblockquote\n  paragraph "```"\n  paragraph');
});

test("Enter in a code block on a fence adds a line", () => {
  start(doc(...block(C, "code", "```")));
  caret(3);
  enter();
  expect(materialize(ed().doc)).toBe(" ```\n");
  expect(shape().startsWith("code")).toBe(true);
});

// ── Inside any block declared multiline, not only code, nothing converts ──

const verse = (s: string): Editor =>
  start(doc(...block(P, "verse", s)), { definitions: [defineBlock("verse", { multiline: true })] });

test("Enter in a host multiline block on a fence and a line adds a newline and converts nothing", () => {
  verse("```js\nfoo");
  caret(9);
  enter();
  expect(shape()).toBe('verse "```js\nfoo\n"');
});

test.each(["```js", "#", "-", ">", "1.", "[ ]", "`x`"])("%j and a space in a host multiline block is typed as it is", (trigger) => {
  verse(trigger);
  caret(trigger.length);
  input("insertText", " ");
  expect(shape()).toBe(`verse "${trigger} "`);
});

// ── Inline code ──

test("'`x`' then a space: the backticks go, x is code, and a plain space follows; one undo gives the backticks back", () => {
  start();
  caret(0);
  type("`x` ");
  const d = ed().doc;
  expect([materialize(d), attributesAt(d, 1)["code"], attributesAt(d, 2)["code"], at()]).toEqual([" x ", true, undefined, { from: 3, to: 3 }]);
  ed().undo();
  expect([materialize(ed().doc), attributesAt(ed().doc, 2)["code"]]).toEqual([" `x`", undefined]);
});

test("inline code mid-block keeps the prose before it", () => {
  start();
  caret(0);
  type("see `x` ");
  const d = ed().doc;
  expect([materialize(d), attributesAt(d, 4)["code"], attributesAt(d, 5)["code"], attributesAt(d, 6)["code"], at()]).toEqual([" see x ", undefined, true, undefined, { from: 7, to: 7 }]);

  start();
  caret(0);
  type("`console.log('')` ");
  expect([materialize(ed().doc), attributesAt(ed().doc, 15)["code"], attributesAt(ed().doc, 16)["code"]]).toEqual([" console.log('') ", true, undefined]);
});

test.each(["``", "\\`x`", "`x\\`", "``x``", "`x"])("%j and a space is typed as it is", (s) => {
  start(para(s));
  caret(s.length);
  type(" ");
  expect(materialize(ed().doc)).toBe(` ${s} `);
});

// ── Selections, composition, hosts ──

test("a space typed over a range replaces the range", () => {
  start(para("#xy"));
  const t = el.querySelector("p")!.firstChild!;
  window.getSelection()!.setBaseAndExtent(t, 1, t, 3);
  type(" ");
  expect(shape()).toBe('paragraph "# "');
});

test("a space typed during a composition converts nothing", () => {
  start(para("#"));
  caret(1);
  el.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  type(" ");
  expect(shape().startsWith("paragraph")).toBe(true);
});

// A composition of `data` at character `at` of `d`'s first text block, then Enter pressed while it
// is open: the keydown (isComposing). The DOM holds the composed text; the model does not yet.
const compose = (d: Doc, at: number, data: string, opts: Parameters<typeof createEditor>[0] = {}): void => {
  start(d, opts);
  caret(at);
  el.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  const t = window.getSelection()!.anchorNode as Text;
  const offset = window.getSelection()!.anchorOffset;
  t.textContent = t.data.slice(0, offset) + data + t.data.slice(offset);
  window.getSelection()!.setBaseAndExtent(t, offset + data.length, t, offset + data.length);
};
const composeThenEnter = (d: Doc, at: number, data: string, opts: Parameters<typeof createEditor>[0] = {}): void => {
  compose(d, at, data, opts);
  el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, cancelable: true, bubbles: true }));
};
const compositionEnd = (data: string): void => { el.dispatchEvent(new CompositionEvent("compositionend", { data, bubbles: true })); };

test("a composition that has ended asks the keymaps again: Enter in a list item makes another item", () => {
  compose(doc(marker(L, "list"), ...block(I, "list-item", "ab", L)), 2, "c");
  compositionEnd("c");
  input("insertParagraph");
  expect(shape()).toBe('list\n  list-item "abc"\n  list-item');
});

test("a composition that has ended asks the keymaps again: '#' composed, then a space, makes a heading", () => {
  compose(para("ab"), 0, "#");
  compositionEnd("#");
  input("insertText", " ");
  expect(shape()).toBe('heading "ab"');
});

test("a fence whose language ends a composition with Enter (keydown isComposing, compositionend) converts nothing", () => {
  composeThenEnter(para("```"), 3, "ts");
  compositionEnd("ts");
  expect(shape()).toBe('paragraph "```ts"');
});

// While a composition is open the DOM is ahead of the model. An Enter with commands to ask ends
// the composition first, committing the composed text as compositionend does, and then asks them
// against the model that holds it. The later compositionend changes nothing, and one undo takes
// back only the Enter's edit. (Asked without that, splitListItem threw "offset 4 out of range",
// and the fence converted without the composed text.)
test("an insertParagraph while the composition is still open commits the composed text, then converts the fence with it", () => {
  const skips: string[] = [];
  composeThenEnter(para("```"), 3, "ts", { onSkip: (s) => skips.push(s.detail ?? s.code) });
  const e = input("insertParagraph");
  const during = shape();
  compositionEnd("ts");
  const after = shape();
  ed().undo();
  expect([e.defaultPrevented, during, after, shape(), skips]).toEqual([true, "code lang=ts", "code lang=ts", 'paragraph "```ts"', []]);
});

test("'```abc' composing 'ts' after the backticks, then insertParagraph while it is open: the composed text is committed and the fence converts with it", () => {
  const skips: string[] = [];
  composeThenEnter(para("```abc"), 3, "ts", { onSkip: (s) => skips.push(s.detail ?? s.code) });
  input("insertParagraph");
  const during = shape();
  compositionEnd("ts");
  const after = shape();
  ed().undo();
  expect([during, after, shape(), skips]).toEqual(['code lang=ts "abc"', 'code lang=ts "abc"', 'paragraph "```tsabc"', []]);
});

// Core with no keys commits the composed text before the Enter too, and splits after it. (Once it
// split at the stale offset and the composed text was lost: '```ab' and 'c'.)
test("core with no keys: '```abc' composing 'ts' after the backticks, then insertParagraph while it is open: the composed text is kept and the block splits after it", () => {
  composeThenEnter(para("```abc"), 3, "ts", { keys: [] });
  input("insertParagraph");
  const during = shape();
  compositionEnd("ts");
  expect([during, shape()]).toEqual(['paragraph "```ts"\nparagraph "abc"', 'paragraph "```ts"\nparagraph "abc"']);
});

test("Enter with a composition open in a list item commits the composed text, then makes another item", () => {
  const skips: string[] = [];
  composeThenEnter(doc(marker(L, "list"), ...block(I, "list-item", "ab", L)), 2, "c", { onSkip: (s) => skips.push(s.detail ?? s.code) });
  const e = input("insertParagraph");
  const during = shape();
  compositionEnd("c");
  const after = shape();
  ed().undo();
  expect([e.defaultPrevented, during, after, shape(), skips]).toEqual([true, 'list\n  list-item "abc"\n  list-item', 'list\n  list-item "abc"\n  list-item', 'list\n  list-item "abc"', []]);
});

test("a host passing keys: defaultKeys gets no conversion: the space is typed", () => {
  start(undefined, { keys: defaultKeys });
  caret(0);
  type("# - ");
  expect(shape()).toBe('paragraph "# - "');
});

test("a host listing markdownTyping itself gets the rules; a host keymap before it can take the space first", () => {
  start(undefined, { keys: [markdownTyping, ...defaultKeys] });
  caret(0);
  type("# ");
  expect(shape()).toBe("heading");

  start(undefined, { keys: [keymap({ "text: ": [() => ({})] }), markdownTyping, ...defaultKeys] });
  caret(0);
  type("# ");
  expect(shape()).toBe('paragraph "#"');
});

test("keys without markdownTyping do not convert typed markdown", () => {
  start(undefined, { keys: defaultKeys });
  caret(0);
  type("# ");
  expect(shape()).toBe('paragraph "# "');
});

test("on the kit's keys a typed letter builds no state for a command; a typed space builds one", () => {
  editor?.destroy();
  editor = undefined;
  const handle = mount(el, para("ab"), { peer: "me", schema: schemaOf(withIslands), views: builtinViews, keys: kit.keys });
  try {
    caret(2);
    const before = probe(handle).states();
    input("insertText", "c");
    const letter = probe(handle).states() - before;
    input("insertText", " ");
    expect([letter, probe(handle).states() - before, materialize(handle.getDoc())]).toEqual([0, 1, " abc "]);
  } finally {
    handle.destroy();
  }
});

test("redo of a conversion converts again, the caret at the block's start", () => {
  start();
  caret(0);
  type("# ");
  ed().undo();
  ed().redo();
  expect([shape(), at()]).toEqual(["heading", { from: 1, to: 1 }]);
});

test("a mark armed at the caret is dropped by a conversion: the text typed after it is plain", async () => {
  start(para("#"));
  caret(1);
  el.dispatchEvent(new KeyboardEvent("keydown", { key: "b", ctrlKey: true, cancelable: true, bubbles: true }));
  expect(carriedMarks(ed().state)).toMatchObject({ bold: true });
  await Promise.resolve();
  type(" x");
  expect([shape(), attributesAt(ed().doc, 1)["bold"]]).toEqual(['heading "x"', undefined]);
});

test("LIMIT: '# ' at the start of a figure caption makes the caption's paragraph a heading", () => {
  const FIG = pid("f", 0);
  const media = doc(marker(pid("mm", 0), "paragraph"), text(pid("mx", 0), "IMG"));
  const caption = doc(marker(pid("cm", 0), "paragraph"), text(pid("cx", 0), "#"));
  start(doc(marker(P, "paragraph"), figureIsland(FIG, media, caption)));
  const cap = el.querySelector<HTMLElement>(`figcaption[data-z-slot="f:0|caption"]`)!;
  caret(1, cap);
  input("insertText", " ", cap);
  expect(shape(docAtPath(ed().doc, [{ islandId: FIG, slotId: "caption" }]))).toBe("heading");
});

test("'# ' typed in a table cell converts the cell's paragraph", () => {
  const ISLAND = pid("t", 0), ROW = pid("r", 0), COL = pid("k", 0);
  const cell = doc(marker(pid("m", 0), "paragraph"), text(pid("x", 0), "#"));
  start(doc(...block(P, "paragraph", "before"), tableIsland(ISLAND, [ROW], [COL], { [cellKey(ROW, COL)]: cell })));
  const td = el.querySelector<HTMLElement>(`[data-z-slot="t:0|${cellKey(ROW, COL)}"]`)!;
  caret(1, td);
  expect(input("insertText", " ", td).defaultPrevented).toBe(true);
  expect(shape(docAtPath(ed().doc, [{ islandId: ISLAND, slotId: cellKey(ROW, COL) }]))).toBe("heading");
});

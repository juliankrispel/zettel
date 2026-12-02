// @vitest-environment jsdom
// The `paste` list (slice 4b): handlers asked in order as a key's commands are, `defaultPaste()`
// the default, and core's own plain text when none claims.
import { test, expect, beforeEach, afterEach } from "vitest";
import { addMark, apply, createSchema, defaultDefinitions, defineBlock, defineIsland, defineMark, doc, highClock, island, marker, offsetOf, pid, setIslandAttr, text, tx, materialize, type Doc, type MarkChange, type Op, type Skip } from "@zettel/model";
import { project } from "@zettel/projection";
import { cellKey, figure, table, tableIsland } from "@zettel/test-islands";
import { mount, type MountHandle } from "./mount.js";
import { defaultViews } from "./default-views.js";
import { defaultPaste } from "./default-paste.js";
import { view, type Island, type View } from "./islands/island-view.js";
import type { Edit, EditorState, PasteHandler } from "./commands.js";

let root: HTMLElement;
let handle: MountHandle | undefined;
let skips: Skip[];

beforeEach(() => {
  root = document.createElement("div");
  document.body.appendChild(root);
  skips = [];
});
afterEach(() => {
  handle?.destroy();
  handle = undefined;
  root.remove();
});

const forestShape = (d: Doc): string => {
  const walk = (n: any, depth: number): string => {
    const own = (n.inline ?? []).map((c: any) => c.text ?? "").join("");
    const head = "  ".repeat(depth) + (n.blockType ?? n.kind) + (own ? ` "${own}"` : "");
    return [head, ...(n.children ?? []).map((c: any) => walk(c, depth + 1))].join("\n");
  };
  return walk(project(d) as any, 0);
};

const firePaste = (plain: string, html = "", host: HTMLElement = root): boolean => {
  const event = new InputEvent("beforeinput", { inputType: "insertFromPaste", cancelable: true, bubbles: true });
  Object.defineProperty(event, "dataTransfer", {
    value: { getData: (type: string) => type === "text/plain" ? plain : type === "text/html" ? html : "" },
  });
  return host.dispatchEvent(event);
};

const caretIn = (el: Element, offset: number): void => {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const t = walker.nextNode();
  const range = document.createRange();
  if (t === null) range.setStart(el, 0);
  else range.setStart(t, offset);
  range.collapse(true);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
};
const selectIn = (el: Element, from: number, to: number): void => {
  const t = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode()!;
  const range = document.createRange();
  range.setStart(t, from);
  range.setEnd(t, to);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
};

const drawn = (el: Element = root): string => {
  const copy = el.cloneNode(true) as Element;
  for (const node of copy.querySelectorAll("*")) {
    for (const name of [...node.getAttributeNames()]) if (name.startsWith("data-z") || name === "contenteditable" || name === "id") node.removeAttribute(name);
  }
  return copy.innerHTML;
};

const paraDoc = (): Doc => doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "hello"));
// A todo list of one unchecked item "aaa".
const todoDoc = (): Doc => {
  const d = doc(marker(pid("a", 0), "list"), marker(pid("a", 1), "list-item", {}, pid("a", 0)), text(pid("a", 2), "aaa"));
  return apply(d, tx({ origin: "seed", peer: "s" }, setIslandAttr(pid("a", 1), "checked", false, pid("s", 0))));
};

test("a host handler listed first claims the paste; the default is not asked", () => {
  const asked: string[] = [];
  const mine: PasteHandler = (clipboard) => { asked.push(clipboard.text); return { selection: { anchor: { block: pid("a", 0), offset: 0 } } }; };
  handle = mount(root, paraDoc(), { paste: [mine, defaultPaste()] });
  caretIn(root.querySelector("p")!, 5);
  expect(firePaste("**b**", "<b>b</b>")).toBe(false);
  expect(asked).toEqual(["**b**"]);
  expect(materialize(handle.getDoc())).toBe(" hello");
});

test("a host handler listed after the default is asked only when the default returns null", () => {
  const asked: string[] = [];
  const mine: PasteHandler = (clipboard) => { asked.push(clipboard.text); return null; };
  handle = mount(root, paraDoc(), { paste: [defaultPaste(), mine] });
  caretIn(root.querySelector("p")!, 5);
  firePaste("b", "<b>b</b>");
  expect(drawn()).toBe("<p>hello<strong>b</strong></p>");
  expect(asked).toEqual([]);
  firePaste(" plain");
  expect(asked).toEqual([" plain"]);
  expect(materialize(handle.getDoc())).toBe(" hellob plain");
});

test("`paste: []` lands plain text only: three lines in a todo item are three items, with no box and no trim", () => {
  handle = mount(root, todoDoc(), { paste: [] });
  expect(root.querySelectorAll('input[type="checkbox"]')).toHaveLength(1);
  caretIn(root.querySelector("li")!, 3);
  firePaste("\nbbb\n  ccc", "<ul><li><b>bbb</b></li></ul>");
  expect(forestShape(handle.getDoc())).toBe('root\n  list\n    list-item "aaa"\n    list-item "bbb"\n    list-item "  ccc"');
  expect(root.querySelectorAll('input[type="checkbox"]')).toHaveLength(1);
  expect(root.querySelector("strong")).toBeNull();
});

test("CONTROL: the default gives the same lines boxes and trims them", () => {
  handle = mount(root, todoDoc());
  caretIn(root.querySelector("li")!, 3);
  firePaste("\nbbb\n  ccc");
  expect(forestShape(handle.getDoc())).toBe('root\n  list\n    list-item "aaa"\n    list-item "bbb"\n    list-item "ccc"');
  expect(root.querySelectorAll('input[type="checkbox"]')).toHaveLength(3);
});

test("a handler that throws is reported, the next is asked, and one undo takes the paste back", () => {
  const asked: string[] = [];
  const throws: PasteHandler = () => { throw new Error("mine threw"); };
  const next: PasteHandler = () => { asked.push("next"); return null; };
  handle = mount(root, paraDoc(), { paste: [throws, next], onSkip: (skip) => skips.push(skip) });
  caretIn(root.querySelector("p")!, 5);
  firePaste(" one\ntwo");
  expect(skips.map((s) => s.code)).toEqual(["hook-threw"]);
  expect(skips[0]!.detail).toContain("mine threw");
  expect(asked).toEqual(["next"]);
  expect([...root.querySelectorAll("p")].map((p) => p.textContent)).toEqual(["hello one", "two"]);
  handle.undo();
  expect(materialize(handle.getDoc())).toBe(" hello");
});

test("a handler returning {} claims the paste, changes nothing, and counts a bail", () => {
  handle = mount(root, paraDoc(), { paste: [() => ({})] });
  caretIn(root.querySelector("p")!, 5);
  expect(firePaste("x")).toBe(false);
  expect(materialize(handle.getDoc())).toBe(" hello");
  expect(handle.bailed()).toBe(1);
});

test("an empty clipboard asks no handler: an unsupported-input skip that says so, and a bail", () => {
  const asked: string[] = [];
  handle = mount(root, paraDoc(), { paste: [(c) => { asked.push(c.text); return null; }], onSkip: (skip) => skips.push(skip) });
  caretIn(root.querySelector("p")!, 5);
  firePaste("");
  expect(asked).toEqual([]);
  expect(skips.map((s) => s.code)).toEqual(["unsupported-input"]);
  expect(skips[0]!.detail).toContain("clipboard");
  expect(handle.bailed()).toBe(1);
});

test("HTML with no text and a view that throws reading it: the throw is reported, then the empty text", () => {
  const highlight = defineMark("highlight", { expands: true });
  const throws = view(highlight, () => document.createElement("mark"), { fromHtml: () => { throw new Error("view threw"); } });
  const schema = createSchema({ name: "t", version: 1, textBlock: "paragraph", use: [defaultDefinitions, highlight] });
  handle = mount(root, paraDoc(), { schema, views: [...defaultViews, throws], onSkip: (skip) => skips.push(skip) });
  caretIn(root.querySelector("p")!, 5);
  expect(firePaste("", "<mark>b</mark>")).toBe(false);
  expect(skips.map((s) => s.code)).toEqual(["hook-threw", "unsupported-input"]);
  expect(skips[0]!.detail).toContain("view threw");
  expect(materialize(handle.getDoc())).toBe(" hello");
  expect(handle.bailed()).toBe(1);
});

test("empty text beside rich HTML that builds nothing lands nothing: an unsupported-input skip and a bail", () => {
  handle = mount(root, paraDoc(), { onSkip: (skip) => skips.push(skip) });
  caretIn(root.querySelector("p")!, 5);
  expect(firePaste("", "<b></b>")).toBe(false);
  expect(skips.map((s) => s.code)).toEqual(["unsupported-input"]);
  expect(materialize(handle.getDoc())).toBe(" hello");
  expect(handle.bailed()).toBe(1);
});

// The base landed these lines as text blocks at the top level, out of the deck.
test("plain lines pasted in a block whose parent cannot hold the text block and is not a list item are blocks of the caret's own type under that parent", () => {
  const schema = createSchema({
    name: "deck", version: 1, textBlock: "paragraph",
    use: [defineBlock("paragraph"), defineBlock("deck", { text: false, contains: ["slide"] }), defineBlock("slide", { defaultContainer: "deck" })],
  });
  handle = mount(root, doc(marker(pid("d", 0), "deck"), marker(pid("s", 0), "slide", {}, pid("d", 0)), text(pid("s", 1), "one")), { schema });
  caretIn(root.querySelector('[data-block-type="slide"]')!, 3);
  firePaste("\ntwo");
  expect(forestShape(handle.getDoc())).toBe('root\n  deck\n    slide "one"\n    slide "two"');
});

// Whether an empty block has children is read from the blocks drawn inside it, not the blocks
// stored under it. The base read the stored child and kept the empty paragraph.
test("a block paste into an empty paragraph replaces it when its stored child is drawn beside it, not inside", () => {
  handle = mount(root, doc(
    marker(pid("p", 0), "paragraph"),
    marker(pid("k", 0), "paragraph", {}, pid("p", 0)), text(pid("k", 1), "kid"),
  ));
  expect(drawn()).toBe("<p><br></p><p>kid</p>");
  caretIn(root.querySelector("p")!, 0);
  firePaste("X\nY", "<p>X</p><p>Y</p>");
  expect(drawn()).toBe("<p>X</p><p>Y</p><p>kid</p>");
});

test("an island reading pasted HTML may ask the allocator for no ids, and gets none", () => {
  const note = defineIsland("note");
  const counts: number[] = [];
  const reads: Island = {
    definition: note,
    view: () => document.createElement("div"),
    fromHtml: (el) => el.tagName === "ASIDE" ? (ctx) => { counts.push(ctx.alloc.alloc(0).length); return island(ctx.alloc.alloc(1)[0]!, "note", {}, {}); } : null,
  };
  const schema = createSchema({ name: "notes", version: 1, textBlock: "paragraph", use: [defaultDefinitions, note] });
  handle = mount(root, paraDoc(), { schema, views: [...defaultViews, reads], onSkip: (skip) => skips.push(skip) });
  caretIn(root.querySelector("p")!, 5);
  firePaste("n", "<aside>n</aside>");
  expect(skips).toEqual([]);
  expect(counts).toEqual([0]);
  expect([...handle.getDoc().store.runs()].filter((r) => r.kind === "island")).toHaveLength(1);
});

// The blocks the default writes in a quote -- its lines, the block before the pasted ones, the
// block after -- are the schema's text block.
test("in a quote under a schema whose text block is not a paragraph, the default writes the text block", () => {
  const lines = createSchema({ name: "lines", version: 1, textBlock: "line", use: [defineBlock("line"), defineBlock("blockquote", { contains: ["line"] })] });
  const quote = (): Doc => doc(marker(pid("q", 0), "blockquote"), text(pid("q", 1), "abcd"));
  handle = mount(root, quote(), { schema: lines });
  caretIn(root.querySelector("blockquote")!, 2);
  firePaste("x\ny");
  expect(forestShape(handle.getDoc())).toBe('root\n  blockquote "abx"\n    line "ycd"');
  handle.destroy();

  handle = mount(root, quote(), { schema: lines });
  caretIn(root.querySelector("blockquote")!, 2);
  firePaste("X\nY", "<p>X</p><p>Y</p>");
  // Slice 4c: the quote's text before the caret stays its own, not moved into a block of its own.
  expect(forestShape(handle.getDoc())).toBe('root\n  blockquote "ab"\n    line "X"\n    line "Y"\n    line "cd"');
});

test("pasted blocks stay in a container that holds the schema's text block, though not a paragraph", () => {
  const lines = createSchema({ name: "boxes", version: 1, textBlock: "line", use: [defineBlock("line"), defineBlock("box", { text: false, contains: ["line"] })] });
  handle = mount(root, doc(marker(pid("b", 0), "box"), marker(pid("l", 0), "line", {}, pid("b", 0)), text(pid("l", 1), "ab")), { schema: lines });
  caretIn(root.querySelector('[data-block-type="line"]')!, 2);
  firePaste("X\nY", "<p>X</p><p>Y</p>");
  expect(forestShape(handle.getDoc())).toBe('root\n  box\n    line "ab"\n    line "X"\n    line "Y"');
});

test("insertFromPasteAsQuotation is a paste: rich HTML is read, and plain lines are blocks", () => {
  const fireQuotation = (plain: string, html: string): void => {
    const event = new InputEvent("beforeinput", { inputType: "insertFromPasteAsQuotation", cancelable: true, bubbles: true });
    Object.defineProperty(event, "dataTransfer", { value: { getData: (type: string) => type === "text/plain" ? plain : type === "text/html" ? html : "" } });
    root.dispatchEvent(event);
  };
  handle = mount(root, paraDoc());
  caretIn(root.querySelector("p")!, 5);
  fireQuotation("\none", "");
  expect(drawn()).toBe("<p>hello</p><p>one</p>");
  fireQuotation("b", "<b>b</b>");
  expect(drawn()).toBe("<p>hello</p><p>one<strong>b</strong></p>");
});

const figureSchema = createSchema({ name: "figures", version: 1, textBlock: "paragraph", use: [defaultDefinitions, figure.definition] });
const figureDoc = (): Doc => doc(
  marker(pid("p", 0), "paragraph"), text(pid("p", 1), "a"),
  marker(pid("h", 0), "paragraph"), island(pid("f", 0), "figure", { asset: `assets/${"a".repeat(64)}.png`, alt: "x" }, {}),
);
const liveIslands = (d: Doc): number => [...d.store.runs()].filter((r) => r.kind === "island" && !r.deleted).length;
const selectFigure = (): void => {
  const at = offsetOf(handle!.getDoc(), pid("f", 0))!;
  handle!.debugWriteSelection({ lo: at, hi: at + 1 });
};

test("a rich paste over a selected island replaces it", () => {
  const kinds: string[] = [];
  handle = mount(root, figureDoc(), { schema: figureSchema, views: [...defaultViews, figure], paste: [(c, s) => { kinds.push(s.selection.kind); return null; }, defaultPaste()] });
  selectFigure();
  firePaste("X", "<b>X</b>");
  expect(kinds).toEqual(["island"]);
  expect(forestShape(handle.getDoc())).toBe('root\n  paragraph "a"\n  paragraph "X"');
  expect(root.querySelector("strong")!.textContent).toBe("X");
  expect(liveIslands(handle.getDoc())).toBe(0);
});

test("a plain paste over a selected island replaces it", () => {
  handle = mount(root, figureDoc(), { schema: figureSchema, views: [...defaultViews, figure] });
  selectFigure();
  firePaste("X\nY");
  expect(forestShape(handle.getDoc())).toBe('root\n  paragraph "a"\n  paragraph "X"\n  paragraph "Y"');
  expect(liveIslands(handle.getDoc())).toBe(0);
});

// ---------------------------------------------------------------- known limits

const throwingMark = (): { schema: ReturnType<typeof createSchema>; views: readonly View[] } => {
  const highlight = defineMark("highlight", { expands: true });
  const throws = view(highlight, () => document.createElement("mark"), { fromHtml: () => { throw new Error("view threw"); } });
  return { schema: createSchema({ name: "t", version: 1, textBlock: "paragraph", use: [defaultDefinitions, highlight] }), views: [...defaultViews, throws] };
};

test("KNOWN LIMIT: when a view throws reading the HTML, lines pasted in a quote that holds its text leave the quote, and lines in a todo item get no box", () => {
  handle = mount(root, doc(marker(pid("q", 0), "blockquote"), text(pid("q", 1), "quoted")), { ...throwingMark(), onSkip: (skip) => skips.push(skip) });
  caretIn(root.querySelector("blockquote")!, 6);
  firePaste("\none", "<mark>one</mark>");
  expect(skips.map((s) => s.code)).toEqual(["hook-threw"]);
  expect(forestShape(handle.getDoc())).toBe('root\n  blockquote "quoted"\n  paragraph "one"');
  handle.destroy();

  handle = mount(root, todoDoc(), throwingMark());
  caretIn(root.querySelector("li")!, 3);
  firePaste("\nbbb", "<mark>bbb</mark>");
  expect(forestShape(handle.getDoc())).toBe('root\n  list\n    list-item "aaa"\n    list-item "bbb"');
  expect(root.querySelectorAll('input[type="checkbox"]')).toHaveLength(1);
});

test("KNOWN LIMIT: plain lines pasted over a range covering a hidden block, from a quote or a todo item, are core's lines", () => {
  const hidden = { showBlock: (type: string) => type !== "heading" };
  const after = [marker(pid("h", 0), "heading"), text(pid("h", 1), "hidden"), marker(pid("b", 0), "paragraph"), text(pid("b", 1), "world")];
  const across = (from: Element, to: Element): void => {
    const range = document.createRange();
    range.setStart(document.createTreeWalker(from, NodeFilter.SHOW_TEXT).nextNode()!, 2);
    range.setEnd(document.createTreeWalker(to, NodeFilter.SHOW_TEXT).nextNode()!, 3);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
  };
  handle = mount(root, doc(marker(pid("q", 0), "blockquote"), text(pid("q", 1), "quoted"), ...after), hidden);
  across(root.querySelector("blockquote")!, root.querySelector("p")!);
  firePaste("x\ny");
  expect(forestShape(handle.getDoc())).toBe('root\n  blockquote "qux"\n  paragraph "y"\n  heading "hidden"\n  paragraph "ld"');
  handle.destroy();

  const todo = doc(marker(pid("a", 0), "list"), marker(pid("a", 1), "list-item", {}, pid("a", 0)), text(pid("a", 2), "aaa"), ...after);
  handle = mount(root, apply(todo, tx({ origin: "seed", peer: "s" }, setIslandAttr(pid("a", 1), "checked", false, pid("s", 0)))), hidden);
  across(root.querySelector("li")!, root.querySelector("p")!);
  firePaste("x\ny");
  expect(forestShape(handle.getDoc())).toBe('root\n  list\n    list-item "aax"\n    list-item "y"\n  heading "hidden"\n  paragraph "ld"');
  expect(root.querySelectorAll('input[type="checkbox"]')).toHaveLength(1);
});

test("a paste over a range covering a hidden block asks no handler", () => {
  const asked: string[] = [];
  handle = mount(root, doc(
    marker(pid("a", 0), "paragraph"), text(pid("a", 1), "hello"),
    marker(pid("h", 0), "heading"), text(pid("h", 1), "hidden"),
    marker(pid("b", 0), "paragraph"), text(pid("b", 1), "world"),
  ), { showBlock: (type) => type !== "heading", paste: [(c) => { asked.push(c.text); return null; }] });
  const ps = root.querySelectorAll("p");
  const range = document.createRange();
  range.setStart(ps[0]!.firstChild!, 2);
  range.setEnd(ps[1]!.firstChild!, 3);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
  firePaste("X");
  expect(asked).toEqual([]);
  expect(forestShape(handle.getDoc())).toBe('root\n  paragraph "heX"\n  heading "hidden"\n  paragraph "ld"');
});

test("a block paste mid-text leaves the caret at the end of the last pasted block, before the text that followed", () => {
  handle = mount(root, paraDoc());
  caretIn(root.querySelector("p")!, 2);
  firePaste("X\nY", "<p>X</p><p>Y</p>");
  root.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data: "!", cancelable: true, bubbles: true }));
  expect([...root.querySelectorAll("p")].map((p) => p.textContent)).toEqual(["he", "X", "Y!", "llo"]);
});

// ---------------------------------------------------------------- the default in a table cell

const cellSchema = createSchema({ name: "cells", version: 1, textBlock: "paragraph", use: [defaultDefinitions, table.definition] });
const cellDoc = (): Doc => {
  const row = pid("r", 0);
  const col = pid("c", 0);
  const cell = doc(marker(pid("m", 0), "paragraph"), text(pid("x", 0), "cell"));
  return doc(marker(pid("p", 0), "paragraph"), tableIsland(pid("t", 0), [row], [col], { [cellKey(row, col)]: cell }));
};
const OL = `<ol start="3"><li><b>x</b></li></ol>`;

test("a rich paste in a table cell lands with its mark and its block attribute on the right text", () => {
  handle = mount(root, cellDoc(), { views: [...defaultViews, table], schema: cellSchema });
  const td = root.querySelector<HTMLElement>("td")!;
  caretIn(td.querySelector("p")!, 4);
  firePaste("x", OL, td);
  expect(drawn(td)).toBe(`<p>cell</p><ol start="3"><li><strong>x</strong></li></ol>`);
});

// The trial-clock case (trial-clock.test.ts) in a cell: the text's registers already carry the
// undo's clocked stamps, so a trial at a clock below them would place the bold elsewhere.
test("a rich paste over cell text that was deleted and undone places its mark on the document the commit produces", () => {
  let seen: { state: EditorState; edit: Edit | null } | undefined;
  const recorded: PasteHandler = (clipboard, state) => {
    const edit = defaultPaste()(clipboard, state);
    seen = { state, edit };
    return edit;
  };
  handle = mount(root, cellDoc(), { views: [...defaultViews, table], schema: cellSchema, paste: [recorded] });
  const td = (): HTMLElement => root.querySelector<HTMLElement>("td")!;
  selectIn(td().querySelector("p")!, 1, 3);
  td().dispatchEvent(new InputEvent("beforeinput", { inputType: "deleteContentBackward", cancelable: true, bubbles: true }));
  expect(drawn(td())).toBe("<p>cl</p>");
  handle.undo();
  expect(drawn(td())).toBe("<p>cell</p>");
  // The clock the commit will carry: the loop's, read off the whole record.
  const clock = highClock(handle.getDoc()) + 1;
  expect(clock).toBeGreaterThan(2);

  selectIn(td().querySelector("p")!, 1, 3);
  firePaste("x", "<b>x</b>", td());
  expect(drawn(td())).toBe("<p>c<strong>x</strong>l</p>");

  // The oracle: the pasted text applied to the cell's document at the commit's clock, and the bold
  // placed over the "x" there. The handler's mark must be exactly this one.
  const ops = seen!.edit!.ops!;
  const splices = ops.filter((op): op is Exclude<Op, MarkChange> => op.op !== "mark");
  const [bold] = ops.filter((op): op is MarkChange => op.op === "mark");
  const committed = apply(seen!.state.doc, tx({ origin: "user", peer: "user", clock }, ...splices));
  const xOff = materialize(committed).indexOf("x");
  expect(bold).toEqual(addMark(committed, xOff, xOff + 1, "bold", bold!.markOp.id, undefined, undefined, cellSchema));
});

test("the same over a range inside the cell", () => {
  handle = mount(root, cellDoc(), { views: [...defaultViews, table], schema: cellSchema });
  const td = root.querySelector<HTMLElement>("td")!;
  selectIn(td.querySelector("p")!, 1, 3);
  firePaste("x", OL, td);
  expect(drawn(td)).toBe(`<p>c</p><ol start="3"><li><strong>x</strong></li></ol><p>l</p>`);
});

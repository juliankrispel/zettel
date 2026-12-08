// @vitest-environment jsdom
// `editor.select` puts the selection where a command's returned `selection` would, and
// `editor.state` is what a command is handed there.
import { test, expect, beforeEach, afterEach } from "vitest";
import { table } from "@zettel/island-table";
import { kit, marks as defaultMarks } from "@zettel/kit";
import { createEditor, fromHtml as coreFromHtml, serialize, toggleMark, toHtml as coreToHtml, type Doc, type Editor, type EditorState, type PositionId, type Vocabulary } from "./index.js";
import { outline, pid } from "./testing.js";

// The kit, and the table view the cell test draws.
const vocabulary: Vocabulary = { ...kit, views: [...kit.views, table] };
const fromHtml = (html: string): Doc => coreFromHtml(html, vocabulary);
const toHtml = (d: Doc): string => coreToHtml(d, vocabulary);

let el: HTMLElement;
let editor: Editor | undefined;
beforeEach(() => { el = document.body.appendChild(document.createElement("div")); });
afterEach(() => { editor?.destroy(); editor = undefined; el.remove(); window.getSelection()?.removeAllRanges(); });

// Two blocks, "hello" and "world" unless `opts.doc` says otherwise.
const open = (opts: Parameters<typeof createEditor>[0] = {}): Editor => {
  editor = createEditor({ ...vocabulary, peer: "me", doc: fromHtml("<p>hello</p><p>world</p>"), ...opts }).mount(el);
  window.getSelection()!.removeAllRanges();
  return editor;
};
const [HELLO, WORLD] = [...fromHtml("<p>hello</p><p>world</p>").store.runs()].flatMap((r) => r.kind === "marker" && !r.deleted ? [r.id] : []) as [PositionId, PositionId];
const caretOf = (s: EditorState | undefined) => s?.selection.kind === "cursor" ? [s.selection.block.text, s.selection.offset] : s?.selection.kind;

test("MOTIVATION: a command that only moves the selection does nothing when nothing is selected", () => {
  const e = open();
  expect(e.run(() => ({ selection: { anchor: { block: HELLO, offset: 1 } } }))).toBe(false);
});

test("state is undefined when the editor has no selection", () => {
  expect(open().state).toBeUndefined();
});

test("select puts a caret there with nothing selected and the editor not focused, and run acts on it", () => {
  const e = open();
  expect(document.activeElement).not.toBe(el);
  e.select({ anchor: { block: WORLD, offset: 2 } });
  expect(caretOf(e.state)).toEqual(["world", 2]);
  e.select({ anchor: { block: HELLO, offset: 1 }, focus: { block: HELLO, offset: 4 } });
  expect(e.run(toggleMark(defaultMarks.bold))).toBe(true);
  expect(toHtml(e.doc)).toBe("<p>h<strong>ell</strong>o</p><p>world</p>");
});

test("select holds each point inside its block, as a command's selection is held", () => {
  const e = open();
  e.select({ anchor: { block: HELLO, offset: 99 } });
  expect(caretOf(e.state)).toEqual(["hello", 5]);
  e.run(() => ({ selection: { anchor: { block: WORLD, offset: 99 } } }));
  expect(caretOf(e.state)).toEqual(["world", 5]);
});

test("a negative or NaN offset is held at the start of its block", () => {
  const e = open();
  e.select({ anchor: { block: WORLD, offset: -3 } });
  expect(caretOf(e.state)).toEqual(["world", 0]);
  e.select({ anchor: { block: HELLO, offset: 2 } });
  e.select({ anchor: { block: WORLD, offset: NaN } });
  expect(caretOf(e.state)).toEqual(["world", 0]);
});

test("with the caret in a table cell, select puts the selection on a root block", () => {
  const e = open({ doc: fromHtml("<p>hello</p><table><tr><td>cell</td></tr></table>") });
  const cell = document.createTreeWalker(el.querySelector("td")!, NodeFilter.SHOW_TEXT).nextNode()!;
  window.getSelection()!.setBaseAndExtent(cell, 1, cell, 1);
  expect(caretOf(e.state)).toEqual(["cell", 1]);
  e.select({ anchor: { block: HELLO, offset: 5 } });
  expect(caretOf(e.state)).toEqual(["hello", 5]);
  e.type("!");
  expect(el.querySelector("p")!.textContent).toBe("hello!");
  expect(el.querySelector("td")!.textContent).toBe("cell");
});

test("a selection backward keeps its direction", () => {
  const e = open();
  e.select({ anchor: { block: WORLD, offset: 2 }, focus: { block: HELLO, offset: 1 } });
  const s = e.state!.selection;
  expect(s.kind === "range" && [s.anchor.block.text, s.anchor.offset, s.focus.block.text, s.focus.offset]).toEqual(["world", 2, "hello", 1]);
});

test("a block the document does not hold changes nothing, as when a command returns it", () => {
  const e = open();
  e.select({ anchor: { block: pid("nobody", 1), offset: 0 } });
  expect(e.state).toBeUndefined();
  e.select({ anchor: { block: HELLO, offset: 2 } });
  e.select({ anchor: { block: pid("nobody", 1), offset: 0 } });
  expect(caretOf(e.state)).toEqual(["hello", 2]);
  expect(e.run(() => ({ selection: { anchor: { block: pid("nobody", 1), offset: 0 } } }))).toBe(true);
  expect(caretOf(e.state)).toEqual(["hello", 2]);
});

test("a block the editor does not draw (showBlock) throws, as when a command returns it", () => {
  const e = open({ doc: fromHtml("<p>hello</p><h1>hidden</h1>"), showBlock: (type) => type !== "heading" });
  const hidden = { anchor: { block: WORLD, offset: 0 } };
  expect(outline(e)).toBe('paragraph "hello"\nheading "hidden"');
  expect(() => e.select(hidden)).toThrow();
  e.select({ anchor: { block: HELLO, offset: 0 } });
  expect(() => e.run(() => ({ selection: hidden }))).toThrow();
});

test("reading state changes nothing: no commit, no notification, no id", () => {
  const e = open();
  let commits = 0, notes = 0;
  e.onCommit(() => { commits++; });
  e.subscribe(() => { notes++; });
  e.select({ anchor: { block: HELLO, offset: 5 } });
  notes = 0;
  for (let i = 0; i < 3; i++) expect(e.state).toBeDefined();
  expect([commits, notes]).toEqual([0, 0]);
  e.type("!");
  const twin = createEditor({ ...vocabulary, peer: "me", doc: fromHtml("<p>hello</p><p>world</p>") }).mount(document.body.appendChild(document.createElement("div")));
  twin.select({ anchor: { block: HELLO, offset: 5 } });
  twin.type("!");
  expect(serialize(e.doc)).toBe(serialize(twin.doc));
  twin.destroy();
});

test("inside a change's listeners, state reads the new document at a selection not yet put back", () => {
  const e = open();
  e.select({ anchor: { block: HELLO, offset: 5 } });
  const seen: unknown[] = [];
  e.onCommit(() => { seen.push(caretOf(e.state)); });
  e.subscribe(() => { seen.push(caretOf(e.state)); });
  e.type("!!");
  // Redrawing the block moved the live selection to its start; the change puts it back after.
  expect(seen).toEqual([["hello!!", 0], ["hello!!", 0]]);
  expect(caretOf(e.state)).toEqual(["hello!!", 7]);
});

// Zettel kitchen sink: one document in two editors that send each other their changes, a toolbar
// for each, and the first editor's document as HTML, Markdown and an outline. Public surface only.
import {
  builtinViews, defaultBlocks, defaultMarks, markAt, promptLink, setAttr, setMark, toHtml, toMarkdown, toggleMark, toggleTodoList,
  type BlockHandle, type Command, type Edit, type Editor, type EditorState, type PositionId,
} from "@zettel/editor";
import { doc, inlineObject, island, marker, outline, pid, text } from "@zettel/editor/testing";
import { callout, calloutDef, calloutMd, createCalloutEditor, highlight, highlightDef, highlightMd, toggleCallout, toggleHighlight } from "@zettel/outsider-probe";

// FINDING: `Run` and `Transaction` are not exported; they are read off the functions that take them.
type Run = Parameters<typeof doc>[number];
type Txn = Parameters<Parameters<Editor["onCommit"]>[0]>[0];
// FINDING: the probe does not export the views `createCalloutEditor` draws with, and an editor
// does not say which views it has, so `toHtml` is handed the same list again.
const views = [...builtinViews, callout, highlight];

// --- The starting document. Each id comes from one counter; a text run takes one per character.
let next = 1;
const id = (length = 1): PositionId => { const at = pid("seed", next); next += length; return at; };
const runs: Run[] = [];
const block = (type: string, s = "", parent?: PositionId): PositionId => {
  const at = id();
  runs.push(marker(at, type, {}, parent));
  if (s !== "") runs.push(text(id(s.length), s));
  return at;
};
const para = (s: string) => doc(marker(id(), "paragraph"), text(id(s.length), s));

block("heading", "Zettel kitchen sink");
block("paragraph", "Two editors, one document. Take one offline, edit both, then bring it back.");
block("heading-2", "Marks");
const MARKS = "Bold, italic, underline, strikethrough, code, a link and a highlight, beside a mention: ";
const marks = block("paragraph", MARKS);
runs.push(inlineObject(id(), "mention", { seat: "ada" }));
block("heading-3", "Lists");
const bullets = block("list");
const first = block("list-item", "A bullet", bullets);
block("list-item", "A nested bullet", block("list", "", first));
block("list-item", "Another bullet", bullets);
const numbers = block("ordered-list");
block("list-item", "First", numbers);
block("list-item", "Second", numbers);
const todos = block("list");
const done = block("list-item", "Write the page", todos);
const open = block("list-item", "Ship it", todos);
block("heading-3", "Blocks");
block("blockquote", "A quotation, set apart.");
const code = block("code", "const editor = createCalloutEditor({ peer: \"a\" });");
block("paragraph", "Hidden until opened.", block("details", "A details block"));
const warn = block("callout", "Careful");
block("paragraph", "A callout with a paragraph inside it.", warn);
// FINDING: the table's builder and its cell key format (`tableIsland`, `cellKey`) are not public,
// so the island is built by hand: rows and columns are slots of paragraph markers, a cell is the
// slot keyed `peer:counter|peer:counter`.
const rows = [id(), id()], cols = [id(), id()];
const axis = (ids: PositionId[]) => doc(...ids.map((at) => marker(at, "paragraph")));
const key = (r: PositionId, c: PositionId) => `${r.peer}:${r.counter}|${c.peer}:${c.counter}`;
const CELLS = [["A table", "of two columns"], ["and two", "rows"]];
block("paragraph");
runs.push(island(id(), "table", {}, {
  rows: axis(rows), columns: axis(cols),
  ...Object.fromEntries(rows.flatMap((r, i) => cols.map((c, j) => [key(r, c), para(CELLS[i]![j]!)]))),
}));
// FINDING: the figure draws an image only from `assets/<sha256>.png|jpg|gif|webp`, so a `data:`
// image cannot be shown; its media slot holds text instead.
block("paragraph");
runs.push(island(id(), "figure", {}, { media: para("(media)"), caption: para("A figure and its caption") }));
block("paragraph", "The end.");

// FINDING: marks and block attributes cannot be put on a starting document (a run's own attrs are
// not read), so a throwaway editor applies them with commands and hands its document on.
type Step = [selection: NonNullable<Edit["selection"]>, command: Command];
const word = (w: string, command: Command): Step => {
  const at = MARKS.indexOf(w);
  return [{ anchor: { block: marks, offset: at }, focus: { block: marks, offset: at + w.length } }, command];
};
const caret = (block: PositionId, command: Command): Step => [{ anchor: { block, offset: 0 } }, command];
const steps: Step[] = [
  word("Bold", toggleMark(defaultMarks.bold)),
  word("italic", toggleMark(defaultMarks.italic)),
  word("underline", toggleMark(defaultMarks.underline)),
  word("strikethrough", toggleMark(defaultMarks.strikethrough)),
  word("code", toggleMark(defaultMarks.code)),
  word("a link", setMark(defaultMarks.link, "https://example.com")),
  word("a highlight", toggleHighlight()),
  [{ anchor: { block: done, offset: 0 }, focus: { block: open, offset: 0 } }, toggleTodoList],
  caret(done, setAttr(defaultBlocks["list-item"], "checked", true)),
  caret(code, setAttr(defaultBlocks.code, "lang", "ts")),
  caret(warn, setAttr(calloutDef, "tone", "warn")),
];
const scratch = document.body.appendChild(document.createElement("div"));
const seed = createCalloutEditor({ peer: "seed", doc: doc(...runs) }).mount(scratch);
seed.selectAll();
for (const [selection, command] of steps) { seed.run(() => ({ selection })); seed.run(command); }
const start = seed.doc;
seed.destroy();
scratch.remove();

// --- Two editors. Each sends its commits to the other; a side that is offline holds both what
// it sends and what it is sent until it is back.
const sides = (["a", "b"] as const).map((peer) => {
  const el = document.getElementById(peer)!;
  const editor = createCalloutEditor({ peer, doc: start }).mount(el.querySelector<HTMLElement>(".editor")!);
  return { el, editor, online: true, inbox: [] as Txn[] };
});
const [a, b] = sides as [typeof sides[0], typeof sides[0]];
const html = (editor: Editor) => toHtml(editor.doc, { schema: editor.schema, views });
const sync = document.getElementById("sync")!;
const deliver = (): void => {
  if (a.online && b.online) for (const side of sides) if (side.inbox.length > 0) side.editor.applyExternal(side.inbox.splice(0));
  const same = outline(a.editor) === outline(b.editor) && html(a.editor) === html(b.editor);
  sync.textContent = same ? "in sync" : "differs";
  sync.dataset["same"] = String(same);
};
for (const [from, to] of [[a, b], [b, a]] as const) from.editor.onCommit((txn) => { to.inbox.push(txn); deliver(); });

// --- One toolbar description; `on` reads the button's state off the editor's selection.
// FINDING: `activeMarks()` reports neither the host's marks nor the blocks around the caret, so
// every state is read with a command that looks at the editor state and changes nothing.
const peek = (editor: Editor): EditorState | undefined => {
  let state: EditorState | undefined;
  editor.run((s) => { state = s; return null; });
  return state;
};
const startBlock = (s: EditorState) => s.selection.kind === "range" ? s.selection.start.block : s.selection.block;
const within = (type: string) => (s: EditorState): boolean => {
  for (let at: BlockHandle | undefined = startBlock(s); at !== undefined; at = at.parent) if (at.type === type) return true;
  return false;
};
const is = (type: string) => (s: EditorState) => startBlock(s).type === type;
const tools: [label: string, act: (editor: Editor) => unknown, on?: (s: EditorState) => boolean][] = [
  ["B", (e) => e.bold(), (s) => markAt(s, defaultMarks.bold)],
  ["I", (e) => e.italic(), (s) => markAt(s, defaultMarks.italic)],
  ["U", (e) => e.underline(), (s) => markAt(s, defaultMarks.underline)],
  ["S", (e) => e.strikethrough(), (s) => markAt(s, defaultMarks.strikethrough)],
  ["code", (e) => e.code(), (s) => markAt(s, defaultMarks.code)],
  ["link", (e) => e.run(promptLink()), (s) => markAt(s, defaultMarks.link) !== undefined],
  ["highlight", (e) => e.run(toggleHighlight()), (s) => markAt(s, highlightDef) !== undefined],
  ["text", (e) => e.setBlockType("paragraph"), is("paragraph")],
  ["H1", (e) => e.setBlockType("heading"), is("heading")],
  ["H2", (e) => e.setBlockType("heading-2"), is("heading-2")],
  ["list", (e) => e.toggleList(), (s) => is("list-item")(s) && startBlock(s).attrs["checked"] === undefined],
  ["todo", (e) => e.todoList(), (s) => startBlock(s).attrs["checked"] !== undefined],
  ["details", (e) => e.details(), within("details")],
  ["callout", (e) => e.run(toggleCallout), within("callout")],
  ["undo", (e) => e.undo()],
  ["redo", (e) => e.redo()],
];
const refreshers = sides.map((side) => {
  const buttons = tools.map(([label, act, on]) => {
    const button = side.el.querySelector(".toolbar")!.appendChild(document.createElement("button"));
    button.type = "button";
    button.textContent = label;
    button.addEventListener("mousedown", (e) => e.preventDefault());
    button.addEventListener("click", () => act(side.editor));
    return { button, on };
  });
  const online = side.el.querySelector<HTMLInputElement>(".online")!;
  online.addEventListener("change", () => { side.online = online.checked; deliver(); });
  return () => {
    const state = peek(side.editor);
    for (const { button, on } of buttons) if (on) button.setAttribute("aria-pressed", String(state !== undefined && on(state)));
  };
});
const refresh = () => { for (const r of refreshers) r(); };
document.addEventListener("selectionchange", refresh);

// --- The first editor's document as output.
const out = document.getElementById("out")!;
const tabs: Record<string, () => string> = {
  "HTML source": () => html(a.editor),
  Markdown: () => {
    const skips: string[] = [];
    try {
      const md = toMarkdown(a.editor.doc, { schema: a.editor.schema, writers: [calloutMd, highlightMd], onSkip: (s) => { skips.push(`${s.code}: ${s.detail}`); } });
      return skips.length === 0 ? md : `${md}\n--- skipped ---\n${skips.join("\n")}`;
    } catch (e) {
      return `toMarkdown threw: ${e instanceof Error ? e.message : String(e)}`;
    }
  },
  Outline: () => outline(a.editor),
};
let tab = "HTML";
const show = (): void => {
  if (tab === "HTML") { out.innerHTML = html(a.editor); return; }
  const pre = document.createElement("pre");
  pre.textContent = tabs[tab]!();
  out.replaceChildren(pre);
};
for (const button of document.querySelectorAll<HTMLButtonElement>("#tabs button")) {
  button.addEventListener("click", () => {
    tab = button.textContent!;
    for (const other of document.querySelectorAll("#tabs button")) other.setAttribute("aria-pressed", String(other === button));
    show();
  });
}
a.editor.subscribe(show);
for (const side of sides) side.editor.subscribe(refresh);
show();
deliver();

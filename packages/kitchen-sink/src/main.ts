// Zettel kitchen sink: one document in two editors kept in step through a relay, a toolbar
// for each, and the first editor's document as HTML, Markdown and an outline. Public surface only.
import {
  attrsOf, fromHtml, landPaste, markAt, toggleMark, toHtml,
  type BlockHandle, type Editor, type EditorState, type Vocabulary,
} from "@zettel/editor";
import { connect, createPresence, isPresenceMessage, mountPresenceOverlay } from "@zettel/sync";
import { createRelay } from "@zettel/sync/testing";
import { doc, island, marker, outline, pid, text } from "@zettel/editor/testing";
import {
  blocks as defaultBlocks, kit, marks as defaultMarks, promptLink, setBlockType, todoSiblings, toggleList, toggleTodoList, toMarkdown, wrapInDetails,
} from "@zettel/kit";
import { table as tableView } from "@zettel/island-table";
import { figure } from "@zettel/island-figure";
import { callout, calloutMd, createCalloutEditor, highlight, highlightDef, highlightMd, toggleCallout, toggleHighlight } from "@zettel/outsider-probe";

// The kit, the two islands, and the probe's callout and highlight.
// FINDING: the probe does not export the views `createCalloutEditor` draws with, and an editor
// does not say which views it has, so `toHtml` is handed the same list again.
const views = [...kit.views, tableView, figure, callout, highlight];
const vocabulary: Vocabulary = { ...kit, views };

// --- The starting document, read as a paste of this HTML reads it.
// FINDING: no view reads a mention from HTML, so the page has none.
const start = fromHtml([
  "<h1>Zettel kitchen sink</h1>",
  "<p>Two editors, one document. Take one offline, edit both, then bring it back.</p>",
  "<h2>Marks</h2>",
  '<p><strong>Bold</strong>, <em>italic</em>, <u>underline</u>, <s>strikethrough</s>, <code>code</code>, <a href="https://example.com">a link</a> and <mark>a highlight</mark>.</p>',
  "<h3>Lists</h3>",
  "<ul><li><p>A bullet</p><ul><li><p>A nested bullet</p></li></ul></li><li><p>Another bullet</p></li></ul>",
  "<ol><li><p>First</p></li><li><p>Second</p></li></ol>",
  '<ul><li><input type="checkbox" checked><p>Write the page</p></li><li><input type="checkbox"><p>Ship it</p></li></ul>',
  "<h3>Blocks</h3>",
  "<blockquote>A quotation, set apart.</blockquote>",
  '<pre><code class="language-ts">const editor = createCalloutEditor({ peer: "a" });</code></pre>',
  "<details><summary>A details block</summary><p>Hidden until opened.</p></details>",
  '<aside class="callout" data-tone="warn">Careful<p>A callout with a paragraph inside it.</p></aside>',
  "<table><tr><td>A table</td><td>of two columns</td></tr><tr><td>and two</td><td>rows</td></tr></table>",
].join(""), vocabulary);

// --- Two editors, kept in step through a relay in this page. A side that is offline is
// disconnected from the relay; its link keeps what it sends until it reconnects.
const sides = (["a", "b"] as const).map((peer) => {
  const el = document.getElementById(peer)!;
  const editor = createCalloutEditor({ peer, doc: start, views }).mount(el.querySelector<HTMLElement>(".editor")!);
  return { el, editor };
});
const [a, b] = sides as [typeof sides[0], typeof sides[0]];

// The figure has no image, so its read-only media slot (holding text) is drawn; HTML has no way to
// say that slot, so it is pasted after the table from runs, with the last paragraph, and handed to
// both editors as a peer's change, so it is no one's undo step.
const para = (peer: string, s: string) => doc(marker(pid(peer, 1), "paragraph"), text(pid(peer, 2), s));
const table = [...start.store.runs()].flatMap((r) => r.kind === "marker" && !r.deleted ? [r.id] : []).at(-1)!;
a.editor.select({ anchor: { block: table, offset: 1 } });
const { ops } = landPaste(a.editor.state!, true, (alloc) => ({ marks: [], content: [
  marker(alloc.alloc(1)[0]!, "paragraph"),
  island(alloc.alloc(1)[0]!, "figure", {}, { media: para("media", "(media)"), caption: para("caption", "A figure and its caption") }),
  marker(alloc.alloc(1)[0]!, "paragraph"), text(alloc.alloc(8)[0]!, "The end."),
] }), todoSiblings(a.editor.state!))!;
for (const side of sides) side.editor.applyExternal({ ops: ops!, meta: { origin: "seed", peer: "a" } });
window.getSelection()!.removeAllRanges();

const html = (editor: Editor) => toHtml(editor.doc, vocabulary);
const sync = document.getElementById("sync")!;
const compare = (): void => {
  const same = outline(a.editor) === outline(b.editor) && html(a.editor) === html(b.editor);
  sync.textContent = same ? "in sync" : "differs";
  sync.dataset["same"] = String(same);
};
const peerMeta = {
  a: { name: "Alice", color: "#e11d48", cls: "z-remote-selection-a" },
  b: { name: "Bob", color: "#2563eb", cls: "z-remote-selection-b" },
} as const;

const relay = createRelay();
const online = sides.map((side, idx) => {
  const peer = idx === 0 ? "a" : "b";
  let isOnline = true;
  let connection = relay.connect((message) => {
    if (isPresenceMessage(message)) presence.receive(message);
    else link.receive(message);
  });
  const send = (message: string): void => { if (isOnline) connection.receive(message); };
  const link = connect(side.editor, { send });
  const presence = createPresence(side.editor, {
    user: peerMeta[peer],
    send,
    selectionClass: (p) => p.user.cls,
  });
  mountPresenceOverlay(presence, side.el.querySelector<HTMLElement>(".editor-wrap")!);
  side.editor.subscribe(compare);
  return (on: boolean): void => {
    isOnline = on;
    connection.close();
    if (on) {
      connection = relay.connect((message) => {
        if (isPresenceMessage(message)) presence.receive(message);
        else link.receive(message);
      });
      link.reconnect(send);
      presence.broadcast();
    }
  };
});

// --- One toolbar description; `on` reads the button's state off the editor's state.
const startBlock = (s: EditorState) => s.selection.kind === "range" ? s.selection.start.block : s.selection.block;
const within = (type: string) => (s: EditorState): boolean => {
  for (let at: BlockHandle | undefined = startBlock(s); at !== undefined; at = at.parent) if (at.type === type) return true;
  return false;
};
const is = (type: string) => (s: EditorState) => startBlock(s).type === type;
const tools: [label: string, act: (editor: Editor) => unknown, on?: (s: EditorState) => boolean][] = [
  ["B", (e) => e.run(toggleMark(defaultMarks.bold)), (s) => markAt(s, defaultMarks.bold)],
  ["I", (e) => e.run(toggleMark(defaultMarks.italic)), (s) => markAt(s, defaultMarks.italic)],
  ["U", (e) => e.run(toggleMark(defaultMarks.underline)), (s) => markAt(s, defaultMarks.underline)],
  ["S", (e) => e.run(toggleMark(defaultMarks.strikethrough)), (s) => markAt(s, defaultMarks.strikethrough)],
  ["code", (e) => e.run(toggleMark(defaultMarks.code)), (s) => markAt(s, defaultMarks.code)],
  ["link", (e) => e.run(promptLink()), (s) => markAt(s, defaultMarks.link) !== undefined],
  ["highlight", (e) => e.run(toggleHighlight()), (s) => markAt(s, highlightDef) !== undefined],
  ["text", (e) => e.run(setBlockType(defaultBlocks.paragraph)), is("paragraph")],
  ["H1", (e) => e.run(setBlockType(defaultBlocks.heading)), is("heading")],
  ["H2", (e) => e.run(setBlockType(defaultBlocks["heading-2"])), is("heading-2")],
  ["list", (e) => e.run(toggleList), (s) => is("list-item")(s) && attrsOf(startBlock(s), defaultBlocks["list-item"])?.checked === undefined],
  ["todo", (e) => e.run(toggleTodoList), (s) => attrsOf(startBlock(s), defaultBlocks["list-item"])?.checked !== undefined],
  ["details", (e) => e.run(wrapInDetails), within("details")],
  ["callout", (e) => e.run(toggleCallout), within("callout")],
  ["undo", (e) => e.undo()],
  ["redo", (e) => e.redo()],
];
const refreshers = sides.map((side, i) => {
  const buttons = tools.map(([label, act, on]) => {
    const button = side.el.querySelector(".toolbar")!.appendChild(document.createElement("button"));
    button.type = "button";
    button.textContent = label;
    button.addEventListener("mousedown", (e) => e.preventDefault());
    button.addEventListener("click", () => act(side.editor));
    return { button, on };
  });
  const toggle = side.el.querySelector<HTMLInputElement>(".online")!;
  toggle.addEventListener("change", () => { online[i]!(toggle.checked); compare(); });
  return () => {
    const state = side.editor.state;
    for (const { button, on } of buttons) if (on) button.setAttribute("aria-pressed", String(state !== undefined && on(state)));
  };
});
const refresh = () => { for (const r of refreshers) r(); };
for (const side of sides) side.editor.onSelectionChange(refresh);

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
compare();

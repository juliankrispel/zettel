# Zettel

[zettel.software](https://zettel.software) · [Playground](https://zettel.software/playground/) · [Docs](https://zettel.software/docs/) · [GitHub](https://github.com/juliankrispel/zettel)

Zettel is a zero-dependency TypeScript CRDT framework for building rich-text editors for the browser and headless runtimes. It is not a single opinionated editor: it gives you a collaborative document model, a model-authoritative contenteditable surface, and plain-data commands, while you decide what the document may hold and how it is drawn.

```sh
npm install @zettel/editor @zettel/kit
# Optional packages:
npm install @zettel/sync @zettel/react @zettel/island-table @zettel/island-figure @zettel/review
```

Every position in the document has an id, and changes are transactions over those ids. Two editors that send each other their transactions end at the same document, with no server deciding the order: randomised tests in `packages/fuzz` apply pairs of concurrent transactions in both orders and check that both orders give the same document, byte for byte once serialised, for text, marks, block changes and tables.

The blocks, marks and islands a document can hold are declared as data, in a vocabulary the editor is given: its text block, its views (each carrying its definition) and any definitions drawn by no view. The editor's schema is derived from it. The kit's vocabulary, `@zettel/kit`, is built with the same `defineBlock` and `defineMark` you use, and you can extend it or pass your own. Your blocks and marks live in your own package: `packages/outsider-probe` adds a callout block and a highlight mark, and its definitions, views, keys and writers import only `@zettel/editor` and `@zettel/kit`.

On its own, `createEditor()` edits plain text: one block type, `text`, no marks, and no keys beyond typing, Enter, deleting and undo. `createEditor(kit)` draws paragraphs, three levels of heading, bullet, numbered and task lists, quotes, code blocks, details, bold, italic, underline, strikethrough, inline code and links. It turns Markdown typed at the start of a block into blocks, pastes HTML, Markdown and plain text, and the kit writes the document as Markdown. The table and figure islands are their own packages, `@zettel/island-table` and `@zettel/island-figure`, whose views you list beside the kit's.

## Start

The smallest editor reads a starting document from Markdown with the kit's `fromMarkdown`, makes an editor on it with `createEditor(kit)`, and draws it into an element with `mount`, which makes the element editable. The document as it is now is `editor.doc`; `toHtml`, given the same vocabulary, and the kit's `toMarkdown` write it out. In the example package, `src/readme/start.ts`:

<!-- source: packages/outsider-probe/src/readme/start.ts -->
```ts
import { createEditor, toHtml, type Editor } from "@zettel/editor";
import { fromMarkdown, kit, toMarkdown } from "@zettel/kit";

// An editor in `el` with the kit's blocks, marks and keys, starting from a document read from Markdown.
export const start = (el: HTMLElement): Editor =>
  createEditor({ ...kit, doc: fromMarkdown("# Notes\n\nSome **bold** text.") }).mount(el);

// The document out, as HTML and as Markdown.
export const save = (editor: Editor): { html: string; markdown: string } => ({
  html: toHtml(editor.doc, kit),
  markdown: toMarkdown(editor.doc),
});
```

The editor works headlessly right away (`type`, `run`, `select`, `undo`, `redo`, and `@zettel/sync`'s `connect` all run without a DOM) and attaches a live surface when you call `mount(el)`. Give a mounted element `white-space: pre-wrap`: without it, the browser collapses a space at the end of a block, and the next character typed lands before the space. The HTML `toHtml` writes is not sanitised: it is what the views draw, and a view that writes document data into attributes or elements is responsible for it.

## Add your own block and mark

This section follows `packages/outsider-probe`, an example host package, file by file from its `src/`. It adds a callout, an `<aside>` with a tone of `info` or `warn` that holds paragraphs and lists, and a highlight, a mark with a colour.

### Declare them

A block is declared with its name, the blocks it may contain, its attributes with their types, and whether it `stays` around the blocks it holds when a delete takes its own line, by `defineBlock`. A mark is declared with whether text typed at its edge gets it (`expands`) and the type of its value, if it has one, by `defineMark`. Both return plain frozen data. The kit's own are its `blocks` and `marks`. In `definitions.ts`:

<!-- source: packages/outsider-probe/src/definitions.ts -->
```ts
import { defineBlock, defineMark } from "@zettel/editor";
import { blocks } from "@zettel/kit";

export const calloutDef = defineBlock("callout", {
  contains: [blocks.paragraph.name, blocks.list.name, blocks["ordered-list"].name],
  attrs: { tone: ["info", "warn"] },
  stays: true,
});

export const highlightDef = defineMark("highlight", { expands: true, value: "string" });
```

### Draw them

How a definition is drawn, and read back from HTML, is its view: `view(definition, draw, { fromHtml })`. A block's `draw` gets the block's attributes and a `ctx`, and returns an element; Zettel puts the block's text and child blocks after anything the view put inside it. `ctx.editable` is false when the block is drawn as output, by `toHtml`, so controls go only into the editor. `ctx.setAttr` changes one attribute as one undoable change. A mark's `draw` gets the mark's value and returns an empty element, which Zettel fills with the marked text. `fromHtml` reads pasted HTML: it returns the attributes, or the mark's value, for an element that is this block or mark, and null for any other. In `views.ts`:

<!-- source: packages/outsider-probe/src/views.ts -->
```ts
import { view } from "@zettel/editor";
import { calloutDef, highlightDef } from "./definitions.js";

export type Tone = "info" | "warn";

// `<aside class="callout" data-tone=…>` with a button that flips the tone, drawn only in an editor. The block's own text
// and its child blocks are put after the button by Zettel; naming the aside as the text's place keeps that text a line of
// its own, even when it is empty and blocks follow, so the caret can go there.
export const callout = view(calloutDef, (attrs, ctx) => {
  const tone: Tone = attrs.tone ?? "info";
  const aside = document.createElement("aside");
  aside.className = "callout";
  aside.dataset["tone"] = tone;
  if (!ctx.editable) return aside;
  ctx.text(aside);
  const flip = document.createElement("button");
  flip.type = "button";
  flip.className = "callout-tone";
  flip.textContent = tone;
  flip.addEventListener("click", () => ctx.setAttr("tone", tone === "info" ? "warn" : "info"));
  aside.append(flip);
  return aside;
}, {
  fromHtml: (el) => el.tagName === "ASIDE" && el.classList.contains("callout") ? { tone: el.dataset["tone"] } : null,
});

// `<mark data-color=…>`; a pasted `<mark>` without a colour reads as yellow.
export const highlight = view(highlightDef, (color) => {
  const mark = document.createElement("mark");
  mark.dataset["color"] = color;
  return mark;
}, {
  fromHtml: (el) => el.tagName === "MARK" ? el.dataset["color"] || "yellow" : null,
});
```

### Bind keys

A command is a function of the editor's state. It returns an `Edit`, the operations to apply as one undo step and where the selection goes after them, to claim the key, or null to pass the key to the next command. `keymap` binds key names to lists of commands; `Mod` is Cmd or Ctrl, either one on every platform. `state.selection` is a cursor, a range or a selected island, and its blocks carry their `type`, `attrs`, `text`, `parent` and `children`; `attrsOf(block, def)` reads a block's attributes typed by its definition, and works on `project`'s nodes too. `setAttr`, `toggleMark` and `setMark` make commands, as does the kit's `setBlockType`, and `markAt` reads a mark at the selection. `retype` does not check nesting: a list item it turns into a block a list cannot hold, such as a heading, is drawn after its list, below the items that followed it, and a list it was alone in is left empty; `setBlockType` takes the item out of its list. In `keys.ts`:

<!-- source: packages/outsider-probe/src/keys.ts -->
```ts
import { attrsOf, keymap, markAt, setAttr, setMark, toggleMark, atBlockStart, type BlockHandle, type Command, type EditorState, type Keymap } from "@zettel/editor";
import { setBlockType } from "@zettel/kit";
import { calloutDef, highlightDef } from "./definitions.js";

const isCallout = (block: BlockHandle | undefined): boolean => block?.type === calloutDef.name;

// The schema's text block definition, without naming "paragraph". `schema.block()` answers
// `BlockDef | undefined`; the text block always exists, but the type cannot say so, hence the `!`.
const textBlock = (state: EditorState) => state.schema.block(state.schema.textBlock)!;

const startBlock = (state: EditorState): BlockHandle =>
  state.selection.kind === "range" ? state.selection.start.block : state.selection.block;

// Mod-Shift-c: the block at the selection becomes a callout, or a callout becomes the text block.
export const toggleCallout: Command = (state) =>
  isCallout(startBlock(state)) ? setBlockType(textBlock(state))(state) : setBlockType(calloutDef)(state);

// Backspace at the start of an empty callout with nothing inside: it becomes the text block.
export const unwrapEmptyCallout: Command = (state) => {
  const s = state.selection;
  if (s.kind !== "cursor" || !atBlockStart(s) || !isCallout(s.block) || !s.block.isEmpty || s.block.children.length > 0) return null;
  return setBlockType(textBlock(state))(state);
};

// Mod-Shift-h: highlights the selected range, or removes the highlight when all of it has one.
export const toggleHighlight = (color = "yellow"): Command => (state) =>
  markAt(state, highlightDef) === undefined ? toggleMark(highlightDef, color)(state) : setMark(highlightDef, null)(state);

// Mod-Shift-w: flips the tone of the callout the selection is in.
export const flipTone: Command = (state) => {
  const start = startBlock(state);
  const callout = isCallout(start) ? start : start.parent;
  const tone = callout === undefined ? undefined : attrsOf(callout, calloutDef)?.tone;
  return setAttr(calloutDef, "tone", tone === "warn" ? "info" : "warn")(state);
};

export const calloutKeys: Keymap = keymap({
  "Mod-Shift-c": [toggleCallout],
  "Mod-Shift-h": [toggleHighlight()],
  "Mod-Shift-w": [flipTone],
  Backspace: [unwrapEmptyCallout],
});
```

### Add a typing rule

A key name can also be `text:` and the text about to be typed. This rule claims a space typed after `!!!` at the start of a top-level paragraph: it turns the block into a callout and deletes the `!!!` in one edit, and the space is not typed. `deleteText` makes the edit that deletes part of a block's text, with the caret where the text was. `combine` joins edits made from the same `state` into one undo step: their operations in order, null if any of them is null, and the selection of the last one that names one. In `typing.ts`:

<!-- source: packages/outsider-probe/src/typing.ts -->
```ts
import { combine, deleteText, keymap, type Command, type Keymap } from "@zettel/editor";
import { setBlockType } from "@zettel/kit";
import { calloutDef } from "./definitions.js";

const TRIGGER = "!!!";

// "!!!" then a space at the start of a top-level text block: the block becomes a callout and the
// "!!!" goes, in one undo step, with the caret where the "!!!" was.
export const calloutTyping: Command = (state) => {
  const s = state.selection;
  if (s.kind !== "cursor" || s.block.parent !== undefined || s.block.type !== state.schema.textBlock) return null;
  if (s.block.text.slice(0, s.offset) !== TRIGGER) return null;
  return combine(setBlockType(calloutDef)(state), deleteText(state, s.block, 0, TRIGGER.length));
};

export const calloutTypingKeys: Keymap = keymap({ "text: ": [calloutTyping] });
```

### Write them as Markdown

How a block or a mark is spelled in Markdown is its writer, made by the kit's `markdownWriter`. A block writer gets the block's attributes and its body, already written; a mark writer returns the delimiters to put around the marked text. In `markdown.ts`:

<!-- source: packages/outsider-probe/src/markdown.ts -->
```ts
import { markdownWriter } from "@zettel/kit";
import { calloutDef, highlightDef } from "./definitions.js";

// A callout as a GitHub-style alert; a highlight between `==`.
export const calloutMd = markdownWriter(calloutDef, (attrs, body) =>
  `> [!${attrs.tone ?? "info"}]\n` + body.split("\n").map((l) => (l === "" ? ">" : `> ${l}`)).join("\n"));
export const highlightMd = markdownWriter(highlightDef, () => ["==", "=="]);
```

### Put it together

The package's `index.ts` exports all of it and an editor that uses it. The editor's schema is the definitions of the views you pass, with the text block and any `definitions`, so spread `kit.views` to keep the kit's blocks and marks. The keys you pass replace the kit's in the same way, so list `kit.keys` after your own. `EditorOptions` is the type of what `createEditor` takes.

<!-- source: packages/outsider-probe/src/index.ts -->
```ts
import { createEditor, type Editor, type EditorOptions } from "@zettel/editor";
import { kit } from "@zettel/kit";
import { callout, highlight } from "./views.js";
import { calloutKeys } from "./keys.js";
import { calloutTypingKeys } from "./typing.js";

export { calloutDef, highlightDef } from "./definitions.js";
export { callout, highlight } from "./views.js";
export { calloutMd, highlightMd } from "./markdown.js";
export { calloutKeys, toggleCallout, unwrapEmptyCallout, toggleHighlight, flipTone } from "./keys.js";
export { calloutTyping, calloutTypingKeys } from "./typing.js";

// The kit's editor with the callout and highlight added: the views extend the kit's (the schema is
// derived from them), and the keys go before the kit's, which `keys` otherwise replaces.
export const createCalloutEditor = (opts: EditorOptions = {}): Editor => createEditor({
  ...kit,
  views: [...kit.views, callout, highlight],
  keys: [calloutKeys, calloutTypingKeys, ...kit.keys],
  ...opts,
});
```

To write such an editor's document out, pass `toHtml` the same vocabulary, and `toMarkdown` the writers with the editor's schema. In `src/readme/out.ts`:

<!-- source: packages/outsider-probe/src/readme/out.ts -->
```ts
import { toHtml, type Editor } from "@zettel/editor";
import { kit, toMarkdown } from "@zettel/kit";
import { callout, calloutMd, highlight, highlightMd } from "../index.js";

// The document of an editor made by `createCalloutEditor`, out. HTML is drawn by the same views
// the editor draws with; Markdown spells the callout and the highlight with their writers.
export const save = (editor: Editor): { html: string; markdown: string } => ({
  html: toHtml(editor.doc, { ...kit, views: [...kit.views, callout, highlight] }),
  markdown: toMarkdown(editor.doc, { schema: editor.schema, writers: [calloutMd, highlightMd] }),
});
```

The kit's Enter and Backspace already act in a block of yours. Enter at the end of a block that may hold paragraphs, like the callout, puts an empty paragraph inside it, and Enter in its middle moves the rest of its text into a paragraph inside it; in a block that holds no blocks, that paragraph goes after it. In a block declared `multiline`, Enter and Shift-Enter add a line, and on its empty last line `leaveMultiline` deletes that line and puts a paragraph after the block; without the kit's keys they only add a line. Backspace at the start of a block joins its text onto the block before. To do otherwise, bind your own commands before `kit.keys`. `packages/kit/src/host-block-keys.test.ts` shows each case.

What the kit's blocks may contain, as `schemaOf(kit)` reads it; `packages/kit/src/readme-contains.test.ts` keeps this table true. No kit block lists a block of yours by name, so with the kit's blocks yours sit at the top level, or inside one of your own; a block of yours whose `group` is a kit block's name also goes wherever that block may:

<!-- kit-contains -->
| Block | May contain |
|---|---|
| the top level | `paragraph`, `heading`, `heading-2`, `heading-3`, `blockquote`, `list`, `ordered-list`, `code`, `details` |
| `paragraph` | nothing |
| `heading` | nothing |
| `heading-2` | nothing |
| `heading-3` | nothing |
| `list-item` | `paragraph`, `heading`, `heading-2`, `heading-3`, `list`, `ordered-list`, `code` |
| `blockquote` | `paragraph`, `heading`, `heading-2`, `heading-3`, `list`, `ordered-list` |
| `list` | `list-item` |
| `ordered-list` | `list-item` |
| `code` | nothing |
| `details` | `paragraph`, `heading`, `heading-2`, `heading-3`, `blockquote`, `list`, `ordered-list`, `code`, `details` |

Proposed edits and mentions are not in the kit: `@zettel/review` holds them. Its `suggest-insert` and `suggest-delete` are marks whose value is the proposal's thread handle, drawn as `<ins class="zsuggest" data-z-suggestion="…">` and `<del class="zsuggest" data-z-suggestion="…">`; its `in-reply-to` is read, not drawn; its `mention` is an inline object naming a `seat`, drawn as `<span class="mention" data-seat="…" title="…">@…</span>`. List them beside the kit's: `createEditor({ ...kit, views: [...kit.views, ...review.views], definitions: [...review.definitions] })`. The kit's `toMarkdown` writes a proposal's text like any other unless it is given `writers: [...review.markdown]`, which leaves out the text a proposal adds; a mark writer that returns `null` writes nothing for the text it marks.

### Testing your extension

`@zettel/editor/testing` has what a test needs, in a DOM such as jsdom's. `press(el, key)` sends a key the way a browser does: a `keydown`, then, unless a command claimed it, the `beforeinput` Enter, Shift-Enter, Backspace or Delete makes. Keys are written as `keymap` writes them. Await each `press`: a key sent in the same tick as one a command claimed is dropped. `outline(editor)` is the document as text, a line per block. To put the caret in a block, read its `id` from `project(editor.doc, undefined, { schema: editor.schema }).children`, the top-level blocks as the editor reads them, and pass it to `editor.select` (a container the reading supplies is a `"shadow"` and has none). There is no shorter public way: `editor.state` needs a selection already. `doc`, `marker`, `text` and `pid` build a starting document by hand. In `src/readme/testing.test.ts`:

<!-- source: packages/outsider-probe/src/readme/testing.test.ts#test -->
```ts
import { afterEach, expect, test } from "vitest";
import { project, type Editor } from "@zettel/editor";
import { outline, press } from "@zettel/editor/testing";
import { fromMarkdown } from "@zettel/kit";
import { createCalloutEditor } from "../index.js";

let editor: Editor | undefined;
afterEach(() => editor?.destroy());

test("Mod-Shift-c makes a callout, and Enter at its end a paragraph inside it", async () => {
  const el = document.body.appendChild(document.createElement("div"));
  editor = createCalloutEditor({ doc: fromMarkdown("Careful now") }).mount(el);

  // The top-level blocks, each with its `id`, to put the caret in one.
  const [first] = project(editor.doc, undefined, { schema: editor.schema }).children;
  if (first?.kind !== "block") throw new Error("no first block");
  editor.select({ anchor: { block: first.id, offset: "Careful now".length } });

  await press(el, "Mod-Shift-c");
  await press(el, "Enter");
  expect(outline(editor)).toBe('callout "Careful now"\n  paragraph');
});
```

## A toolbar

A button applies a command at the live selection with `editor.run(command)`, which returns whether the command claimed it. The state a command would be handed now is `editor.state`, undefined when the editor has no selection; read it on `selectionchange` to show which buttons are on. `markAt(state, mark)` reads a mark at the selection: for a mark without a value, whether all of a range has it (at a caret, whether the next typed text gets it); for a mark with a value, the value all of the range has. Cancel `mousedown` on the buttons so that pressing one does not move the selection out of the editor. In `src/readme/toolbar.ts`:

<!-- source: packages/outsider-probe/src/readme/toolbar.ts -->
```ts
import { markAt, toggleMark, type Command, type Editor, type EditorState } from "@zettel/editor";
import { marks } from "@zettel/kit";
import { highlightDef } from "../definitions.js";

// Each tool: its label, the command it runs, and whether it shows as on at a selection.
const tools: [label: string, command: Command, on: (state: EditorState) => boolean][] = [
  ["Bold", toggleMark(marks.bold), (s) => markAt(s, marks.bold)],
  ["Highlight", toggleMark(highlightDef, "yellow"), (s) => markAt(s, highlightDef) !== undefined],
];

// Adds a button per tool to `into`. Returns what stops it following the selection.
export const toolbar = (editor: Editor, into: HTMLElement): (() => void) => {
  const buttons = tools.map(([label, command, on]) => {
    const button = into.appendChild(document.createElement("button"));
    button.type = "button";
    button.textContent = label;
    // Without this, pressing the button takes the selection out of the editor.
    button.addEventListener("mousedown", (e) => e.preventDefault());
    button.addEventListener("click", () => { editor.run(command); refresh(); });
    return { button, on };
  });
  const refresh = (): void => {
    const state = editor.state;
    for (const { button, on } of buttons) button.setAttribute("aria-pressed", String(state !== undefined && on(state)));
  };
  document.addEventListener("selectionchange", refresh);
  return () => document.removeEventListener("selectionchange", refresh);
};
```

The kit's vocabulary is edited the same way, with its `marks`, `blocks` and commands: `editor.run(toggleMark(marks.bold))`, `editor.run(setMark(marks.link, url))` (null removes the link; at a caret inside a link it changes that whole link, which is what the kit's Mod-k does), `editor.run(toggleList)`, `editor.run(toggleTodoList)`, `editor.run(wrapInDetails)` and `editor.run(setBlockType(blocks.heading))`. A command does nothing for a mark or block the editor's schema does not declare. The editor also has `undo()` and `redo()`.

## Two editors on one document

Every local change is committed as a transaction, and `onCommit` hands you each one. Another editor's transaction is applied with `applyExternal`, which does not hand it to this editor's `onCommit` listeners and does not add it to this editor's undo history. It applies transactions in the order given, so deliver each one after every transaction it was made on top of. Each editor has its own `peer` name, a random one when you pass none. Every editor session needs a peer name no other session has used, a reload of the same page included, because the ids an editor makes are its peer name and a counter. To attribute changes to a user, name each session after both and map the name back for display, as ``peer: `${user}/${crypto.randomUUID()}` ``. In `src/readme/two-editors.ts`:

<!-- source: packages/outsider-probe/src/readme/two-editors.ts -->
```ts
import { createEditor, type Editor } from "@zettel/editor";
import { fromMarkdown, kit } from "@zettel/kit";

// Two editors on one document: each applies what the other commits.
export const pair = (left: HTMLElement, right: HTMLElement): [Editor, Editor] => {
  const doc = fromMarkdown("One document.");
  const a = createEditor({ ...kit, peer: "a", doc }).mount(left);
  const b = createEditor({ ...kit, peer: "b", doc }).mount(right);
  a.onCommit((txn) => b.applyExternal(txn));
  b.onCommit((txn) => a.applyExternal(txn));
  return [a, b];
};
```

`serialize(doc)` writes a document as one canonical JSON string and `deserialize` reads it back; `encodeTransaction(txn)` and `decodeTransaction` do the same for a transaction. To carry transactions between machines, `@zettel/sync` connects an editor to a relay (and ships a zero-dependency reference Node WebSocket relay server at `@zettel/sync/server`), below. Zettel has no built-in storage engine of its own.

## Sync through a relay

`connect(editor, { send })` from `@zettel/sync` keeps a mounted editor in step with every other editor on a relay. It sends each change the editor commits, undo and redo included, through `send`, and you hand it each message the relay sends with `link.receive(message)`. When a connection is lost, open a new one and call `link.reconnect(send)`: the link catches up on what it missed and sends again what the relay did not get. `link.close()` stops it; close the link before you destroy the editor. Every editor must start from the same document. An editor that joins later catches up from the whole log. Each session needs its own peer name, a reload included (see above): a link that receives a change written under its editor's peer name that it did not send throws "another session is using peer name …" and stops there. In `src/readme/sync.ts`:

<!-- source: packages/outsider-probe/src/readme/sync.ts -->
```ts
import type { Editor } from "@zettel/editor";
import { connect } from "@zettel/sync";

// Keeps `editor` in step with every editor on the relay at `url`, opening the socket again when it
// closes. Returns what stops it.
export const sync = (editor: Editor, url: string): (() => void) => {
  let socket: WebSocket | undefined;
  let stopped = false;
  // What is sent while the socket is not open is dropped; the link sends it again on reconnect.
  const send = (message: string): void => {
    if (socket?.readyState === WebSocket.OPEN) socket.send(message);
  };
  const link = connect(editor, { send });
  const open = (): void => {
    socket = new WebSocket(url);
    socket.onopen = () => link.reconnect(send);
    socket.onmessage = (event) => link.receive(String(event.data));
    socket.onclose = () => { if (!stopped) setTimeout(open, 1000); };
  };
  open();
  return () => { stopped = true; link.close(); socket?.close(); };
};
```

A relay can be written in any language. Every message is a JSON object, and the relay does four things:

- It keeps one log per document, numbered from 1.
- When a connection sends `{"after": n}`, it sends that connection every logged message numbered above n, in order, and from then on each new one.
- When a connection sends any other message, it adds `"seq"` (the next number) to the object, appends it to the log, and sends it to every connection that has said `after`, the sender included.
- It sends each connection its messages in log order, over a transport that keeps order, such as a WebSocket. Messages lost with a dropped connection are recovered when the client reconnects.

`@zettel/sync/testing` has `createRelay()`, a relay in memory, which the kitchen sink uses. For production deployments, `@zettel/sync` supports snapshot + tail-seq handshakes (`connect(editor, { send, after, onSnapshot })`, `compactSnapshot`, `createRoom` with `compact()` and `autoCompactEvery`), and `@zettel/sync/server` provides `createRelayServer`, a zero-dependency Node HTTP + RFC 6455 WebSocket multi-room relay with `GET /<room>?snapshot=1` and `loadSnapshot`/`onCompact` persistence hooks.

## Extensions, decorations and geometry

Rather than spreading `views`, `definitions`, `keys` and `paste` by hand, pass plain-data `Extension` objects in `extensions`. Later extensions override earlier ones for views, `textBlock`, key priority and paste priority; an extension's optional `setup(editor)` runs at construction and its returned teardown runs on `editor.destroy()`. At runtime, `editor.addDecorations(source)` composes multiple decoration sources (prefer block-relative `BlockDecoration` for `O(decorated + depth)` updates), `editor.onSelectionChange(listener)` fires deduplicated selection updates across both headless and mounted editors, and `editor.rectAt(pointOrAnchor)` / `editor.selectionRect()` report viewport bounding boxes for overlays. In `src/readme/extensions.ts`:

<!-- source: packages/outsider-probe/src/readme/extensions.ts -->
```ts
import { createEditor, type Editor, type Extension } from "@zettel/editor";
import { kit } from "@zettel/kit";
import { callout, calloutKeys, highlight } from "../index.js";

// An extension is plain frozen data: views, definitions, keys, paste, decorations and/or setup.
export const calloutExtension: Extension = Object.freeze({
  views: [callout, highlight],
  keys: [calloutKeys],
  setup(editor: Editor) {
    const stop = editor.onSelectionChange(() => {
      // Viewport coordinates of the live selection (null when headless or blurred).
      const _rect = editor.selectionRect();
      void _rect;
    });
    return stop;
  },
});

// Later extensions override earlier ones for views, textBlock, key priority and paste priority.
export const makeExtendedEditor = (el: HTMLElement): Editor =>
  createEditor({ extensions: [kit, calloutExtension] }).mount(el);
```

## Collaborative presence

`createPresence(editor, { user, send })` from `@zettel/sync` broadcasts the local peer's selection as durable `Anchor` pairs, highlights remote selections with `BlockDecoration`s, and resolves remote caret rectangles with `editor.rectAt`. Presence frames (`isPresenceMessage`) are ephemeral: a relay forwards them to live listeners without appending them to the document log. `mountPresenceOverlay` draws positioned remote caret bars and labels over the editor. In `src/readme/presence.ts`:

<!-- source: packages/outsider-probe/src/readme/presence.ts -->
```ts
import type { Editor } from "@zettel/editor";
import { connect, createPresence, isPresenceMessage, mountPresenceOverlay } from "@zettel/sync";

// Multiplexes document transactions and ephemeral peer presence over one WebSocket.
export const syncWithPresence = (
  editor: Editor,
  overlayHost: HTMLElement,
  url: string,
  user: { readonly name: string; readonly color: string },
): (() => void) => {
  let socket: WebSocket | undefined;
  let stopped = false;
  const send = (message: string): void => {
    if (socket?.readyState === WebSocket.OPEN) socket.send(message);
  };
  const link = connect(editor, { send });
  const presence = createPresence(editor, { user, send });
  const stopOverlay = mountPresenceOverlay(presence, overlayHost);
  const open = (): void => {
    socket = new WebSocket(url);
    socket.onopen = () => { link.reconnect(send); presence.broadcast(); };
    socket.onmessage = (event) => {
      const msg = String(event.data);
      if (isPresenceMessage(msg)) presence.receive(msg);
      else link.receive(msg);
    };
    socket.onclose = () => { if (!stopped) setTimeout(open, 1000); };
  };
  open();
  return () => { stopped = true; stopOverlay(); presence.destroy(); link.close(); socket?.close(); };
};
```

## React

`@zettel/react` wraps `@zettel/editor`'s public surface with StrictMode-safe hooks (`useZettelEditor`, `useEditorState`, `useSelectionRect`, `useDecorations`), `<ZettelEditor />`, `<FloatingToolbar />`, `<SlashMenu />`, and React-portal block and island views (`reactBlockView`, `reactIslandView`). In `packages/react/src/readme-example.tsx`:

<!-- source: packages/react/src/readme-example.tsx -->
```ts
import { markAt, toggleMark } from "@zettel/editor";
import { blocks, kit, marks, setBlockType } from "@zettel/kit";
import {
  FloatingToolbar, shallowEqual, SlashMenu, useEditorState, useZettelEditor, ZettelEditor,
  type SlashMenuItem,
} from "./index.ts";

const slashItems: readonly SlashMenuItem[] = [
  { id: "h1", label: "Heading 1", run: (e) => { e.run(setBlockType(blocks.heading)); } },
  { id: "quote", label: "Quote", run: (e) => { e.run(setBlockType(blocks.blockquote)); } },
];

export const ExampleApp = () => {
  const editor = useZettelEditor(() => ({ extensions: [kit] }));
  const { bold } = useEditorState(
    editor,
    (e) => ({ bold: e.state !== undefined && markAt(e.state, marks.bold) === true }),
    shallowEqual,
  );
  return (
    <>
      <FloatingToolbar editor={editor}>
        <button type="button" aria-pressed={bold} onClick={() => editor.run(toggleMark(marks.bold))}>
          Bold
        </button>
      </FloatingToolbar>
      <ZettelEditor editor={editor} />
      <SlashMenu editor={editor} items={slashItems} />
    </>
  );
};
```

## How it works

The document is a flat sequence of positions: characters, one marker per block, and islands, such as a table, whose slots are documents of their own. Every position has an id made of the name of the peer that created it and a counter, and a deleted position stays in the sequence, marked deleted. A block's marker carries the type and the parent, by id, that it was made with, so nesting is a reference, not a tree. Marks, block attributes, and later changes to a block's type or parent are operations whose ends are anchored to position ids; none of them is written into the text. What you see is a reading of that sequence against the schema: the reading builds the tree of blocks, and where the stored nesting breaks the schema's rules it moves a block to where it may go rather than dropping it. That is why one document reads differently under two schemas, and why a block of a type the schema does not know is kept. Commands do not change the document: they return an edit, and the editor applies it, records it for undo and hands the transaction to `onCommit`.

## Run it

Install with `pnpm install`. The kitchen sink is a page with two editors on one document, each with a toolbar and an online switch, and the first editor's document as HTML, HTML source, Markdown and an outline. It uses the callout and highlight from the example package. Serve it with:

```sh
npx esbuild packages/kitchen-sink/src/main.ts --bundle --format=esm --outdir=packages/kitchen-sink/public --servedir=packages/kitchen-sink/public --serve=127.0.0.1:5600
```

then open http://127.0.0.1:5600/.

Run the tests, typecheck, package build/tarball verification, bundle-size report, and browser tests (Playwright):

```sh
node scripts/with-fresh-tmpdir.mjs npx vitest run
node scripts/typecheck-all.mjs
pnpm verify:tarballs
pnpm bench:bundles
pnpm test:e2e
```

Measured production bundle sizes (`pnpm bench:bundles`, esbuild ESM, zero external runtime dependencies):

| Bundle | Min | Gzip | Brotli |
|---|---:|---:|---:|
| `@zettel/model` (headless CRDT engine) | 60.7 kB | 21.1 kB | 19.2 kB |
| `@zettel/editor` (plain-text CRDT editor + DOM view) | 178.2 kB | 62.1 kB | 55.0 kB |
| `@zettel/editor + @zettel/kit` (full rich-text + Markdown) | 213.7 kB | 74.0 kB | 65.2 kB |
| `@zettel/editor + @zettel/kit + @zettel/sync` (rich-text + CRDT sync + presence) | 221.8 kB | 76.9 kB | 67.6 kB |
| `@zettel/editor + @zettel/kit + @zettel/sync + @zettel/react` (React external) | 228.3 kB | 79.1 kB | 69.5 kB |

The browser tests run in Chromium, Firefox and WebKit. Firefox is the one installed on the machine (Playwright's `moz-firefox` channel), so Firefox must be installed. The paste tests use the system clipboard and overwrite it.

The packages:

- `editor`: `createEditor` and the public surface; start here. It also exports `winningMarkAt` and `MarkOp` for packages like `review` that read who marked what.
- `kit`: the built-in vocabulary (blocks, marks, their views, keys, commands and Markdown typing and paste) and the Markdown reader and writer, built on `editor`'s public surface only.
- `review`: proposed edits, replies and mentions (the `suggest-insert`, `suggest-delete` and `in-reply-to` marks and the `mention` inline object) and who wrote what (`authorOf`, `authorship`, `markOpAt`, `deleterOf`), built on `editor`'s public surface only.
- `sync`: keeps an editor in step with others through a relay with snapshot/compaction support (`connect`, `createRoom`, `compactSnapshot`) plus ephemeral collaborative presence (`createPresence`, `mountPresenceOverlay`), built on `editor`'s public surface only; its `server` entry has a zero-dependency Node WebSocket relay server (`createRelayServer`), and its `testing` entry has a relay in memory.
- `react`: React 18/19 hooks (`useZettelEditor`, `useEditorState`, `useSelectionRect`, `useDecorations`), `<ZettelEditor />`, `<FloatingToolbar />`, `<SlashMenu />`, and React-portal block/island views, built on `editor`'s public surface only.
- `model`: the document, ids, operations, transactions, history, the schema and serialisation. No DOM.
- `projection`: reads a document against a schema into a tree of blocks.
- `editor-core`: the DOM-free `EditingSession`, transaction loop, commands, and undo selection store.
- `view-dom`: the contenteditable surface, swappable `InputDriver` seam, views, generic commands, paste and HTML output.
- `island-table`: the table island (`table`, `headerRow`, Tab/Shift-Tab cell navigation, row/column commands).
- `island-figure`: the figure island (an image or a read-only media slot, and a caption).
- `text-diff`: the text diff `view-dom` uses to turn text the browser changed during composition back into edits.
- `outsider-probe`: an example host package that adds a callout block and a highlight mark.
- `kitchen-sink`: the demo page.
- `fuzz`: randomised convergence tests, regressions and benchmarks.
- `test-islands`: the built-in islands, re-exported for tests.

## Status

Pre-beta (`alpha`). APIs may still evolve before `1.0`. Run `pnpm release:prepare <semver> --public` to prepare all 12 `@zettel/*` packages for npm publishing.

Known not to work:

- Markdown is written but not read for your own blocks and marks: `fromMarkdown` reads the callout's Markdown as a quote and the highlight as text with `==` in it.
- `toHtml` round-trips tables and figures cleanly when their island views are registered, but a figure with no image comes back as its caption, and review's mention as its text.
- `fromMarkdown` and `createEditor(kit)` read and draw no images or tables unless the host lists the island views, as `{ ...kit, views: [...kit.views, table, figure] }`: without those views, a Markdown image or table reads, and pastes, as a paragraph holding its lines as written.
- The kit's Markdown reads and writes an image only as a line of its own, `![alt](src)`, with a `src` that has no whitespace and no parenthesis; a figure with any other `src` is skipped on export and reported.
- The kit's list keys act on blocks named `list`, `ordered-list` and `list-item`, whatever the schema.
- Zettel makes islands and inline objects non-editable, but not a block view's own controls: the callout's tone button is editable unless its view sets `contenteditable="false"` on it.
- No built-in storage engine: `@zettel/sync/server` provides a zero-dependency multi-room Node WebSocket relay with `loadSnapshot` and `onCompact` hooks, and hosts wire their own database or object store into those hooks.

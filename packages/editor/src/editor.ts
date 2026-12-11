import { createAllocator, marker, sumTree, createSchema, defineBlock, apply, tx, highClock, pidEquals, type BlockDef, type Definitions, type Doc, type Op, type Transaction, type Allocator, type SkipSink, type Schema } from "@zettel/model";
import { mount, viewsOf, planEdit, defaultPaste, toHtml as viewToHtml, type MountHandle, type CommitOrigin, type PasteHandler, type Sel, type ActiveSelection, type View, type Command, type Keymap, type BlockHandle, type Edit, type EditorState, type Grouping } from "@zettel/view-dom";
import type { Decoration } from "@zettel/projection";

/** An editor made by `createEditor`. Every member but `peer`, `schema`, `doc`, `mount` and
 *  `destroy` throws until `mount` is called. */
export interface Editor {
  /** This editor's peer name: the name in every id it makes. */
  readonly peer: string;
  /** The schema this editor reads and edits against. */
  readonly schema: Schema;
  /** The document as it is now; before `mount`, the starting document. */
  readonly doc: Doc;
  /** Draws the document into `el` and makes it editable. Returns this editor. */
  mount(el: HTMLElement): Editor;
  /** Inserts `text` at the selection. */
  type(text: string): void;
  /** Applies `command` to the live selection; whether it returned an edit. Called from inside
   *  another change (an `onCommit` listener), it runs after that change and returns false. */
  run(command: Command): boolean;
  /** Puts the selection there (a caret when `focus` is omitted), as a command's returned
   *  `selection` is put: each point held inside its block; nothing for a block the document does
   *  not hold; throws for one it holds but does not draw. Needs neither focus nor a selection. A
   *  block inside an island's slot is reached only while the selection is already in that slot. */
  select(selection: NonNullable<Edit["selection"]>): void;
  /** What `run` hands a command now; undefined when the editor has no selection. Reading it
   *  changes nothing. Read inside a change (an `onCommit` or `subscribe` listener), it is the new
   *  document at a selection the change has not put back yet: where redrawing left it, which can
   *  be the start of the block. Read it again once the change is done (a `selectionchange`). */
  readonly state: EditorState | undefined;
  /** Selects all the document's text. Where there is no text it selects no block: use `select`. */
  selectAll(): void;
  /** Undoes this editor's last change; nothing when there is none. */
  undo(): void;
  /** Redoes the last change `undo` undid; nothing when there is none. */
  redo(): void;
  /** Commits `op` as one undo step, as an edit is committed: redrawn and handed to `onCommit`.
   *  `opts.select` is where the selection goes, in offsets after the op. Without it the selection
   *  keeps its offsets, which after an op that adds or removes positions before it are another
   *  place. */
  dispatch(op: Op | readonly Op[], opts?: { select?: Sel }): void;
  /** As `dispatch`, against the outer document even when the selection is in an island's slot. */
  dispatchRoot(op: Op | readonly Op[], opts?: { select?: Sel }): void;
  /** Calls `listener` with each transaction this editor commits (typing, `run`, `dispatch`, undo,
   *  redo) and what made it; not for `applyExternal`. Returns what removes the listener. */
  onCommit(listener: (txn: Transaction, meta: { origin: CommitOrigin }) => void): () => void;
  /** Applies another editor's transactions, in the order given, and redraws once. The selection
   *  stays where it was; no undo step is added and no `onCommit` listener is called. Deliver each
   *  transaction after every transaction it was made on top of. */
  applyExternal(txn: Transaction | readonly Transaction[]): void;
  /** Moves this editor's ids past every id in `txn`, without applying it: for a host that applies
   *  transactions later. */
  observeIds(txn: Transaction | readonly Transaction[]): void;
  /** Whether an input method's composition is open. */
  isComposing(): boolean;
  /** Calls `listener` after each redraw for a change, local or applied, and when a command arms
   *  marks for the next typed text. Returns what removes the listener. */
  subscribe(listener: () => void): () => void;
  /** Redraws the document and its decorations, changing nothing. */
  refresh(): void;
  /** The selection as document offsets `[from, to)`, `from === to` for a caret, `backward` when it
   *  was made from its end; null when there is none or it is inside an island's slot. */
  selectionOffsets(): { from: number; to: number; backward?: boolean } | null;
  /** The selection in its owning host's local offsets; carries a non-empty path in island slots. */
  activeSelection(): ActiveSelection | null;
  /** Takes the editor out of its element. */
  destroy(): void;
}

const genPeer = (): string =>
  (typeof crypto !== "undefined" && "randomUUID" in crypto) ? crypto.randomUUID() : `peer-${Math.random().toString(36).slice(2)}`;

/** Core's own text block: what an editor holds when its host names none. */
export const textBlock: BlockDef = defineBlock("text");

/** What an editor reads, edits and draws. Each part left out is empty, and the text block is core's
 *  own `textBlock`: a block with no view is drawn as a `<div>`. */
export type Vocabulary = {
  /** The block an empty document starts with, a plain split makes and pasted lines become. */
  readonly textBlock?: BlockDef | undefined;
  /** How each type is drawn; each view's definition is declared too. */
  readonly views?: readonly View[] | undefined;
  /** Types declared without a view. */
  readonly definitions?: Definitions | undefined;
};

/** The schema `vocabulary` declares, derived on every call from what it holds now: its text block,
 *  its definitions and its views' definitions, with every block that names no default container
 *  allowed at the top level. One definition listed twice is declared once; two different ones of
 *  one name throw. */
export const schemaOf = (vocabulary: Vocabulary = {}): Schema => {
  const text = vocabulary.textBlock ?? textBlock;
  return createSchema({ name: "zettel", version: 1, textBlock: text.name, use: [text, vocabulary.definitions ?? [], (vocabulary.views ?? []).map((v) => v.definition)] });
};

/** The document as HTML, drawn as output by the views of `vocabulary`. NOT sanitised: the HTML is
 *  what the views draw, and a view that writes attributes or elements from document data is
 *  responsible for them. */
export const toHtml = (doc: Doc, vocabulary?: Vocabulary): string => viewToHtml(doc, { schema: schemaOf(vocabulary), views: vocabulary?.views ?? [] });

// A doc holding one empty block of the schema's text block type, so there is somewhere to type.
const emptyDocFor = (peer: string, schema: Schema): Doc => ({ store: sumTree([marker({ peer, counter: 0 }, schema.textBlock)]), markOps: [] });

/** The document a paste of `html` into an empty editor of `vocabulary` makes: read by the views'
 *  `fromHtml` as a rich paste is, and HTML that is not rich as its text (not as Markdown; a
 *  script's, style's, noscript's or template's source is no text, a `<br>` a line break), all
 *  whitespace as nothing. As `docFrom`, otherwise. */
export const fromHtml = (html: string, vocabulary?: Vocabulary): Doc => {
  const body = new DOMParser().parseFromString(html, "text/html").body;
  for (const el of body.querySelectorAll("script, style, noscript, template")) el.remove();
  for (const br of body.querySelectorAll("br")) br.replaceWith("\n");
  const text = body.textContent;
  return landed(vocabulary, (state) => defaultPaste()({ html, text }, state), text.trim() && text);
};

/** The document `command` makes at the caret of an empty editor of `vocabulary`, committed; the
 *  empty document when it returns null. The editor's empty block is replaced (it stays in the store,
 *  deleted). Ids are the peer "seed"'s, so the same input gives the same document. The command
 *  cannot look ahead (`state.after` throws). Needs a `document`; mounts nothing. */
export const docFrom = (command: Command, vocabulary?: Vocabulary): Doc => landed(vocabulary, command, "");

// What `command` makes at the caret of an empty editor's one block, committed; `text` landed as a
// paste no handler claims when `command` returns null.
const landed = (vocabulary: Vocabulary | undefined, command: Command, text: string): Doc => {
  const schema = schemaOf(vocabulary), views = vocabulary?.views ?? [];
  const empty = emptyDocFor("seed", schema), alloc = createAllocator("seed", 1);
  const block: BlockHandle = { id: { peer: "seed", counter: 0 }, type: schema.textBlock, attrs: {}, text: "", length: 0, isEmpty: true, parent: undefined, children: [] };
  const ops = command({
    doc: empty, schema, views: viewsOf(schema, views), selection: { kind: "cursor", block, offset: 0 },
    block: (id) => pidEquals(id, block.id) ? block : undefined,
    id: (count) => alloc.alloc(count ?? 1)[0]!,
    after: () => { throw new Error("@zettel/editor: a paste read without an editor cannot look ahead"); },
  })?.ops ?? planEdit(empty, alloc, { kind: "paste", lo: 1, hi: 1, text, sibling: { type: schema.textBlock } }, undefined, schema)?.txn.ops ?? [];
  return ops.length === 0 ? empty : apply(empty, tx({ origin: "user", peer: "seed", clock: highClock(empty) + 1 }, ...ops));
};

/** What `createEditor` takes: a vocabulary, and how the editor starts and behaves. */
export interface EditorOptions extends Vocabulary {
  /** This editor's peer name; a random one when omitted. Two editors on one document need two. */
  readonly peer?: string | undefined;
  /** The starting document; one empty text block when omitted. */
  readonly doc?: Doc | undefined;
  /** Where new ids come from. Pass one only to share it between editors with one peer name. */
  readonly alloc?: Allocator | undefined;
  /** Told of what the editor did not do, with a code and why: an operation of a transaction it
   *  could not apply, a drawing hook that threw, an input it cancelled. Nothing is told when
   *  omitted. */
  readonly onSkip?: SkipSink | undefined;
  /** Classes painted over ranges of the document, asked at each redraw; none when omitted. */
  readonly decorations?: ((doc: Doc) => readonly Decoration[]) | undefined;
  /** The handlers a paste asks, in order; `[defaultPaste()]` when omitted: HTML as the views read
   *  it, else plain text. */
  readonly paste?: readonly PasteHandler[] | undefined;
  /** The keymaps, asked in order; none when omitted, which leaves typing, deleting, Enter and undo. */
  readonly keys?: readonly Keymap[] | undefined;
  /** Draw the top-level blocks in groups of about `size`, the caret's group and its neighbours
   *  marked `data-z-near`, for a host's CSS to skip rendering the others; no groups when omitted. */
  readonly groups?: Grouping | undefined;
}

/** An editor of `opts`'s vocabulary, not yet drawn: call `mount`. With nothing passed, it edits
 *  plain text in core's `textBlock`, with no keys. */
export const createEditor = (opts?: EditorOptions): Editor => {
  // The schema is `schemaOf(opts)`, read as `editor.schema`: the vocabulary's types and nothing else.
  const schema = schemaOf(opts), views = opts?.views ?? [];
  const peer = opts?.peer ?? genPeer();
  const alloc = opts?.alloc ?? createAllocator(peer, 1);
  const seed: Doc = opts?.doc ?? emptyDocFor(peer, schema);
  let handle: MountHandle | null = null;
  let rootEl: HTMLElement | null = null;

  const need = (): MountHandle => {
    if (handle === null) throw new Error("@zettel/editor: call editor.mount(el) before editing");
    return handle;
  };

  const editor: Editor = {
    get peer() { return peer; },
    get schema() { return schema; },
    get doc() { return handle ? handle.getDoc() : seed; },
    mount(el) {
      const mountOpts: {
        peer: string;
        decorations?: (doc: Doc) => readonly Decoration[];
        alloc?: Allocator;
        onSkip?: SkipSink;
        paste: readonly PasteHandler[];
        schema: Schema;
        views: readonly View[];
        keys: readonly Keymap[];
        groups?: Grouping;
      } = { peer, schema, views, keys: opts?.keys ?? [], paste: opts?.paste ?? [defaultPaste()] };
      mountOpts.alloc = alloc;
      if (opts?.groups !== undefined) mountOpts.groups = opts.groups;
      if (opts?.decorations !== undefined) mountOpts.decorations = opts.decorations;
      if (opts?.onSkip !== undefined) mountOpts.onSkip = opts.onSkip;
      handle = mount(el, seed, mountOpts);
      rootEl = el;
      return editor;
    },
    type(text) { need().insertText(text); },
    run(command) { return need().run(command); },
    select(selection) { need().select(selection); },
    get state() { return need().state() ?? undefined; },
    selectAll() {
      need();
      const el = rootEl!;
      // A container-addressed range (selectNodeContents(el) -> (el,0)..(el,N))
      // does not reliably resolve through mount's domPointToOffset in jsdom:
      // it silently no-ops (resolveRange sees hi<=lo) instead of covering the
      // full content, so a subsequent toggleMark() is a no-op too -- and a
      // FOLLOWING undo() then walks back to the wrong undo unit (see Probe 1:
      // it deleted "hello" instead of un-bolding it). Walking to the first and
      // last TEXT nodes and anchoring the range at their edges is what
      // mount's own selection handling resolves correctly, so build the range
      // that way instead of trusting selectNodeContents on the container.
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let first: Text | null = null;
      let last: Text | null = null;
      for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) {
        const t = n as Text;
        if (first === null) first = t;
        last = t;
      }
      const range = document.createRange();
      if (first === null || last === null) {
        range.selectNodeContents(el);
      } else {
        range.setStart(first, 0);
        range.setEnd(last, last.length);
      }
      const sel = window.getSelection();
      if (!sel) throw new Error("@zettel/editor: no window Selection available");
      sel.removeAllRanges();
      sel.addRange(range);
    },
    undo() { need().undo(); },
    redo() { need().redo(); },
    dispatch(op, opts) { need().dispatch(op, opts); },
    dispatchRoot(op, opts) { need().dispatchRoot(op, opts); },
    onCommit(listener) { return need().onCommit(listener); },
    applyExternal(txn) { need().applyExternal(txn); },
    observeIds(txn) { need().observeIds(txn); },
    isComposing() { return need().isComposing(); },
    subscribe(listener) { return need().subscribe(listener); },
    refresh() { need().refresh(); },
    selectionOffsets() { return need().selectionOffsets(); },
    activeSelection() { return need().activeSelection(); },
    destroy() { handle?.destroy(); handle = null; },
  };
  return editor;
};

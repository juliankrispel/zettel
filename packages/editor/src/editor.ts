import { createAllocator, createDoc, marker, sumTree, createSchema, defineBlock, apply, tx, highClock, pidEquals, type BlockDef, type Definitions, type Doc, type Op, type Transaction, type Allocator, type SkipSink, type Schema } from "@zettel/model";
import { createSession } from "@zettel/editor-core";
import { mount, viewsOf, planEdit, defaultPaste, toHtml as viewToHtml, type MountHandle, type CommitOrigin, type PasteHandler, type Sel, type ActiveSelection, type View, type Command, type Keymap, type BlockHandle, type Edit, type EditorState, type Grouping } from "@zettel/view-dom";
import type { Decoration } from "@zettel/projection";

/** An editor made by `createEditor`. Works headlessly right away via `@zettel/editor-core`'s
 *  `EditingSession`, and attaches a live DOM surface when `mount(el)` is called. */
export interface Editor {
  /** This editor's peer name: the name in every id it makes. */
  readonly peer: string;
  /** The schema this editor reads and edits against. */
  readonly schema: Schema;
  /** The document as it is now. */
  readonly doc: Doc;
  /** Draws the document into `el` and makes it editable. Calling `mount` again tears down the
   *  previous DOM mount cleanly before attaching to `el`. Returns this editor. */
  mount(el: HTMLElement): Editor;
  /** Inserts `text` at the selection. */
  type(text: string): void;
  /** Applies `command` to the live selection; whether it returned an edit. */
  run(command: Command): boolean;
  /** Puts the selection there (a caret when `focus` is omitted). */
  select(selection: NonNullable<Edit["selection"]>): void;
  /** What `run` hands a command now; undefined when the editor has no selection. */
  readonly state: EditorState | undefined;
  /** Selects all the document's text. Where there is no text it selects no block: use `select`. */
  selectAll(): void;
  /** Undoes this editor's last change; nothing when there is none. */
  undo(): void;
  /** Redoes the last change `undo` undid; nothing when there is none. */
  redo(): void;
  /** Commits `op` as one undo step. */
  dispatch(op: Op | readonly Op[], opts?: { select?: Sel }): void;
  /** As `dispatch`, against the outer document even when the selection is in an island's slot. */
  dispatchRoot(op: Op | readonly Op[], opts?: { select?: Sel }): void;
  /** Calls `listener` with each transaction this editor commits; not for `applyExternal`. */
  onCommit(listener: (txn: Transaction, meta: { origin: CommitOrigin }) => void): () => void;
  /** Applies another editor's transactions in order without adding an undo step or calling `onCommit`. */
  applyExternal(txn: Transaction | readonly Transaction[]): void;
  /** Moves this editor's ids past every id in `txn`, without applying it. */
  observeIds(txn: Transaction | readonly Transaction[]): void;
  /** Whether an input method's composition is open (always `false` when headless). */
  isComposing(): boolean;
  /** Calls `listener` after each change, local or applied, and when a command arms marks. */
  subscribe(listener: () => void): () => void;
  /** Redraws the mounted DOM and its decorations, changing nothing (no-op when headless). */
  refresh(): void;
  /** The selection as document offsets `[from, to)`; null when none or inside an island slot. */
  selectionOffsets(): { from: number; to: number; backward?: boolean } | null;
  /** The selection in its owning host's local offsets; carries a non-empty path in island slots. */
  activeSelection(): ActiveSelection | null;
  /** Detaches the editor from its DOM element (if mounted). */
  destroy(): void;
}

const genPeer = (): string =>
  (typeof crypto !== "undefined" && "randomUUID" in crypto) ? crypto.randomUUID() : `peer-${Math.random().toString(36).slice(2)}`;

/** Core's own text block: what an editor holds when its host names none. */
export const textBlock: BlockDef = defineBlock("text");

/** What an editor reads, edits and draws. */
export type Vocabulary = {
  readonly textBlock?: BlockDef | undefined;
  readonly views?: readonly View[] | undefined;
  readonly definitions?: Definitions | undefined;
};

/** The schema `vocabulary` declares. */
export const schemaOf = (vocabulary: Vocabulary = {}): Schema => {
  const text = vocabulary.textBlock ?? textBlock;
  return createSchema({ name: "zettel", version: 1, textBlock: text.name, use: [text, vocabulary.definitions ?? [], (vocabulary.views ?? []).map((v) => v.definition)] });
};

/** The document as HTML, drawn as output by the views of `vocabulary`. */
export const toHtml = (doc: Doc, vocabulary?: Vocabulary): string => viewToHtml(doc, { schema: schemaOf(vocabulary), views: vocabulary?.views ?? [] });

const emptyDocFor = (peer: string, schema: Schema): Doc => createDoc(sumTree([marker({ peer, counter: 0 }, schema.textBlock)]));

/** The document a paste of `html` into an empty editor of `vocabulary` makes. */
export const fromHtml = (html: string, vocabulary?: Vocabulary): Doc => {
  const body = new DOMParser().parseFromString(html, "text/html").body;
  for (const el of body.querySelectorAll("script, style, noscript, template")) el.remove();
  for (const br of body.querySelectorAll("br")) br.replaceWith("\n");
  const text = body.textContent;
  return landed(vocabulary, (state) => defaultPaste()({ html, text }, state), text.trim() && text);
};

/** The document `command` makes at the caret of an empty editor of `vocabulary`, committed. */
export const docFrom = (command: Command, vocabulary?: Vocabulary): Doc => landed(vocabulary, command, "");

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
  readonly peer?: string | undefined;
  readonly doc?: Doc | undefined;
  readonly alloc?: Allocator | undefined;
  readonly onSkip?: SkipSink | undefined;
  readonly decorations?: ((doc: Doc) => readonly Decoration[]) | undefined;
  readonly paste?: readonly PasteHandler[] | undefined;
  readonly keys?: readonly Keymap[] | undefined;
  readonly groups?: Grouping | undefined;
}

/** An editor of `opts`'s vocabulary, backed immediately by a headless `EditingSession`.
 *  All editing methods work headlessly right away; call `mount(el)` to attach a DOM surface. */
export const createEditor = (opts?: EditorOptions): Editor => {
  const schema = schemaOf(opts), views = opts?.views ?? [];
  const peer = opts?.peer ?? genPeer();
  const alloc = opts?.alloc ?? createAllocator(peer, 1);
  const seed: Doc = opts?.doc ?? emptyDocFor(peer, schema);
  const session = createSession<View>({ doc: seed, schema, peer, alloc, views, onSkip: opts?.onSkip });

  let handle: MountHandle | null = null;
  let rootEl: HTMLElement | null = null;

  const editor: Editor = {
    get peer() { return peer; },
    get schema() { return schema; },
    get doc() { return session.getDoc(); },
    mount(el) {
      if (handle !== null) {
        handle.destroy();
        handle = null;
        rootEl = null;
      }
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
        session: typeof session;
      } = { peer, schema, views, keys: opts?.keys ?? [], paste: opts?.paste ?? [defaultPaste()], session };
      mountOpts.alloc = alloc;
      if (opts?.groups !== undefined) mountOpts.groups = opts.groups;
      if (opts?.decorations !== undefined) mountOpts.decorations = opts.decorations;
      if (opts?.onSkip !== undefined) mountOpts.onSkip = opts.onSkip;
      handle = mount(el, session.getDoc(), mountOpts);
      rootEl = el;
      return editor;
    },
    type(text) {
      if (handle) handle.insertText(text);
      else session.type(text);
    },
    run(command) {
      return handle ? handle.run(command) : session.run(command);
    },
    select(selection) {
      if (handle) handle.select(selection);
      else session.select(selection);
    },
    get state() {
      return handle ? (handle.state() ?? undefined) : session.state();
    },
    selectAll() {
      if (!handle) {
        session.selectAll();
        return;
      }
      const el = rootEl!;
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
    undo() {
      if (handle) handle.undo();
      else session.undo();
    },
    redo() {
      if (handle) handle.redo();
      else session.redo();
    },
    dispatch(op, dispatchOpts) {
      if (handle) handle.dispatch(op, dispatchOpts);
      else session.dispatch(op, dispatchOpts);
    },
    dispatchRoot(op, dispatchOpts) {
      if (handle) handle.dispatchRoot(op, dispatchOpts);
      else session.dispatch(op, dispatchOpts);
    },
    onCommit(listener) { return session.onCommit(listener); },
    applyExternal(txn) {
      if (handle) handle.applyExternal(txn);
      else session.applyExternal(txn);
    },
    observeIds(txn) { session.observeIds(txn); },
    isComposing() { return handle ? handle.isComposing() : false; },
    subscribe(listener) { return session.subscribe(listener); },
    refresh() { handle?.refresh(); },
    selectionOffsets() { return handle ? handle.selectionOffsets() : session.selectionOffsets(); },
    activeSelection() { return handle ? handle.activeSelection() : session.activeSelection(); },
    destroy() {
      if (handle !== null) {
        const off = handle.selectionOffsets();
        if (off !== null) session.setSel(off.backward === true ? { lo: off.from, hi: off.to, backward: true } : { lo: off.from, hi: off.to });
        handle.destroy();
        handle = null;
        rootEl = null;
      }
    },
  };
  return editor;
};

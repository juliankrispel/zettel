import { createAllocator, createDoc, marker, sumTree, createSchema, defineBlock, apply, tx, highClock, pidEquals, type Anchor, type BlockDef, type Definitions, type Doc, type Op, type Transaction, type Allocator, type SkipSink, type Schema } from "@zettel/model";
import { createSession } from "@zettel/editor-core";
import { mount, viewsOf, planEdit, defaultPaste, toHtml as viewToHtml, type MountHandle, type CommitOrigin, type PasteHandler, type Sel, type ActiveSelection, type View, type Command, type Keymap, type BlockHandle, type Edit, type EditPoint, type EditorState, type Grouping, type Rect } from "@zettel/view-dom";
import type { Decoration } from "@zettel/projection";

/** Produces paint decorations for `doc` (prefer `BlockDecoration` for O(decorated + depth) updates). */
export type DecorationSource = (doc: Doc) => readonly Decoration[];

/** A composable bundle of vocabulary, keymaps, paste handlers, decorations, and/or runtime
 *  behaviour attached to an `Editor`. Plain data — later extensions in `extensions` override
 *  earlier ones for views, `textBlock`, key priority, and paste priority. */
export interface Extension extends Vocabulary {
  readonly keys?: readonly Keymap[] | undefined;
  readonly paste?: readonly PasteHandler[] | undefined;
  readonly decorations?: DecorationSource | undefined;
  /** Called once when the editor is constructed (before or without `mount`). May return a
   *  teardown function invoked when `editor.destroy()` is called. */
  readonly setup?: ((editor: Editor) => (() => void) | void) | undefined;
}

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
  /** Detaches the DOM surface (if mounted), keeping the headless session and extension `setup`
   *  hooks alive so `mount(el)` can re-attach cleanly (e.g. across React StrictMode). */
  unmount(): void;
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
  /** Calls `listener` whenever this editor's selection changes (DOM caret moves, programmatic
   *  `select`/`selectAll`, or edits). Returns an unsubscribe function. */
  onSelectionChange(listener: () => void): () => void;
  /** Registers a decoration source painted on every projection; returns a handle that removes it
   *  and refreshes the mounted view. Safe to call before or after `mount(el)`. */
  addDecorations(source: DecorationSource): () => void;
  /** Redraws the mounted DOM and its decorations, changing nothing (no-op when headless). */
  refresh(): void;
  /** The selection as document offsets `[from, to)`; null when none or inside an island slot. */
  selectionOffsets(): { from: number; to: number; backward?: boolean } | null;
  /** The selection in its owning host's local offsets; carries a non-empty path in island slots. */
  activeSelection(): ActiveSelection | null;
  /** Viewport-relative bounding box for a block-relative `EditPoint` or durable `Anchor`, or
   *  `null` when headless, deleted, or not rendered in the DOM. */
  rectAt(target: EditPoint | Anchor): Rect | null;
  /** Viewport-relative bounding box of the live selection inside this editor, or `null` when
   *  headless or no selection sits in the editor. */
  selectionRect(): Rect | null;
  /** Detaches the editor from its DOM element (if mounted) and tears down extension `setup` hooks. */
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

/** What `createEditor` takes: a vocabulary, composable extensions, and how the editor starts and behaves. */
export interface EditorOptions extends Vocabulary {
  readonly extensions?: readonly Extension[] | undefined;
  readonly peer?: string | undefined;
  readonly doc?: Doc | undefined;
  readonly alloc?: Allocator | undefined;
  readonly onSkip?: SkipSink | undefined;
  readonly decorations?: DecorationSource | undefined;
  readonly paste?: readonly PasteHandler[] | undefined;
  readonly keys?: readonly Keymap[] | undefined;
  readonly groups?: Grouping | undefined;
}

const EMPTY_DECORATIONS: readonly Decoration[] = Object.freeze([]);

// Merges view lists across extension layers so a later layer overrides an earlier layer's view for
// the same (kind, name), while keeping any duplicate within a single layer intact so `viewsOf`
// still rejects accidental duplicate registrations in one layer.
const mergeViewLayers = (layers: readonly (readonly View[])[]): readonly View[] => {
  const claimedByLater = new Set<string>();
  const keptReversed: View[] = [];
  for (let i = layers.length - 1; i >= 0; i--) {
    const layer = layers[i]!;
    const layerKeys = new Set<string>();
    for (let j = layer.length - 1; j >= 0; j--) {
      const v = layer[j]!;
      const k = `${v.definition.kind} ${v.definition.name}`;
      if (claimedByLater.has(k)) continue;
      layerKeys.add(k);
      keptReversed.push(v);
    }
    for (const k of layerKeys) claimedByLater.add(k);
  }
  return keptReversed.reverse();
};

const resolveEditorConfig = (opts?: EditorOptions) => {
  const exts = opts?.extensions ?? [];
  if (exts.length === 0) {
    const views = opts?.views ?? [];
    const schema = schemaOf(opts);
    return {
      schema,
      views,
      keys: opts?.keys ?? [],
      paste: opts?.paste ?? [defaultPaste()],
      decorations: opts?.decorations ? [opts.decorations] : [],
      setups: [] as readonly NonNullable<Extension["setup"]>[],
    };
  }
  let resolvedTextBlock = opts?.textBlock;
  if (resolvedTextBlock === undefined) {
    for (let i = exts.length - 1; i >= 0; i--) {
      if (exts[i]!.textBlock !== undefined) { resolvedTextBlock = exts[i]!.textBlock; break; }
    }
  }
  const viewLayers: (readonly View[])[] = [];
  for (const ext of exts) if (ext.views && ext.views.length > 0) viewLayers.push(ext.views);
  if (opts?.views && opts.views.length > 0) viewLayers.push(opts.views);
  const views = mergeViewLayers(viewLayers);

  const defs: Definitions[] = [];
  for (const ext of exts) if (ext.definitions !== undefined) defs.push(ext.definitions);
  if (opts?.definitions !== undefined) defs.push(opts.definitions);

  const keys: Keymap[] = [...(opts?.keys ?? [])];
  for (let i = exts.length - 1; i >= 0; i--) {
    const extKeys = exts[i]!.keys;
    if (extKeys) for (const k of extKeys) keys.push(k);
  }

  const paste: PasteHandler[] = [...(opts?.paste ?? [])];
  for (let i = exts.length - 1; i >= 0; i--) {
    const extPaste = exts[i]!.paste;
    if (extPaste) for (const p of extPaste) paste.push(p);
  }

  const decorations: DecorationSource[] = [];
  for (const ext of exts) if (ext.decorations !== undefined) decorations.push(ext.decorations);
  if (opts?.decorations !== undefined) decorations.push(opts.decorations);

  const setups: NonNullable<Extension["setup"]>[] = [];
  for (const ext of exts) if (ext.setup !== undefined) setups.push(ext.setup);

  const schema = schemaOf({ textBlock: resolvedTextBlock, views, definitions: defs });
  return {
    schema,
    views,
    keys,
    paste: paste.length > 0 ? paste : [defaultPaste()],
    decorations,
    setups,
  };
};

/** An editor of `opts`'s vocabulary and extensions, backed immediately by a headless
 *  `EditingSession`. All editing methods work headlessly right away; call `mount(el)` to attach
 *  a DOM surface. */
export const createEditor = (opts?: EditorOptions): Editor => {
  const cfg = resolveEditorConfig(opts);
  const { schema, views, keys, paste } = cfg;
  const peer = opts?.peer ?? genPeer();
  const alloc = opts?.alloc ?? createAllocator(peer, 1);
  const seed: Doc = opts?.doc ?? emptyDocFor(peer, schema);
  const session = createSession<View>({ doc: seed, schema, peer, alloc, views, onSkip: opts?.onSkip });

  const decorationSources = new Set<DecorationSource>(cfg.decorations);
  const readDecorations = (doc: Doc): readonly Decoration[] => {
    if (decorationSources.size === 0) return EMPTY_DECORATIONS;
    if (decorationSources.size === 1) {
      for (const src of decorationSources) return src(doc);
    }
    const out: Decoration[] = [];
    for (const src of decorationSources) {
      const batch = src(doc);
      for (let i = 0; i < batch.length; i++) out.push(batch[i]!);
    }
    return out;
  };

  let handle: MountHandle | null = null;
  let rootEl: HTMLElement | null = null;
  const teardowns: (() => void)[] = [];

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
        decorations: DecorationSource;
        alloc?: Allocator;
        onSkip?: SkipSink;
        paste: readonly PasteHandler[];
        schema: Schema;
        views: readonly View[];
        keys: readonly Keymap[];
        groups?: Grouping;
        session: typeof session;
      } = { peer, schema, views, keys, paste, decorations: readDecorations, session };
      mountOpts.alloc = alloc;
      if (opts?.groups !== undefined) mountOpts.groups = opts.groups;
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
      handle.checkSelection();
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
    onSelectionChange(listener) { return session.onSelChange(listener); },
    addDecorations(source) {
      decorationSources.add(source);
      handle?.refresh();
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        decorationSources.delete(source);
        handle?.refresh();
      };
    },
    refresh() { handle?.refresh(); },
    selectionOffsets() { return handle ? handle.selectionOffsets() : session.selectionOffsets(); },
    activeSelection() { return handle ? handle.activeSelection() : session.activeSelection(); },
    rectAt(target) { return handle ? handle.rectAt(target) : null; },
    selectionRect() { return handle ? handle.selectionRect() : null; },
    unmount() {
      if (handle !== null) {
        const off = handle.selectionOffsets();
        if (off !== null) session.setSel(off.backward === true ? { lo: off.from, hi: off.to, backward: true } : { lo: off.from, hi: off.to });
        handle.destroy();
        handle = null;
        rootEl = null;
      }
    },
    destroy() {
      editor.unmount();
      for (const cleanup of teardowns.splice(0)) cleanup();
    },
  };

  for (const setup of cfg.setups) {
    const cleanup = setup(editor);
    if (typeof cleanup === "function") teardowns.push(cleanup);
  }

  return editor;
};

import { createAllocator, marker, sumTree, serializePositionId, parsePositionId, resolveBlock, isLiveClaim, stampCompare, resolveAnchor, retiredSet, positionCount, createSchema, defineBlock, apply, tx, highClock, pidEquals, type BlockDef, type Definitions, type Doc, type MarkOp, type Op, type Transaction, type Allocator, type SkipSink, type PositionId, type Schema } from "@zettel/model";
import { mount, viewsOf, planEdit, defaultPaste, toHtml as viewToHtml, type MountHandle, type CommitOrigin, type PasteHandler, type Sel, type ActiveSelection, type View, type Command, type Keymap, type BlockHandle, type Edit, type EditorState } from "@zettel/view-dom";
import type { Decoration } from "@zettel/projection";

/** A tokenizer's own local ranges -- offsets WITHIN the block's plain text, not doc
 *  offsets. `editor.decorate`'s provider (below) maps these to real `Decoration`s
 *  (doc-offset [from,to) + className) once per block, via each block's content-start
 *  offset (the marker's own offset + 1). */
export type TokenRange = { readonly from: number; readonly to: number; readonly className: string };
/** A tokenizer: given a block's plain text, the ranges of it to decorate. */
export type Tokenize = (text: string) => readonly TokenRange[];

/** An editor made by `createEditor`. Every member but `peer`, `schema`, `doc`, `mount`, `destroy`,
 *  `decorate` and `retokenized` throws until `mount` is called. */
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
  /** A string naming the block at document `offset` that stays valid across edits; null at
   *  offset 0. Turn it back into an offset with `resolveBlockHandle`. */
  blockHandleAt(offset: number): string | null;
  /** Where the block `token` names is now: `exact` with its offset while the document holds it;
   *  not `exact`, with the offset it collapsed to, once deleted; null when the document never held
   *  it. Throws for a token `blockHandleAt` could not have made. */
  resolveBlockHandle(token: string): { position: number; exact: boolean } | null;
  /** Paints each block of type `blockType` with the classes `tokenize` returns for its text. A
   *  block is tokenized again only when its text changes. Takes effect at the next redraw; may be
   *  called before `mount`. A second call for one type replaces the first. */
  decorate(blockType: string, tokenize: Tokenize): void;
  /** For tests: how many times a `tokenize` has run. */
  retokenized(): number;
  /** For tests: how many changes the browser made to the editor's DOM that the editor did not. */
  escapes(): number;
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
  })?.ops ?? planEdit(empty, alloc, { kind: "paste", lo: 1, hi: 1, text, sibling: { type: schema.textBlock } }, undefined, undefined, schema)?.txn.ops ?? [];
  return ops.length === 0 ? empty : apply(empty, tx({ origin: "user", peer: "seed", clock: highClock(empty) + 1 }, ...ops));
};

// DELIBERATELY NOT `export type { BlockSpan } from "@zettel/model"`. Task 3's plan
// (pre-Task-7) called for that re-export, but Task 7 split the model's `BlockSpan`
// into `structuralType`/`effectiveType` and dropped the single `type` field this
// local shape still has. `walkBlocks` below is row 2, a separately scheduled
// migration -- it and every one of its own callers here (`blockKeyAt`,
// `boundaryAfterBlock`, the `decorationsProvider` loop) read `.type`, produced by
// an O(record) walk over `effectiveBlockTypes`, not `Reading`. MEASURED, not
// asserted: swapping this interface for the model's re-export and running
// `tsc -b` produces FIVE errors, not zero. Named by SYMBOL rather than line, because
// a line number drifts on the next unrelated edit to this file and goes wrong
// silently, where a symbol that stops existing goes wrong loudly (this exact
// comment carried stale line numbers once already -- see the fix-round history in
// the Task 3 report): `WalkedBlock extends Omit<BlockSpan, "type">` (below) demands
// `structuralType`/`effectiveType` on every value `walkBlocks` pushes into its
// `blocks: WalkedBlock[]` array, and the `MutableWalkedBlock` values it actually
// pushes there have neither ("missing structuralType, effectiveType", both of
// `walkBlocks`'s own `blocks.push(current)` call sites); the `decorationsProvider`
// closure's `block.type` read (its `tokenizers.get(block.type)` lookup) no longer
// resolves ("Property 'type' does not exist"); and `decoration.test.ts`'s two
// `walkBlocks(...)[0]?.type` assertions fail the same way. The re-export would not
// merely misdescribe what `walkBlocks` returns -- it does not compile, in this file
// or its test. This local interface stays until `walkBlocks` itself migrates onto
// `Reading` (row 2); it should die WITH that migration, not be discovered stale by
// a future `tsc -b` failure the way this decision itself was probed.
/** One block's identity (its marker's serialized PositionId -- stable across
 *  edits, since an edit never changes a live marker's own id), effective
 *  blockType, plain text content, and content-start doc offset (the marker's
 *  own offset + 1 -- text immediately follows the marker it belongs to). */
export interface BlockSpan {
  readonly key: string;
  readonly type: string;
  readonly text: string;
  readonly contentStart: number;
}

interface WalkedBlock extends Omit<BlockSpan, "type"> {
  readonly markerOffset: number;
  readonly markerType: string;
}

interface MutableWalkedBlock {
  readonly key: string;
  text: string;
  readonly contentStart: number;
  readonly markerOffset: number;
  readonly markerType: string;
}

const lowerBound = (values: readonly number[], needle: number): number => {
  let lo = 0;
  let hi = values.length;
  while (lo < hi) {
    const mid = lo + Math.floor((hi - lo) / 2);
    if (values[mid]! < needle) lo = mid + 1;
    else hi = mid;
  }
  return lo;
};

// `blockTypeAt()` is the general-purpose point query: it folds every mark and
// resolves every live claim. Calling it once per marker made ordinary typing
// O(blocks * marks), including comment anchors unrelated to block type. This
// batch form preserves its LWW result for every marker while resolving only
// live blockType claims once per projection. Known caller: `walkBlocks` below.
const effectiveBlockTypes = (doc: Doc, blocks: readonly WalkedBlock[]): ReadonlyMap<number, string> => {
  const retired = retiredSet(doc.markOps);
  const markerOffsets = blocks.map((block) => block.markerOffset);
  const winners = new Map<number, MarkOp>();
  for (const op of doc.markOps) {
    if (op.type !== "blockType" || !isLiveClaim(op, retired)) continue;
    const from = resolveAnchor(doc, op.start);
    const to = resolveAnchor(doc, op.end);
    for (let i = lowerBound(markerOffsets, from); i < blocks.length && markerOffsets[i]! < to; i++) {
      const markerOffset = markerOffsets[i]!;
      const previous = winners.get(markerOffset);
      if (previous === undefined || stampCompare(op.id, previous.id) > 0) winners.set(markerOffset, op);
    }
  }
  const out = new Map<number, string>();
  for (const [markerOffset, op] of winners)
    if (op.action === "add" && typeof op.value === "string") out.set(markerOffset, op.value);
  return out;
};

/** Walks `doc.store.runs()` once, in document order, mirroring segment.ts's own
 *  rule for what starts a block: a live marker starts a new block at its
 *  offset; every following live TEXT run (until the next marker) is that
 *  block's content. Islands/inline-objects occupy one offset each but
 *  contribute no text (a decorated block is plain-text-only, same scope as
 *  segment.ts's per-block text). Doc-only, no view/model-mutation: pure read. */
export const walkBlocks = (doc: Doc): BlockSpan[] => {
  const blocks: WalkedBlock[] = [];
  let current: MutableWalkedBlock | null = null;
  let offset = 0;
  for (const r of doc.store.runs()) {
    if (r.deleted) continue; // tombstone: invisible, contributes no live offset
    if (r.kind === "marker") {
      if (current) blocks.push(current);
      current = {
        key: serializePositionId(r.id), text: "", contentStart: offset + 1,
        markerOffset: offset, markerType: r.markerType,
      };
      offset += 1;
      continue;
    }
    if (r.kind === "text") {
      if (current) current.text += r.text;
      offset += r.text.length;
      continue;
    }
    offset += 1; // island / inline-object: one live position, no text contribution
  }
  if (current) blocks.push(current);
  const types = effectiveBlockTypes(doc, blocks);
  return blocks.map(({ markerOffset, markerType, ...block }) => ({
    ...block,
    type: types.get(markerOffset) ?? markerType,
  }));
};

/** Stable marker identity for the block containing a model offset. */
export const blockKeyAt = (doc: Doc, offset: number): string | null => {
  let found: BlockSpan | null = null;
  for (const block of walkBlocks(doc)) {
    if (block.contentStart > offset) break;
    found = block;
  }
  return found?.key ?? null;
};

/** Current insertion boundary immediately after a stable block marker. */
export const boundaryAfterBlock = (doc: Doc, key: string): number | null => {
  const blocks = walkBlocks(doc);
  const index = blocks.findIndex((block) => block.key === key);
  if (index < 0) return null;
  return index + 1 < blocks.length ? blocks[index + 1]!.contentStart - 1 : positionCount(doc);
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
  /** Classes painted over ranges of the document, asked at each redraw, beside `decorate`'s. */
  readonly decorations?: ((doc: Doc) => readonly Decoration[]) | undefined;
  /** Which top-level blocks are drawn, by type; every block when omitted. A block not drawn has no
   *  caret and is not changed. */
  readonly showBlock?: ((blockType: string) => boolean) | undefined;
  /** The handlers a paste asks, in order; `[defaultPaste()]` when omitted: HTML as the views read
   *  it, else plain text. */
  readonly paste?: readonly PasteHandler[] | undefined;
  /** The keymaps, asked in order; none when omitted, which leaves typing, deleting, Enter and undo. */
  readonly keys?: readonly Keymap[] | undefined;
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

  // `decorate()`'s registry -- effective blockType -> tokenize. Callable
  // before OR after mount (see the Editor.decorate doc comment); the
  // decorations provider below reads it live on every project() call, so a
  // tokenizer registered pre-mount is already in effect for the initial
  // render, and one registered post-mount takes effect on the next edit.
  const tokenizers = new Map<string, Tokenize>();
  // Per-block memo: blockKey -> the text `tokenize()` last saw + the ranges it
  // returned. A block whose CURRENT text still matches the cached text is a
  // memo hit (reuse `ranges`, no retokenize) -- this is the incrementality
  // guarantee (retokenized rises only for blocks whose text actually changed
  // since their last tokenize). Entries for blocks no longer in the doc are
  // simply never read again (harmless, bounded by live edit history's block
  // churn -- not pruned, same spirit as other append-only session state here
  // like undoStack).
  const memo = new Map<string, { text: string; ranges: readonly TokenRange[] }>();
  let retokenizedCount = 0;

  // The decorations provider handed to `mount` (Task 4's wiring): walks every
  // block in `d`, and for each one whose effective type has a registered
  // tokenizer, consults the memo -- reusing cached ranges on a text-unchanged
  // hit, else calling `tokenize` and counting a retokenize. Each returned
  // LOCAL range (offsets within the block's own text) is mapped to a real
  // doc-offset `Decoration` via `contentStart + local offset`.
  const decorationsProvider = (d: Doc): readonly Decoration[] => {
    const out: Decoration[] = [];
    for (const block of walkBlocks(d)) {
      const tokenize = tokenizers.get(block.type);
      if (!tokenize) continue;
      const cached = memo.get(block.key);
      let ranges: readonly TokenRange[];
      if (cached && cached.text === block.text) {
        ranges = cached.ranges;
      } else {
        ranges = tokenize(block.text);
        memo.set(block.key, { text: block.text, ranges });
        retokenizedCount++;
      }
      for (const r of ranges) out.push({ from: block.contentStart + r.from, to: block.contentStart + r.to, className: r.className });
    }
    return out;
  };

  const editor: Editor = {
    get peer() { return peer; },
    get schema() { return schema; },
    get doc() { return handle ? handle.getDoc() : seed; },
    mount(el) {
      // Concatenate the tokenizer-driven decorations with the caller's pass-through (if
      // any) -- `buildClassAt` (projection/segment.ts) merges overlapping classNames per
      // offset additively, so this is safe even where both providers cover the same range.
      const consumerDecorations = opts?.decorations;
      const decorations: (doc: Doc) => readonly Decoration[] = consumerDecorations
        ? (d) => [...decorationsProvider(d), ...consumerDecorations(d)]
        : decorationsProvider;
      const mountOpts: {
        peer: string;
        decorations: (doc: Doc) => readonly Decoration[];
        alloc?: Allocator;
        showBlock?: (blockType: string) => boolean;
        onSkip?: SkipSink;
        paste: readonly PasteHandler[];
        schema: Schema;
        views: readonly View[];
        keys: readonly Keymap[];
      } = { peer, decorations, schema, views, keys: opts?.keys ?? [], paste: opts?.paste ?? [defaultPaste()] };
      mountOpts.alloc = alloc;
      if (opts?.showBlock !== undefined) mountOpts.showBlock = opts.showBlock;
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
    blockHandleAt(offset) {
      const d = need().getDoc();
      const m = d.store.blockAt(offset);
      return m === null ? null : serializePositionId(m);
    },
    resolveBlockHandle(token) {
      return resolveBlock(need().getDoc(), parsePositionId(token));
    },
    destroy() { handle?.destroy(); handle = null; },
    decorate(blockType, tokenize) { tokenizers.set(blockType, tokenize); },
    retokenized() { return retokenizedCount; },
    escapes() { return need().escapes(); },
  };
  return editor;
};

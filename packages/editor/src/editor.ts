import { createAllocator, marker, sumTree, serializePositionId, parsePositionId, resolveBlock, isLiveClaim, stampCompare, resolveAnchor, retiredSet, positionCount, createSchema, defaultDefinitions, canonicalJson, apply, tx, highClock, pidEquals, type Doc, type MarkOp, type Op, type Transaction, type Allocator, type SkipSink, type PositionId, type Schema, type MarkDef } from "@zettel/model";
import { mount, viewsOf, declaredViews, planEdit, defaultViews, defaultKeys, defaultPaste, todoSiblings, toggleMark, setMark, toggleList, toggleTodoList, wrapInDetails, setBlockType, toHtml as viewToHtml, type MountHandle, type CommitOrigin, type PasteHandler, type Sel, type ActiveSelection, type ActiveMarks, type View, type Command, type Keymap, type BlockHandle, type Edit, type EditorState } from "@zettel/view-dom";
import type { Decoration } from "@zettel/projection";
import { toMarkdown as markdownOf } from "@zettel/markdown";
import { table } from "@zettel/island-table";
import { figure, file } from "@zettel/island-figure";
import { markdownTyping } from "./markdown-typing.js";
import { markdownPaste, landMarkdown } from "./markdown-paste.js";

// A tokenizer's own local ranges -- offsets WITHIN the block's plain text, not doc
// offsets. `editor.decorate`'s provider (below) maps these to real `Decoration`s
// (doc-offset [from,to) + className) once per block, via each block's content-start
// offset (the marker's own offset + 1).
export type TokenRange = { readonly from: number; readonly to: number; readonly className: string };
export type Tokenize = (text: string) => readonly TokenRange[];

export interface Editor {
  readonly peer: string;
  /** The schema this editor reads and edits against. */
  readonly schema: Schema;
  readonly doc: Doc;
  mount(el: HTMLElement): Editor;
  type(text: string): void;
  bold(): void;
  italic(): void;
  underline(): void;
  strikethrough(): void;
  // Toggles the inline `code` mark over the selection, or arms it at a collapsed
  // caret so the next typed characters carry it — the same contract as bold()
  // and italic(), which is why it is named for the mark rather than for the
  // gesture (`code`, not `toggleCode`: this is a sibling of bold/italic, not of
  // toggleList). A host can bind Cmd/Ctrl+E to it.
  code(): void;
  link(url: string | null): void;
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
  toggleList(): void;
  todoList(): void;
  /** Wrap the selected blocks in one native details disclosure. */
  details(): void;
  // Turns the selected blocks into the schema's block `type` (e.g. "paragraph", "heading",
  // "heading-2") through the `setBlockType` command; nothing for a name the schema does not hold.
  setBlockType(type: string): void;
  selectAll(): void;
  undo(): void;
  redo(): void;
  // Commands IN (the mount transaction seam): re-exposes
  // MountHandle.dispatch (see @zettel/view-dom's mount.ts) -- commits a
  // caller-built op (or ops) through the real commit/history/render/selection
  // loop, as one undo unit. The seam a collaboration client (or any code
  // driving the editor programmatically -- e.g. a structural table op)
  // targets instead of re-implementing the doc/commit loop beside the editor.
  // `opts.select` names where the caret belongs afterwards, in POST-commit offsets.
  // Omit it only when the op leaves the positions before the caret untouched: without
  // it the mount preserves the caret's stale NUMBER, which after a structural op lands
  // in whatever now occupies that offset (see mount.ts's dispatch).
  //
  // Typed `Sel` (Pin 1, closing the KNOWN CARRY-IN this slice's Task 3 deliberately left
  // open): this was an inline `{ lo, hi }` -- a TYPE-level instance of the same drop channel
  // as mount.ts's old `resolveRange()`/`debugSnapshotCaretAsAnchor` annotations, since this
  // method is a pure pass-through (`dispatch(op, opts) { need().dispatch(op, opts); }`,
  // below) to MountHandle.dispatch, which already accepts `{ select?: Sel }`. No caller
  // passes a `backward`-carrying Sel through this seam today, so this is a widening with no
  // behavioral diff -- but the old narrower type would silently strip `backward` off a
  // caller that started supplying it, exactly the hazard Pin 1 exists to close.
  dispatch(op: Op | readonly Op[], opts?: { select?: Sel }): void;
  /** Commit a structural op against the outer document even when focus is inside an island slot. */
  dispatchRoot(op: Op | readonly Op[], opts?: { select?: Sel }): void;
  // Transactions OUT (the mount transaction seam): re-exposes
  // MountHandle.onCommit -- fires once per LOCAL commit (edit/dispatch/undo/redo)
  // with the exact committed Transaction + its origin. See mount.ts's onCommit doc
  // comment for the full contract (no echo for applyExternal, re-entrancy queueing).
  onCommit(listener: (txn: Transaction, meta: { origin: CommitOrigin }) => void): () => void;
  // Transactions IN (the mount transaction seam): re-exposes
  // MountHandle.applyExternal -- integrates a peer's transaction(s) into the
  // local doc: applies the ops, re-renders once, preserves the local caret,
  // advances the id clock (so a later local undo still dominates an
  // overlapping same-peer remote op), and adds NO History entry (no local
  // undo unit) and does NOT fire onCommit (no echo). See mount.ts's
  // applyExternal doc comment for the full contract.
  applyExternal(txn: Transaction | readonly Transaction[]): void;
  // Re-exposes MountHandle.observeIds -- advance the id
  // clock past every id `txn` carries, WITHOUT applying, rendering, or notifying.
  observeIds(txn: Transaction | readonly Transaction[]): void;
  // Re-exposes MountHandle.isComposing -- the ONE
  // authority on "is a composition open right now", reaching mount's own composition gate.
  // No consumer of this editor may keep its own tracker of composition state; this is the
  // read side, and mount's own private compositionstart/compositionend listeners are the
  // only write side. See mount.ts's isComposing doc comment for the full contract.
  isComposing(): boolean;
  subscribe(listener: () => void): () => void;
  // Re-render the current Doc and decoration providers without producing a transaction.
  refresh(): void;
  // The live DOM Selection as a `[from, to)` MODEL-offset range, or null when there is no
  // resolvable selection (the production selection->model-offset seam --
  // re-exposes MountHandle.selectionOffsets). This is the production path from a live
  // Selection to a model offset a consumer building a comment op needs (buildComment's
  // `[from, to)`), replacing the TEST/DEBUG-ONLY debugResolveDomPoint the seam-demo page
  // could not reach (createEditor keeps its MountHandle private). A collapsed caret resolves
  // to from === to (never null). A selection inside a table cell returns null -- the same
  // Minor nested-host limitation as applyExternal's caret snapshot (see mount.ts).
  selectionOffsets(): { from: number; to: number; backward?: boolean } | null;
  /** The selection in its owning host's local offsets; carries a non-empty path in island slots. */
  activeSelection(): ActiveSelection | null;
  /** Effective inline marks and block type at the active root or nested-host selection. */
  activeMarks(): ActiveMarks;
  destroy(): void;
  // A URL-safe handle for the block whose marker most closely precedes
  // `offset` (the nearest STRICTLY preceding marker -- see @zettel/model's
  // store.blockAt). `offset` sits AT the implicit head block when no marker
  // precedes it (e.g. offset 0, always -- nothing is ever strictly before
  // the very first position): that block is unlinkable, so this returns
  // null rather than a handle. Use `resolveBlockHandle` to turn the handle
  // back into a live position later.
  blockHandleAt(offset: number): string | null;
  // Resolve a block handle minted by `blockHandleAt` against the CURRENT
  // doc. {exact:true} -> the block is still live, `position` is its offset
  // now. {exact:false} -> the block existed and died (merge/delete);
  // `position` is the collapse point. null -> this id was never in the doc.
  // A MALFORMED token (fails `parsePositionId`, e.g. bad base64 or a
  // non-canonical counter) THROWS rather than returning null -- callers
  // handling untrusted/foreign tokens must guard for that separately.
  resolveBlockHandle(token: string): { position: number; exact: boolean } | null;
  // Registers `tokenize` as the paint-decoration source for every block whose
  // EFFECTIVE blockType (blockTypeAt mark ?? the marker run's own markerType)
  // equals `blockType`. Callable BEFORE mount (stored in a map the mount-time
  // decorations provider reads) or after -- either way it takes effect on the
  // NEXT project() call (initial mount, or the next syncDom re-project if
  // called post-mount). Registering again for the same blockType replaces the
  // prior tokenizer.
  decorate(blockType: string, tokenize: Tokenize): void;
  // Cumulative count of per-block `tokenize()` calls across this editor's
  // lifetime (mount + every edit) -- the memo-miss counter. A single-block
  // edit must raise this by exactly 1 (that block's cached text no longer
  // matches); an edit that never dirties a decorated block's text -- a mark
  // toggle, a caret move, an edit to a block with no registered tokenizer --
  // must leave it unchanged. This is the load-bearing retokenized<=dirty gate.
  retokenized(): number;
  // TEST/DEBUG ONLY, mirrors MountHandle.escapes() -- see its doc comment in
  // @zettel/view-dom's mount.ts. Exposed here so decoration tests can assert
  // a decorated caret's typing never slips a DOM mutation past our control.
  escapes(): number;
}

const genPeer = (): string =>
  (typeof crypto !== "undefined" && "randomUUID" in crypto) ? crypto.randomUUID() : `peer-${Math.random().toString(36).slice(2)}`;

export const builtinViews: readonly View[] = [...defaultViews, table, figure, file];

// The default vocabulary plus the definitions of `views` it does not already hold: what
// `createEditor` reads and edits against when no schema is passed. A listed definition named like
// a default must equal it; a host that declares one differently passes its own schema.
const schemaFor = (views: readonly View[]): Schema => createSchema({
  name: "zettel-default", version: 1, textBlock: "paragraph",
  use: [defaultDefinitions, ...views.map((v) => v.definition).filter((d) => {
    const held = defaultDefinitions.find((x) => x.kind === d.kind && x.name === d.name);
    if (held && canonicalJson(held) !== canonicalJson(d)) throw new Error(`createEditor: ${d.kind} "${d.name}" is declared differently from the default: pass a schema`);
    return !held;
  })],
});

// The schema of the built-in views.
export const editorSchema: Schema = schemaFor(builtinViews);

// The views and schema a host's options name. Views omitted with no schema -> `builtinViews`;
// with a schema -> the default views it declares. Schema omitted -> the default vocabulary plus
// the definitions of `views` (`editorSchema` when `views` is omitted too).
const vocabulary = (opts?: { schema?: Schema | undefined; views?: readonly View[] | undefined }): { views: readonly View[]; schema: Schema } => ({
  views: opts?.views ?? (opts?.schema ? declaredViews(opts.schema, defaultViews) : builtinViews),
  schema: opts?.schema ?? (opts?.views ? schemaFor(opts.views) : editorSchema),
});

/** The document as HTML, drawn as output by the views an editor with the same `schema` and `views`
 *  draws. NOT sanitised: the HTML is what the views draw, and a view that writes attributes or
 *  elements from document data is responsible for them. */
export const toHtml = (doc: Doc, opts?: { schema?: Schema | undefined; views?: readonly View[] | undefined }): string => viewToHtml(doc, vocabulary(opts));

/** The document as Markdown, read against `schema` (`editorSchema` when omitted). `writers` spell the
 *  host's own blocks and marks; what has no spelling is told to `onSkip`. */
export const toMarkdown = (doc: Doc, opts: Omit<Parameters<typeof markdownOf>[1], "schema"> & { readonly schema?: Schema | undefined } = {}): string => markdownOf(doc, { ...opts, schema: opts.schema ?? editorSchema });

// A doc holding one empty block of the schema's text block type, so there is somewhere to type.
const emptyDocFor = (peer: string, schema: Schema): Doc => ({ store: sumTree([marker({ peer, counter: 0 }, schema.textBlock)]), markOps: [] });

/** The document a paste of `html` into an empty editor made with the same `schema` and `views`
 *  makes: read by the views' `fromHtml` as a rich paste is, and HTML that is not rich as its text
 *  (not as Markdown; a script's, style's, noscript's or template's source is no text, a `<br>` a
 *  line break), all whitespace as nothing.
 *  The editor's empty block is replaced (it stays in the store, deleted). Ids are the peer
 *  "seed"'s, so the same input gives the same document. Needs a `document`; mounts nothing. */
export const fromHtml = (html: string, opts?: { schema?: Schema | undefined; views?: readonly View[] | undefined }): Doc => {
  const body = new DOMParser().parseFromString(html, "text/html").body;
  for (const el of body.querySelectorAll("script, style, noscript, template")) el.remove();
  for (const br of body.querySelectorAll("br")) br.replaceWith("\n");
  const text = body.textContent;
  return pasted(opts, (state) => defaultPaste({ siblingAttrs: todoSiblings })({ html, text }, state), text.trim() && text);
};

/** The document a paste of `markdown` into an empty editor made with the same `schema` and `views`
 *  makes, read as `markdownPaste` reads recognised Markdown, whether a paste would recognise it or
 *  not. As `fromHtml`, otherwise. */
export const fromMarkdown = (markdown: string, opts?: { schema?: Schema | undefined; views?: readonly View[] | undefined }): Doc =>
  pasted(opts, (state) => landMarkdown(state, markdown), "");

// What `read` makes at the caret of an empty editor's one block, committed; `text` landed as a
// paste no handler claims when `read` returns null.
const pasted = (opts: Parameters<typeof vocabulary>[0], read: (state: EditorState) => Edit | null, text: string): Doc => {
  const { schema, views } = vocabulary(opts);
  const empty = emptyDocFor("seed", schema), alloc = createAllocator("seed", 1);
  const block: BlockHandle = { id: { peer: "seed", counter: 0 }, type: schema.textBlock, attrs: {}, text: "", length: 0, isEmpty: true, parent: undefined, children: [] };
  const ops = read({
    doc: empty, schema, views: viewsOf(schema, views), selection: { kind: "cursor", block, offset: 0 },
    block: (id) => pidEquals(id, block.id) ? block : undefined,
    id: (count) => alloc.alloc(count ?? 1)[0]!,
    after: () => { throw new Error("@zettel/editor: a paste read without an editor cannot look ahead"); },
  })?.ops ?? planEdit(empty, alloc, { kind: "paste", lo: 1, hi: 1, text, sibling: { type: schema.textBlock } }, undefined, undefined, schema)?.txn.ops ?? [];
  return ops.length === 0 ? empty : apply(empty, tx({ origin: "user", peer: "seed", clock: highClock(empty) + 1 }, ...ops));
};

// One block's identity (its marker's serialized PositionId -- stable across
// edits, since an edit never changes a live marker's own id), effective
// blockType, plain text content, and content-start doc offset (the marker's
// own offset + 1 -- text immediately follows the marker it belongs to).
//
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

// Walks `doc.store.runs()` once, in document order, mirroring segment.ts's own
// rule for what starts a block: a live marker starts a new block at its
// offset; every following live TEXT run (until the next marker) is that
// block's content. Islands/inline-objects occupy one offset each but
// contribute no text (a decorated block is plain-text-only, same scope as
// segment.ts's per-block text). Doc-only, no view/model-mutation: pure read.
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

// Create an editor. `opts.peer` defaults to a fresh opaque id.
export const createEditor = (opts?: {
  peer?: string;
  doc?: Doc;
  // The loop observes its starting doc into whichever allocator it holds. Pass one only to share
  // it between sibling editors under one peer name; inserted ids must come from it.
  alloc?: Allocator;
  // Skip-sink pass-through (Task 5b), threaded to view-dom `mount`'s `onSkip` opt ->
  // createTxnLoop's `onSkip` (see txn-loop.ts). Omitted -> silent, byte-identical to prior
  // behavior. One sink for both Task 5's hook-containment (`hook-threw`) and a peer transaction's
  // model-level skips integrated via `applyExternal` -- the seam `editor.dispatch`/a host's
  // peer-txn fold-in both go through.
  onSkip?: SkipSink;
  // Pass-through to core view-dom `mount`'s own `decorations` option (see mount.ts) --
  // NOT a new view-dom surface, just re-exposing the existing one at this layer. Runs
  // ALONGSIDE `decorate()`'s per-blockType tokenizer decorations (below): both are
  // consulted on every project() call and their `Decoration`s are concatenated, so a
  // consumer can drive arbitrary-offset decorations (e.g. highlights keyed
  // off live mark state, which isn't expressible as a per-blockType plain-text tokenizer)
  // without losing `decorate()`'s existing paint-decoration mechanics.
  decorations?: (doc: Doc) => readonly Decoration[];
  // Pass-through to core view-dom `mount`'s own `showBlock` option (see mount.ts for the full
  // contract) -- NOT a new view-dom surface, just re-exposing the existing one at this layer.
  // A VIEW filter over top-level blockTypes: a rejected block is not rendered, has no DOM and
  // no caret, and its model offsets are untouched (block offsets come from each block's own
  // marker id, never from tree order). Omitted -> every block renders, unchanged.
  showBlock?: (blockType: string) => boolean;
  // Pass-through to core view-dom `mount`'s own `paste` option: the handlers a paste asks, in
  // order. Omitted -> `[markdownPaste, defaultPaste({ siblingAttrs: todoSiblings })]`: rich HTML,
  // else recognised Markdown, else plain text (`markdownPaste` returns null beside rich HTML);
  // lines pasted beside a todo item are todos.
  paste?: readonly PasteHandler[];
  // Pass-through to core view-dom `mount`'s own `schema` option: the vocabulary the surface reads
  // and edits against. Reading, the rendering of structure, split, repair, plain paste and mark
  // edge rules follow it; the default `keys` are the default vocabulary's commands and name its
  // types. Rich paste writes a block type the schema does not know as its text block. Omitted -> the default vocabulary plus the definitions of `views` (`editorSchema`
  // when `views` is omitted too). Passed -> used as given, and it must declare every listed
  // entry exactly (`mount` throws otherwise).
  schema?: Schema;
  // The views passed to `mount`. Omitted with no `schema` -> `builtinViews`. Omitted with a
  // `schema` -> the default views that schema declares, so its islands draw as the placeholder
  // until listed. Passed -> exactly these: a list without `defaultViews`
  // draws no bold, link or mention, though they can still be written, and reads none of them
  // from pasted HTML (a view's `fromHtml` is what reads); `[...builtinViews, mine]` adds to the
  // built-ins.
  views?: readonly View[] | undefined;
  // Pass-through to core view-dom `mount`'s own `keys` option. Omitted -> `markdownTyping`, then
  // `defaultKeys`. Passed -> exactly these: keys without `markdownTyping` close the typing rules.
  keys?: readonly Keymap[];
}): Editor => {
  // Editor is the "batteries" layer: unlike core view-dom's mount() (island-agnostic), createEditor
  // passes the built-in views when the host names neither a schema nor views, so a consumer
  // using `@zettel/editor` gets working islands out of the box.
  const { views, schema } = vocabulary(opts);
  const peer = opts?.peer ?? genPeer();
  const alloc = opts?.alloc ?? createAllocator(peer, 1);
  const seed: Doc = opts?.doc ?? emptyDocFor(peer, schema);
  let handle: MountHandle | null = null;
  let rootEl: HTMLElement | null = null;

  const need = (): MountHandle => {
    if (handle === null) throw new Error("@zettel/editor: call editor.mount(el) before editing");
    return handle;
  };
  // The schema's own definition of a mark, when it declares the mark's value as `value`.
  const valued = <V extends MarkDef["value"]>(mark: MarkDef | undefined, value: V): mark is MarkDef<V> => mark !== undefined && mark.value === value;
  // Toggles the schema's plain mark `name`; nothing when the schema declares none.
  const toggle = (name: string): void => {
    const h = need(), mark = schema.mark(name);
    if (valued(mark, undefined)) h.run(toggleMark(mark));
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
      } = { peer, decorations, schema, views, keys: opts?.keys ?? [markdownTyping, ...defaultKeys], paste: opts?.paste ?? [markdownPaste, defaultPaste({ siblingAttrs: todoSiblings })] };
      mountOpts.alloc = alloc;
      if (opts?.showBlock !== undefined) mountOpts.showBlock = opts.showBlock;
      if (opts?.onSkip !== undefined) mountOpts.onSkip = opts.onSkip;
      handle = mount(el, seed, mountOpts);
      rootEl = el;
      return editor;
    },
    type(text) { need().insertText(text); },
    bold() { toggle("bold"); },
    italic() { toggle("italic"); },
    underline() { toggle("underline"); },
    strikethrough() { toggle("strikethrough"); },
    code() { toggle("code"); },
    link(url) { const h = need(), mark = schema.mark("link"); if (valued(mark, "string")) h.run(setMark(mark, url || null)); },
    run(command) { return need().run(command); },
    select(selection) { need().select(selection); },
    get state() { return need().state() ?? undefined; },
    toggleList() { need().run(toggleList); },
    todoList() { need().run(toggleTodoList); },
    details() { need().run(wrapInDetails); },
    setBlockType(type) { const h = need(), block = schema.block(type); if (block !== undefined) h.run(setBlockType(block)); },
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
    activeMarks() { return need().activeMarks(); },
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

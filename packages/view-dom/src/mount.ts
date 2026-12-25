import { apply, canonicalJson, ROOT, positionCount, positionIdAt, attributesAt, addMark, removeMark, tx, offsetOf, marker, spliceAt, pidEquals, docAtPath, anchorAt, resolveAnchor, islandReadingOf, readingOf, recordHint, setIslandAttr, serializePositionId, type Doc, type PositionId, type Op, type Transaction, type Path, type Anchor, type Allocator, type SkipSink, type Reading, type BlockInfo, type HintLink, type Schema, type AttrTypes, type MarkDef } from "@zettel/model";
import { project, projector, type Decoration, type ProjTree, type ChildNode } from "@zettel/projection";
import { placesOf, type Place } from "@zettel/projection/internal";
import { redraw } from "./reconcile.js";
import { GROUP, NEAR, markNear, type Grouping, type GroupPass } from "./groups.js";
import { offsetToDomPoint, domPointToOffset, findBlock, inBlock } from "./selection.js";
import { intentOf, rangeFullyMarked, planEdit, isComposition, keptMarker, kindAt, type Intent } from "./input.js";
import { defaultPaste } from "./default-paste.js";
import { targetRangeToModel, type StaticRangeLike } from "./range.js";
import { chooseRange } from "./valve.js";
import { viewOwned, zid, inlineObjectElements, kidsOf, elementsOf, islandRegions, slotPath, viewsByType, fitting, type OffsetMap, type OffsetMapEntry } from "./render.js";
import { keyOf, type BlockHandle, type Command, type Edit, type EditPoint, type EditorState, type Keymap, type PasteHandler, type Point, type EditorSelection } from "./commands.js";
import { blockTextOf, blockModelTextOf } from "./block-text.js";
import { invertBlockText } from "./invert.js";
import type { View } from "./islands/island-view.js";
import { createCompositionGate, type CompositionGate } from "./composition.js";
// The DOM-free transaction loop: mount.ts calls INTO
// txn-loop.ts, never the reverse -- see txn-loop.purity.test.ts's grep gate. `CommitOrigin`
// is re-exported here (index.ts's existing surface) so nothing outside this package needs
// to know the type moved.
import { createTxnLoop, type TxnLoop, type CommitOrigin } from "@zettel/editor-core";
export type { CommitOrigin } from "@zettel/editor-core";

// The caret lives here, view-side, never on the document. `backward` absent means forward, so a
// computed Sel is right by construction; only a selection a person made carries it, and every
// site that rebuilds a Sel must keep it.
/** A selection as document offsets, from `lo` to `hi`: a caret when they are equal, and
 *  `backward` when it was made from its end. A host passes one as `dispatch`'s `select` to say
 *  where the selection goes after an op. */
export interface Sel {
  /** The offset where it starts. */
  lo: number;
  /** The offset where it ends; `lo` for a caret. */
  hi: number;
  /** Set when it was made from its end. */
  backward?: boolean;
}
// A binding's caret-restoration seam: the ONE host + writeSelection an undo
// unit's selection offsets belong to. `selBefore`/`selAfter` on an UndoUnit are
// in the PUSHING binding's slot-local offset space, so on undo/redo the caret
// MUST be restored through the binding that pushed it -- never the ACTING
// binding (the one whose host currently holds the DOM selection), which after a
// cross-host undo is a DIFFERENT host with a DIFFERENT map. See doHistory's
// restoreSel below. For a table-less (single-binding) doc, owner === the root
// binding for every unit, so this is byte-identical to the pre-fix behavior.
// One exception: a change made through one host with the caret in another (a root change with the
// caret in a table cell; a view's attribute change anywhere) is owned by the caret's host (mount's
// heldCaretOwner), which restores the caret from anchors held in its text and ignores the unit's offsets.
interface SelWriter {
  host: HTMLElement;
  writeSelection: (sel: Sel) => void;
}
// The view's own mirror of one History undo UNIT (history.ts's topUnitToUndo): a
// coalesced burst of edits shares one `group` and hence one entry here,
// carrying exactly the selection data the engine must never see. `owner` tags
// which binding's offset space `selBefore`/`selAfter` live in (see SelWriter); `ownerBefore`
// differs only when the change moved the caret to another host (a named selection made from a
// cell), and restores `selBefore`.
interface UndoUnit {
  group: string;
  selBefore: Sel;
  selAfter: Sel;
  owner: SelWriter;
  ownerBefore: SelWriter;
}

// `CommitOrigin` -- who "caused" a committed transaction -- now lives in txn-loop.ts
// (re-exported above) alongside the loop it's threaded through.

/** The selection as offsets in the document that holds it: the outer document, with an empty
 *  `path`, or an island's slot (a table cell, say), whose document `path` names. Read it where a
 *  selection inside a slot counts; `selectionOffsets()` answers null there instead. */
export interface ActiveSelection {
  /** The offset where it starts. */
  readonly from: number;
  /** The offset where it ends; `from` for a caret. */
  readonly to: number;
  /** Set when it was made from its end. */
  readonly backward?: boolean;
  /** The slot whose document holds it; empty for the outer document. */
  readonly path: Path;
}

// `BlockInfo` is now THE MODEL'S -- `Reading.blockInfo` returns it, and this file used to
// declare a structurally identical twin next to the function that built one by hand. Two
// identical declarations of the same fact is a drift waiting to happen, and the hand-built
// half is deleted. Re-exported under its old name so `mount.ts` keeps the
// surface its importers already have.
export type { BlockInfo } from "@zettel/model";

// The marker question -- "what are THIS marker's effective blockType and parent" -- answered by
// `Reading.blockInfo`. This used to fold mark space by hand: `attributesAt` at the marker's own
// offset, plus `[...doc.store.runs()].find(...)` to fetch the marker RUN underneath -- for an id
// it had just been HANDED, and whose bound its own caller had already computed via `store.blockAt`
// and thrown away. That made every `beforeinput` O(document), and `hasChildBlocks` (which called
// this once per marker) O(document^2). `Reading.blockInfo` answers the same question off the marker
// index, in the claims standing on that ONE marker and nothing else.
//
// ONE BEHAVIOUR CHANGE, DELIBERATE: for a DELETED marker the old body returned a FABRICATED
// non-null `BlockInfo` -- the `find` skipped deleted runs, so `run` was `undefined` and `type`
// fell back to `"paragraph"` (or to whatever live `blockType` mark stood at the dead marker's
// collapse point) with `parent` "root". That is a block description for a marker that has no
// block. `Reading.blockInfo` returns `null` there, which is what every caller in this file
// already treats as "no block": each one is `if (info === null) return`/`continue`-shaped, so a
// dead marker now declines the operation instead of routing it at a fabricated paragraph-at-root.
// See `offsetOf` -- NOT a liveness test; it hands back a live collapse point for a dead id
// (store.ts:22) -- and reading.ts's `blockInfo` contract, which gates on the index's own
// `run.deleted`.
export const blockInfoForMarker = (reading: Reading, markerId: PositionId): BlockInfo | null =>
  reading.blockInfo(markerId);

// ONE ENTRY of `MountHandle.divergence()`'s result, discriminated by `kind` -- REQUIRED, not
// optional (an optional discriminant that a rebuild drops still type-checks against a two-
// field object, which is exactly the failure this codebase has already paid for once).
//
// "diverged": the block WAS checked -- `blockTextOf` read the DOM, `blockModelTextOf` read
// the Doc, and they disagree. Both strings are trustworthy; both are reported.
//
// "unchecked": the block's recorded OffsetMap no longer describes its live DOM
// structure (`mapIsStaleFor` -- Gboard's mid-composition node split), so `blockTextOf` would
// read the OLD recorded node(s) and come back short/wrong -- not a real DOM/model
// disagreement, a stale bookkeeping artifact. Silently SKIPPING such a block from the result
// would make `divergence() === []` ambiguous: it could mean "every block agrees" OR "some blocks were never actually checked" -- and the
// stale-map window is NOT instantaneous (see onCompositionEnd's STALE-MAP GUARD comment: the
// composed text sits uncommitted in the DOM until the next reconcile), so an owner reading
// `[]` off a phone during exactly that window would wrongly conclude the edit recovered.
// "unchecked" makes that window a VISIBLE, distinct answer instead of silence. It carries
// only `modelText` -- the one honestly-computable side (`blockModelTextOf` reads the Doc
// directly and is unaffected by DOM staleness) -- and omits `domText` rather than fabricate a
// string this oracle cannot vouch for.
export type DivergenceEntry =
  | { readonly kind: "diverged"; readonly blockId: string; readonly domText: string; readonly modelText: string }
  | { readonly kind: "unchecked"; readonly blockId: string; readonly modelText: string };

/** What a test reads of a mount: its counters and debug hooks, reached through
 *  `@zettel/view-dom/testing`'s `probe(handle)`, never through the handle a host holds. */
export interface MountProbe {
  escapes(): number;
  composedMutations(): number;
  crossBlockDeclines(): number;
  staleMapDeclines(): number;
  bailed(): number;
  fallbacks(): number;
  flushedEnters(): number;
  multiRange(): number;
  /** How many states have been built at the live selection for commands to read. */
  states(): number;
  /** How many drawn blocks commands' block handles have read to find where blocks are drawn. */
  placeVisits(): number;
  touched(): number;
  removed(): number;
  // Real Chromium
  // beforeinput's getTargetRanges() self-normalizes a container-addressed
  // (element, k) selection down to an equivalent text-node range BEFORE
  // mount ever sees it (verified empirically: typing at a live (ul,1)
  // Selection dispatches beforeinput with getTargetRanges()[0].startContainer
  // already a #text node, even though window.getSelection() itself still
  // reports the raw (ul,1) point) -- so no real keystroke can exercise
  // selection.ts's container-addressed child-descent branch end-to-end
  // through the normal event path in an e2e test. This accessor calls the
  // SAME domPointToOffset mount.ts's own onInput/resolveRange use, against
  // this instance's live `doc`/`map`, so an e2e test can drive the real
  // descent logic directly with a genuine container-addressed DOM point
  // (e.g. the `<ul>` element itself at a child index) without needing a
  // browser code path that normalizes it away first. See
  // ../e2e/nested.e2e.ts's container-addressed regression-guard test.
  debugResolveDomPoint(node: Node, offset: number): number;
  // Returns the
  // per-cell reconcile diagnostics for the nested-host binding whose slot-Path key
  // equals `key` (mount's `pathKey`, which for a table cell is `islandZid|rowZid|colZid`
  // -- the same string `ctx.slot` stamps as the region's `data-z-slot`), or undefined if no
  // such live binding exists. Lets a test assert a cell edit's incremental discipline
  // (touched/removed) and the host element it owns without exposing the mount-owned
  // nested-host binding map itself.
  debugCell(key: string): { touched(): number; removed(): number; host: HTMLElement } | undefined;
  // Exercises the
  // module-internal snapshotCaretAsAnchor/restoreCaretFromAnchor pair
  // directly, so a test can drive the three-row gate (an edit landing
  // before/inside/after the caret/selection) without going through
  // `applyExternal` (which is what actually calls these in production).
  debugSnapshotCaretAsAnchor(): { lo: Anchor; hi: Anchor; backward?: boolean } | null;
  debugRestoreCaretFromAnchor(snap: { lo: Anchor; hi: Anchor; backward?: boolean }, doc: Doc): Sel;
  // Drives `writeSelection` directly with a caller-built `Sel`, bypassing
  // every rebuilder between a gesture and the write seam. Without this seam a test proving
  // "writeSelection preserves direction" would have to route through a rebuilder that might
  // drop the `backward` flag -- conflating two different defects into one test. This
  // isolates the write seam itself.
  debugWriteSelection(sel: Sel): void;
  // Exposes the
  // composition gate's own state (composition.ts) so mount.composition.test.ts can
  // assert the buffered/drained counts directly, separately from the doc content.
  compositionState: { composing(): boolean; drained(): number };
  // The selection handlers the one document listener calls: one per live binding.
  selectionHandlers(): number;
}

// Each handle `mount` made, and its probe. Module-private: the handle carries no path to it.
const probes = new WeakMap<MountHandle, MountProbe>();
/** The probe of a handle `mount` made; throws for any other object. It still answers after
 *  `destroy()`: the counters keep their last values. */
export const probeOf = (handle: MountHandle): MountProbe => {
  const found = probes.get(handle);
  if (found === undefined) throw new Error("probe: not a handle mount made");
  return found;
};

export interface MountHandle {
  getDoc(): Doc;
  // THE DIVERGENCE ORACLE: does the DOM still say what the model says, per block?
  // The probe's counters (`@zettel/view-dom/testing`) answer "did something happen"; this answers "did we end up
  // right" -- the question the composition inverter actually has to get correct. Empty
  // means EVERY block was checked and every one agreed -- see DivergenceEntry's own comment
  // for why that is now a REQUIRED discriminant rather than an assumption: a stale-map block
  // is reported as "unchecked", never silently dropped, so `[]` stays unambiguous.
  //
  // A QUERYABLE CAPABILITY, not a private assertion: a host classifying foreign hands on the
  // DOM (extensions, translation, dictation) can call this rather than build its own. Keep it
  // callable and keep its shape stable.
  //
  // Names the block and its available strings, not a count: the reading that matters is
  // taken on a phone by someone who will not be running a debugger, so a nonzero result has
  // to be self-explanatory when pasted.
  //
  // ROOT-BINDING-ONLY (same limitation as selectionOffsets):
  // reports the root host's own blocks, not a nested editing host's (a table cell's). A
  // consumer that inherits this oracle for a nested host's blocks does not yet have that
  // scope -- this is disclosed, not silently narrowed.
  divergence(): DivergenceEntry[];
  undo(): void;
  redo(): void;
  /** Applies `command` to the live selection; whether it returned an edit. Called from inside
   *  another change (an `onCommit` listener), it runs after that change and returns false. */
  run(command: Command): boolean;
  /** Puts the selection where a command's returned `selection` would put it: in the root document
   *  when it holds the block, else in the binding holding the selection (an island's slot). */
  select(selection: NonNullable<Edit["selection"]>): void;
  /** What `run` hands a command at the live selection; null when there is none. */
  state(): EditorState | null;
  insertText(text: string): void;
  // Commands IN (the mount transaction seam): commit an arbitrary,
  // caller-built op (or ops) through the SAME commit -> history -> render ->
  // selection loop typing and `run` use -- one compound
  // transaction, one undo unit. Unlike insertText/run, dispatch has no
  // planEdit-computed caretAfter (an arbitrary op doesn't come with one), so
  // its selection policy is documented at the call site (see `dispatch`
  // below): preserve the current caret/selection if it's still a valid
  // offset pair in the post-commit doc, else clamp to the doc's live end.
  // `dispatch` commits in the binding holding the selection: an op `apply` skips there (a table change
  // with the caret in a cell) throws `commit refused` and changes nothing. `dispatchRoot` commits at the root.
  dispatch(op: Op | readonly Op[], opts?: { select?: Sel }): void;
  /** Commit a caller-built op against the outer document even while a nested island slot owns focus. */
  dispatchRoot(op: Op | readonly Op[], opts?: { select?: Sel }): void;
  // Transactions OUT (the mount transaction seam): fires once per LOCAL commit
  // -- edit, dispatch, undo, or redo -- with the EXACT `Transaction` just committed to
  // history and its `origin`. This is the collab client's broadcast/persist channel;
  // `origin` lets it skip re-broadcasting a transaction it just received back from
  // itself. Distinct from `subscribe()` (a bare change-ping, no txn): `applyExternal`
  // fires `subscribe` (the UI must repaint) but deliberately does NOT fire
  // `onCommit` -- echoing a remote transaction back onto this channel would loop it back
  // onto the wire. Fired AFTER this commit's render (syncDom), same choke point as
  // `notify` -- see notify()'s own ORDERING NOTE.
  // Re-entrancy: a listener may synchronously call `dispatch` (a bot
  // auto-responder, a lint-on-commit). Such a listener-initiated commit does NOT run
  // nested inside this call -- it is queued and runs AFTER the current commit -> history
  // -> render loop fully unwinds (see the mount-level `runExclusive`/`pendingLoopCalls`
  // below), so onCommit's own call stack never grows unbounded no matter how many
  // listeners keep dispatching.
  onCommit(listener: (txn: Transaction, meta: { origin: CommitOrigin }) => void): () => void;
  // Transactions IN (the mount transaction seam): integrate a peer's
  // transaction(s) into the local doc. Applies every txn's ops, IN THE ORDER GIVEN (the
  // caller's causal contract -- causal ordering lives in the caller, not here), to
  // the ONE authoritative doc, accumulating all of them before a SINGLE re-render at the
  // end (a client catching up on hundreds of queued txns after reconnect must not pay
  // hundreds of renders). Preserves the local caret/selection across the
  // integration via the anchor snapshot/restore pair (the probe's debugSnapshotCaretAsAnchor/
  // debugRestoreCaretFromAnchor -- a remote edit must not clobber the caret).
  // Fires `subscribe`'s bare change-ping (the UI must repaint) but deliberately NOT
  // `onCommit` (echoing a remote txn back onto that channel would loop it back onto the
  // wire -- see onCommit's own doc comment).
  //
  // Adds NO History entry -- per-user undo (the collaborative-undo policy):
  // `Ctrl+Z` undoes the local user's own edits, never a peer's. But bypassing History must
  // NOT bypass the id clock (load-bearing): every op id integrated here, from any peer,
  // is fed to the session allocator's `observe` (packages/model/src/ids.ts), so the next local
  // id outranks it and a later local insert sorts as causally later.
  applyExternal(txn: Transaction | readonly Transaction[]): void;
  // Advance the id clock past every id these transactions
  // carry, WITHOUT applying, rendering, or notifying. Rendering may be deferred to a
  // flush-safe boundary; clock correctness may not be deferred with it. Every id is found in
  // the transactions themselves, structurally, so a caller that defers rendering needs to name
  // no doc.
  observeIds(txn: Transaction | readonly Transaction[]): void;
  // The ONE authority on "is a composition open
  // right now" -- reads the SAME composition gate (composition.ts) `applyExternal` already
  // buffers behind, promoted from the probe's `compositionState` to a real,
  // production-facing query. Composition state is readable in many places (this is one of
  // them) and writable in exactly one -- this gate's own compositionstart/compositionend
  // listeners, private to mount.ts. A consumer that needs to know whether it is safe to
  // reconcile the DOM right now (a host's boundary render, via
  // Editor.isComposing) reads THIS, never a tracker of its own.
  isComposing(): boolean;
  // Presentation refresh outside the transaction path: recomputes projection/decorations and
  // reconciles the DOM without changing Doc, History, allocator, or onCommit stream.
  refresh(): void;
  // The live DOM Selection as a `[from, to)` MODEL-offset range, or null when there is no
  // resolvable selection (the production selection->model-offset seam). Runs
  // the SAME resolveRange mapping onInput/dispatch use -- a real editing-API accessor, NOT
  // the probe's debugResolveDomPoint. A collapsed caret resolves to
  // from === to (never null). A selection inside a nested editing host (a table cell) is
  // foreign to the root binding and returns null: cell-interior selections aren't mapped
  // through this seam. The seam a consumer anchoring an op to the selection reads
  // instead of re-implementing DOM->offset plumbing.
  selectionOffsets(): { from: number; to: number; backward?: boolean } | null;
  // The live selection in its owning editing host's LOCAL offset space, together with that
  // host's path from the outer document. Unlike selectionOffsets(), this resolves selections
  // inside editable island slots and is the seam for cell-aware formatting and input rules.
  activeSelection(): ActiveSelection | null;
  subscribe(listener: () => void): () => void;
  destroy(): void;
}

// The per-host binding's doc-view + commit seam. `createBinding` (below) owns
// nothing authoritative -- it reads the doc THIS host projects/edits via
// `getDoc()`, projects it via `project()`, and routes every edit through
// `commit()`/`applyHistory()`, which mutate the ONE authoritative doc +
// history owned by `mount`. `pathPrefix` addresses this host's sub-tree in
// the outer doc ([] for the root; a cell path for a nested host). This is the
// only parameterization the input/selection/sync loop needs to be reused for
// a nested editing host (an editable table cell) without forking the loop.
interface BindingCtx {
  getDoc(): Doc;
  project(doc: Doc): ProjTree;
  pathPrefix: Path;
  // Apply a forward-edit transaction to the authoritative doc + record it in
  // history (for the root: today's `apply` + history `commit` on the outer
  // doc). Called once per transaction; a two-transaction edit (a typed insert
  // that also consumes a pending mark) calls it twice, each capturing the
  // then-current doc as the pre-edit doc -- exactly as the inline code did.
  // `origin` is threaded straight through to the mount-level
  // commit queue `onCommit` drains at syncDom() -- see applyTxn.
  commit(txn: Transaction, origin: CommitOrigin): void;
  // Undo/redo a step of the authoritative history (whole-editor scope). Returns
  // false (an exact no-op) when there's nothing to undo/redo -- the same signal
  // History.undo/redo give by handing back the SAME history ref.
  applyHistory(kind: "undo" | "redo"): boolean;
  // The Reading hint chain for THIS binding's doc-view, drained. Present on the ROOT
  // binding only, where `getDoc()` IS the loop's own authoritative doc and the loop's links
  // therefore describe it. A nested host's doc-view is `docAtPath(...)` -- a DIFFERENT `Doc`
  // object that no link's `after` endpoint names -- so a cell binding leaves this absent rather
  // than offering a chain that could only ever be rejected. Absent -> no hint, and the read pays
  // one correct recompute exactly as it did before this existed.
  takeHints?(): readonly HintLink[] | undefined;
  // Cross-binding refresh hook: called by syncDom AFTER this host's own
  // reconcile + observer-drain, BEFORE notify -- so a commit on ANY host brings
  // every OTHER live host's DOM back in sync with the one outer doc. For the
  // root: reconcile the cell layer (create/update/destroy cell bindings). For a
  // cell: re-sync the root shell + every cell. Only ever calls the plain
  // `update()` (reconcile-only) on other bindings, never their syncDom, so there
  // is no notify/onCommitted cascade. Absent -> no cross-binding work.
  onCommitted?(): void;
  // The root binding's grouping (mount's `groups`), and what to do after each pass draws: mark
  // the groups near the caret again. A nested host is never grouped.
  groups?: Grouping & { drawn(): void };
}

// `idsInRun`/`islandTypeAt`/`idsInOp` (applyExternal's clock-advance support) live
// in txn-loop.ts -- they are pure `@zettel/model`-only functions with zero DOM
// surface, so they belong with the loop, not the DOM mount.

// Why committing an open composition declined, named by the counter it moves.
type Decline = "crossBlock" | "staleMap" | "bailed";

// The top-level blocks at `el`: el itself when it is a block, else the blocks inside it when it is a
// group or a shadow (neither carries a key of its own), else none. `blocksUnder` reads a parent's.
const blocksAt = (el: Element): Element[] =>
  el.hasAttribute("data-z") ? [el] : el.hasAttribute(GROUP) || el.hasAttribute("data-z-shadow") ? blocksUnder(el) : [];
const blocksUnder = (el: Element): Element[] => elementsOf(el).flatMap(blocksAt);

// How `schema` declares a definition: undefined when it does not, else whether it agrees with it:
// the same mark value, and the same type for each attribute or prop both declare. An island's
// view writes its attributes (`ctx.setAttr`), so the schema must declare every one of them, and
// every prop, checked the same way. A block view writes too, but may still declare an attribute
// the schema does not.
const own = <T>(table: Readonly<Record<string, T>>, name: string): T | undefined => Object.hasOwn(table, name) ? table[name] : undefined;
const agrees = (mine: AttrTypes, theirs: AttrTypes, all: boolean): boolean =>
  Object.entries(mine).every(([name, type]) => Object.hasOwn(theirs, name) ? canonicalJson(theirs[name]) === canonicalJson(type) : !all);
const declares = (schema: Schema, d: View["definition"]): boolean | undefined => {
  const { blocks, marks, islands, inlineObjects } = schema.data;
  if (d.kind === "mark") { const theirs = own(marks, d.name); return theirs && theirs.value === d.value; }
  if (d.kind === "island") { const theirs = own(islands, d.name); return theirs && agrees(d.attrs, theirs.attrs, true) && agrees(d.props, theirs.props, true); }
  const theirs = d.kind === "block" ? own(blocks, d.name)?.attrs : own(inlineObjects, d.name)?.props;
  return theirs && agrees(d.kind === "block" ? d.attrs : d.props, theirs, false);
};

/** Of `views`, those `schema` declares as they do. */
export const declaredViews = (schema: Schema, views: readonly View[]): readonly View[] =>
  views.filter((v) => declares(schema, v.definition) === true);

/** The views a surface on `schema` draws and reads with: `views`, else none. Throws for a listed
 *  view `schema` does not declare as it does, or lists twice. */
export const viewsOf = (schema: Schema, views?: readonly View[]): readonly View[] => {
  const listed = new Set<string>();
  for (const { definition } of views ?? []) {
    const { kind, name } = definition;
    const declared = declares(schema, definition);
    if (declared === undefined) throw new Error(`mount: ${kind} "${name}" is listed but the schema does not declare it: add its definition to the schema, or leave it out of views`);
    if (!declared) throw new Error(`mount: ${kind} "${name}" is declared differently in the schema`);
    if (listed.has(`${kind} ${name}`)) throw new Error(`mount: ${kind} "${name}" is listed twice`);
    listed.add(`${kind} ${name}`);
  }
  return views ?? [];
};

// The model-authoritative beforeinput loop. Every controlled input event is
// preventDefault()'d and replayed as a model transaction (planEdit); the DOM
// is then made to match the new doc via reconcile — the browser's own
// (uncontrolled) DOM mutation for that keystroke never happens. A
// MutationObserver on rootEl watches for mutations we did NOT author (i.e.
// the browser slipping a change past preventDefault, or an event we chose
// not to intercept) — see the escape-counting comment below for how our own
// reconcile writes are excluded from that count.
// The input types a keymap binds as deletes: the character, word and line deletes, either way.
const boundDelete = /^delete(Content|Word|SoftLine|HardLine)(Backward|Forward)$/;
export const mount = (
  rootEl: HTMLElement,
  initialDoc: Doc,
  opts: {
    peer?: string;
    // Paint-decoration provider (editor's per-block tokenize memo):
    // called with the CURRENT `doc` on every `p.project(doc, ...)` call below
    // (initial mount + each syncDom re-project), so it always sees
    // post-edit state. Omitted -> `p.project(doc)` with no decorations arg,
    // byte-identical to projecting without decorations (project.ts's own guarantee).
    decorations?: (doc: Doc) => readonly Decoration[];
    // The loop observes its starting doc into whichever allocator it holds. Pass one only to share
    // it between sibling editors under one peer name; inserted ids must come from it.
    alloc?: Allocator;
    // Skip-sink pass-through (to createTxnLoop's own `onSkip` opt -- see
    // txn-loop.ts). Omitted -> silent. Supplied -> reports
    // both `hook-threw` (a presentation hook that threw) AND, via `applyExternal`'s
    // `apply()` call, a peer transaction's model-level skips (unknown-op/
    // island-absent/unaddressable-offset) -- one sink for everything this surface could not do.
    onSkip?: SkipSink;
    // The vocabulary this surface reads and edits against. Reading (the projector and every
    // island slot's reading), the rendering of structure, split, repair, plain paste and mark
    // edge rules follow this schema; a gesture `keys` does not claim writes no other type than it
    // names. Rich paste writes a block type the schema does not know as its text block, and drops
    // a mark or attribute it does not declare.
    schema: Schema;
    // The views this surface draws and asks on paste, each declared by `schema`: a listed entry
    // the schema does not declare, one listed twice, or one that declares a mark's value or an
    // attribute or prop with a different type than the schema does, throws before anything is
    // drawn; a name only one side declares is fine, except that the schema must declare every
    // attribute of a listed island, whose view can write them. Omitted -> none.
    // A block with no listed view is a `<div data-block-type>`; a mark with none draws its text
    // unwrapped; an island or inline object with none is the one-character `￼` placeholder,
    // silently. Bold, link or mention with no view can still be written.
    views?: readonly View[] | undefined;
    // What each key does, for every editing surface of this mount: for a key, the commands of
    // each keymap in list order, then in array order; the first to return an edit wins. A key
    // nothing claims does what it always did. Omitted -> none. A key the surface takes
    // before asking any keymap, or an `input:` type other than `format…` or a delete below, throws.
    // A letter typed with Option on macOS, or a shifted digit, arrives as the character the
    // keyboard produces: `Alt-å`, `Shift-!`.
    // `Enter` runs on the input Enter makes, never on keydown, with the selection it replaces,
    // during a composition too. In a block declared multiline, where an unclaimed Enter or
    // Shift+Enter adds a newline, that input asks `Enter` or `Shift-Enter`. A Tab no command
    // claims is not prevented, so the browser moves focus.
    // `text:` and some text runs when that text is about to be typed, outside a composition, with
    // the range it would replace; claimed, it is not typed. `handle.insertText` does not ask.
    // `input:` binds a `format…` input type, and the character, word and line deletes
    // (`deleteContentBackward`, `deleteWordForward`, `deleteSoftLineBackward`,
    // `deleteHardLineForward`…): those run on a delete no key claimed, a phone keyboard's or
    // macOS's Ctrl+K included, at the selection as it stands.
    keys?: readonly Keymap[];
    // What a paste does: each handler in order, as a key's commands are, with the clipboard and
    // the selection the paste replaces; the first to return an edit wins, and that edit is one
    // undo step. Not asked for an empty clipboard. Unclaimed, the plain text lands: each further line a block of the schema's text
    // block under the caret block's parent when that parent (or the top level) can hold it, else
    // of the caret block's own type there. Omitted -> `[defaultPaste()]`, which reads no Markdown
    // (`@zettel/editor`'s `markdownPaste`, listed before it, does) and gives pasted siblings no
    // attributes (`defaultPaste({ siblingAttrs: todoSiblings })` makes todos beside a todo item).
    paste?: readonly PasteHandler[];
    // Draw the top-level blocks inside `<div data-z-group>` elements of about `size` blocks, and
    // mark the group holding the selection's focus and its two neighbours with `data-z-near`, so a
    // host's CSS can skip rendering the groups the caret is not near. Omitted -> no groups.
    groups?: Grouping;
  },
): MountHandle => {
  const { schema, keys = [], paste = [defaultPaste()] } = opts;
  if (opts.groups !== undefined && !(Number.isInteger(opts.groups.size) && opts.groups.size >= 1)) throw new Error(`mount: groups.size must be a whole number of at least 1, not ${opts.groups.size}`);
  // What onKeyDown takes before it asks a keymap.
  const undispatched = new Set(["Mod-z", "Mod-Shift-z", "Mod-Alt-z", "Mod-Alt-Shift-z"]);
  for (const key of keys.flatMap((k) => Object.keys(k.bindings))) {
    if (key.startsWith("input:") ? !(key.startsWith("input:format") || boundDelete.test(key.slice(6))) : undispatched.has(key)) throw new Error(`mount: the key "${key}" cannot be bound yet`);
  }
  const boundTo = (key: string): readonly Command[] => keys.flatMap((k) => Object.hasOwn(k.bindings, key) ? k.bindings[key] ?? [] : []);
  // Whether typed text asks a keymap at all: without a `text:` binding a keystroke looks up nothing.
  const asksText = keys.some((k) => Object.keys(k.bindings).some((key) => key.startsWith("text:")));
  // A schema's own definition of a mark, when it declares the mark's value as `value`.
  const valued = <V extends MarkDef["value"]>(mark: MarkDef | undefined, value: V): mark is MarkDef<V> => mark !== undefined && mark.value === value;
  // mount names no mark, inline-object or island type and imports nothing from any island
  // package; views arrive in `views`.
  const views = viewsOf(schema, opts?.views);
  // A view's `ctx.setAttr`: a commit through the binding that owns the element, at the block's or
  // island's path in it (a cell's binding adds its own prefix). A block's attribute is a mark over
  // its marker, the same op `setIslandAttr` writes from an island's id. An element no longer under
  // this root (rebuilt, or deleted) changes nothing. A caret in another host stays there
  // (dispatchKeepingCaret).
  const byType = viewsByType(views, (definition, el, id, name, value) => {
    if (definition.kind === "block" && !Object.hasOwn(own(schema.data.blocks, definition.name)?.attrs ?? {}, name)) {
      throw new Error(`setAttr: the schema declares no attribute "${name}" on block "${definition.name}"`);
    }
    loop.runExclusive(() => {
      const path = slotPath(el, rootEl);
      if (path === undefined) return;
      const cell = path.length === 0 ? undefined : cellBindings.get(pathKey(path));
      const op = setIslandAttr(id, name, value, alloc.alloc(1)[0]!, cell === undefined ? path : []);
      dispatchKeepingCaret(cell?.binding ?? rootBinding, op);
    });
  });
  // The DOM-free transaction loop (txn-loop.ts): owns the authoritative doc, History, the
  // allocator, commit/undo-redo/onCommit, the re-entrancy queue, and applyExternal's
  // integrate+clock-advance semantics. mount calls INTO it, never the reverse -- see
  // txn-loop.purity.test.ts. `doc`/`history` are no longer mutable locals here; every read
  // goes through `loop.getDoc()`/`loop.getHistory()` so there is exactly one authoritative
  // copy, owned by the loop.
  const loopOpts: { peer: string; alloc?: Allocator; onSkip?: SkipSink } = { peer: opts?.peer ?? "user" };
  if (opts?.alloc !== undefined) loopOpts.alloc = opts.alloc;
  if (opts?.onSkip !== undefined) loopOpts.onSkip = opts.onSkip;
  const loop: TxnLoop = createTxnLoop(initialDoc, { ...loopOpts, schema });
  const alloc = loop.alloc;
  // Re-reads `opts.decorations` against the loop's CURRENT doc -- called fresh at each
  // project() call site below, never memoized here.
  const currentDecorations = (): readonly Decoration[] | undefined => opts?.decorations ? opts.decorations(loop.getDoc()) : undefined;
  // One session projector() per mount() call: it caches per-chunk projection
  // state across every project(doc) call in this loop (initial mount +
  // every onInput edit below), preserving BlockNode reference identity for
  // unchanged blocks -- the incremental signal a later task's reconcile()
  // will consume. Sound because `doc` here is forward-lineage: each apply()
  // builds the next doc directly on the previous one, which is exactly what
  // the projector requires to trust its cache instead of falling back to a
  // full recompute.
  const p = projector(schema);

  let escapes = 0;
  // `escapes` must mean exactly one thing: DOM mutations the browser made
  // that slipped past our preventDefault control. The MutationObserver below
  // is its SOLE source — see the comment on the bail branches in onInput for
  // why those paths must NOT also increment `escapes` directly (that would
  // double-count when the browser's un-prevented default goes on to mutate
  // the DOM, since the observer would then count that very same mutation).
  //
  // The MutationObserver callback is async (queued as a microtask), so a
  // boolean "self" flag toggled around the reconcile call and read inside
  // the callback would race: the callback always runs AFTER onInput returns,
  // by which point the flag would already be back to false, and it can't
  // distinguish "our mutations from this call" from "a genuine escape
  // queued right after". Instead, immediately after our own reconcile() call
  // (still synchronously, inside onInput) we call observer.takeRecords() —
  // this drains and DISCARDS every mutation record queued so far, which at
  // that point is exactly the set reconcile() just produced. Anything the
  // observer callback below ever sees was queued AFTER that drain, i.e.
  // authored by the browser (or some other actor), not by us — that's what
  // makes a nonzero `escapes` count meaningful.
  // Mutations observed INSIDE a composing window. The window is deliberately un-intercepted
  // (onInput bails on isComposition), so a mutation here is expected traffic, not an anomaly:
  // on Android this is nonzero by construction. INFORMATIONAL -- never a failure gate.
  //
  // Kept apart from `escapes` because a counter's meaning is relative to the question it
  // answers, and these are two questions: "did the browser edit during a composition we let
  // through" versus "did an edit slip past a preventDefault we intended to hold". One counter
  // serving both answers neither.
  let composedMutations = 0;

  // Compositions the inverter declined because they dirtied more than one block.
  // Counted rather than logged, so a nonzero reading is a discovered fact with a name -- and
  // the evidence for whether cross-block composition needs handling of its own.
  let crossBlockDeclines = 0;

  // Compositions the inverter declined because the OffsetMap's recorded inline
  // nodes no longer describe the block's LIVE DOM structure -- distinct from
  // `crossBlockDeclines` (that's "the composition crossed a block boundary"; this is "the
  // recorded map is stale even for the ONE block we did resolve"). Why it matters:
  // Gboard routinely SPLITS a text node mid-composition -- the recorded node
  // shrinks in place and a NEW sibling node appears that the map never saw -- which made
  // `blockTextOf(entry)` read back SHORT and the inverter mistake the gap for a deletion,
  // silently destroying the composed text (see mapIsStaleFor's own comment for the
  // detection predicate and its honest limits). One counter, one question, same discipline
  // as composedMutations/escapes above.
  let staleMapDeclines = 0;

  // A pure DOM-walk reading a node's nearest ancestor's `data-z` attribute -- the marker
  // key render.ts stamps onto every block-child element (reconcile.ts's partitionChildren:
  // "block-child elements are the ONLY elements ever carrying data-z"). MOUNT-LEVEL
  // (no `hostEl`/`map` closure, unlike the per-binding `blockKeyOf` this mirrors) because
  // the ONE shared MutationObserver below spans every binding's DOM (root AND cells,
  // `subtree: true`), and cross-block detection needs a resolver that works
  // regardless of which binding a mutation's target belongs to. Returns null when no
  // ancestor carries `data-z` (a detached node, or one outside any block) -- deliberately
  // NOT cross-block evidence, see `dirtiedDuringComposition`'s own comment.
  const dataZKeyOf = (node: Node): string | null => {
    let cur: Node | null = node;
    while (cur) {
      if (cur.nodeType === Node.ELEMENT_NODE && (cur as Element).hasAttribute("data-z")) {
        return (cur as Element).getAttribute("data-z");
      }
      cur = cur.parentNode;
    }
    return null;
  };

  // The distinct block keys (data-z) dirtied SINCE the composing window started.
  // `observer.takeRecords()` at compositionend drains and DISCARDS
  // everything queued so far (composedMutations's own comment above), so it only ever sees
  // mutations queued since the LAST microtask checkpoint. A real keyboard's event dispatch
  // is a SEPARATE TASK per DOM mutation (packages/view-dom/e2e/gboard-composition.e2e.ts's
  // own banner), meaning a genuine two-block composition's FIRST block can already have
  // been drained (by the observer callback below, itself, at the microtask checkpoint
  // between the two tasks) by the time compositionend's OWN drain runs at the end -- which
  // then sees only the SECOND block, missing the first entirely. Measured: detection from
  // the final drain alone stayed blind to this exact shape (the byte-identical stomp
  // signature, reproduced with an added microtask checkpoint).
  //
  // Accumulating HERE, continuously, for the WHOLE composing window (cleared at
  // `gate.start()`, unioned with the final drain's own records at compositionend) fixes
  // that regardless of checkpoint timing: no single drain has to see everything, because
  // this Set already remembers what every PRIOR drain saw.
  let dirtiedDuringComposition = new Set<string>();
  // The declines an Enter has counted in the composing window: compositionend does not count the
  // same decline again. Cleared with `dirtiedDuringComposition`, when the composition ends.
  let enterDeclines = new Set<Decline>();
  const countDecline = (d: Decline): void => {
    if (d === "crossBlock") crossBlockDeclines++;
    else if (d === "staleMap") staleMapDeclines++;
    else bailed++;
  };

  // THE BACKSTOP: A REMOVAL THE MODEL DID NOT SANCTION IS REPAIRED, NOT MERELY COUNTED.
  //
  // Installed after the bindings exist (see `repairEscapedRemoval =` below), because the observer
  // is constructed before them.
  //
  // WHY THIS EXISTS, AFTER THREE FAILED ATTEMPTS TO ENUMERATE THE GESTURES. Every keydown guard
  // in this file is written `!e.metaKey && !e.ctrlKey && !e.altKey`, so none of them has ever seen
  // Option+Backspace or Cmd+Backspace. Widening the type check fixed the heading and the owner
  // reproduced it again within the hour with a modifier held. The surface to enumerate is not five
  // block types: it is block types times modifiers, plus paste, drag, spellcheck, autocorrect and
  // every future inputType WebKit declines to announce. That set is unbounded and a guard list is
  // always one gesture behind.
  //
  // The invariant is not: "these gestures are intercepted". It is this: THE DOM IS A
  // PROJECTION AND NEVER AN AUTHOR. So the check belongs where authorship is violated rather than
  // where it is attempted — the browser may do what it likes, and anything it removes that the
  // model still holds is put back from the model.
  //
  // The guards stay. They are cheaper and they stop the remove-then-restore flicker for the
  // gestures they do cover; this is the net beneath them, not their replacement.
  let repairEscapedRemoval: ((removedKeys: readonly string[]) => void) | null = null;

  /**
   * Did the browser remove an element this editor owns?
   *
   * Our OWN reconcile removes owned elements constantly, and those records never reach here:
   * `reconcileHost` drains them with `observer.takeRecords()` precisely so a mutation we made is
   * never mistaken for one the browser made. So a removal seen here is, by construction, an escape.
   */
  const ownedKeysRemovedBy = (muts: readonly MutationRecord[]): readonly string[] => {
    const keys: string[] = [];
    for (const m of muts) {
      if (m.type !== "childList") continue;
      for (const n of Array.from(m.removedNodes)) if (n instanceof Element) for (const el of blocksAt(n)) keys.push(el.getAttribute("data-z")!);
    }
    return keys;
  };

  // Counts the structural changes (childList records) made by anyone but a reconcile. A host
  // redraws only what changed while this stays where its last pass left it (see createBinding).
  let drift = 0;
  const observer = new MutationObserver((all) => {
    // The near marker on a group (groups.ts) is this mount's own write, never the browser's.
    const muts = all.filter((m) => m.attributeName !== NEAR);
    if (muts.length === 0) return;
    if (muts.some((m) => m.type === "childList")) drift++;
    if (gate.composing()) {
      composedMutations += muts.length;
      // Resolve each record's target's block key WHILE draining -- see
      // `dirtiedDuringComposition`'s own comment for why this can't wait for
      // compositionend's own drain. A record whose target resolves to no block (detached,
      // outside the map) is excluded, not treated as "a second block": see the identical
      // reasoning at the compositionend-side union, kept in one place there.
      for (const m of muts) {
        const key = dataZKeyOf(m.target);
        if (key !== null) dirtiedDuringComposition.add(key);
      }
      return;
    }
    escapes += muts.length;
    // A removal is the one escape that costs the document its editor: lose the last owned block
    // and every later keystroke lands in DOM the offset map does not describe, so input rules
    // never fire and nothing is ever committed. Text the browser wrote into an owned block is a
    // different problem (onInput reconciles it); an element it TOOK is repaired here.
    const removedKeys = ownedKeysRemovedBy(muts);
    if (repairEscapedRemoval !== null && removedKeys.length > 0) {
      repairEscapedRemoval(removedKeys);
    }
  });

  /** How many times the browser removed an owned element and the model put it back. */
  let repairs = 0;

  // Informational counter, separate from `escapes`: events we chose not to
  // intercept at all (composition, non-cancelable, or an unhandled
  // inputType). These MAY or may not go on to mutate the DOM — that fact is
  // captured by `escapes` via the observer, not here. Kept apart so the
  // verdict can report "N events declined" independently from "M DOM
  // mutations escaped."
  let bailed = 0;

  // Counted by the valve (chooseRange, valve.ts): `fallbacks` is every
  // beforeinput event where getTargetRanges() reported no ranges at all, so
  // onInput fell back to the live Selection instead; `multiRange` is every
  // event where getTargetRanges() reported MORE than one range (a multi-range
  // Selection), where v1 takes just the first and drops the rest. Both are
  // informational, same spirit as `bailed` -- they don't affect correctness
  // of the edit itself, just how the span was obtained.
  let fallbacks = 0;
  let multiRange = 0;
  // Every Enter whose open composition was committed first: its span is the live selection the
  // commit wrote, not the browser's target ranges, and it is not a fallback.
  let flushedEnters = 0;
  // Every state built at the live selection for a command to read: what a keystroke no keymap
  // binds must not pay.
  let states = 0;
  // Every drawn block a command's block handles read to answer where a block is drawn (its
  // parent, its children, whether it is drawn at all): what a key costs in the tree's size.
  let placeVisits = 0;

  // The composition gate (composition.ts): a DOM-free state machine deciding
  // whether an `applyExternal` txn applies immediately or buffers until IME composition
  // ends. Forward-declared here (assigned once, below, right after its applier --
  // applyExternalNow, which needs rootBinding/refreshCellLayer -- exists) so the
  // compositionstart/compositionend listeners wired into createBinding (shared by every
  // hostEl, root and cell alike) can close over it before it's constructed; every actual
  // read happens later, at event-dispatch time, by which point mount() has finished
  // setting it up.
  let gate: CompositionGate;

  // View-side undo/redo selection stacks, owned by mount because a
  // session has ONE undo history spanning every editing host. They MIRROR
  // History's undo units 1:1 -- one entry per group -- but live only here, in
  // the view: this is the Doc-purity guard (see
  // mount.undo.test.ts's DOC-PURITY test). `groupSeq` mints the monotonic
  // group ids those units are keyed by, likewise session-wide so no two
  // bursts (in any host) collide.
  let groupSeq = 0;
  let undoStack: UndoUnit[] = [];
  let redoStack: UndoUnit[] = [];

  // Doc-change subscribers (the toolbar's refresh signal): notified from the
  // single choke point every doc-changing path (onInput edit, applyEdit,
  // doHistory) already runs -- see notify()'s call site at the end of
  // syncDom(). A Set so a listener can only ever be registered once; iterated
  // via a snapshot ([...listeners]) so a listener unsubscribing itself
  // mid-notify doesn't perturb the iteration in progress.
  const listeners = new Set<() => void>();
  const notify = (): void => {
    for (const l of [...listeners]) l();
  };

  // Transactions OUT and the re-entrancy guard both
  // live in txn-loop.ts: `loop.onCommit`/`loop.drainCommits` own the listener set + the
  // queue every commit site (`loop.commit`, `loop.undoRedo`) pushes onto instead of firing
  // listeners inline; `loop.runExclusive` is the re-entrancy queue EVERY commit-producing
  // entry point routes through -- both the MountHandle-level API entries at the bottom of
  // this function (dispatch/undo/redo/run/...) AND every native DOM-event-driven
  // gesture's own commit -> syncDom -> pushUndo tail (onInput's main edit path,
  // claim's `applyEdit` call, onKeyDown's/onInput's undo-redo branches) at each of
  // their own call sites -- since a listener's synchronous `dispatch`/`applyExternal`
  // reaches back in through `onCommit`, which fires from EITHER kind of commit.

  // Exactly-once undo/redo dedupe: one Cmd+Z keypress can reach mount
  // via TWO independent signals -- the keydown itself, and a beforeinput
  // historyUndo the browser synthesizes for the same gesture in a real
  // contenteditable. `handled` is set by whichever signal arrives first and
  // cleared on a microtask (queueMicrotask runs after both signals of a
  // single synchronous keypress dispatch, before anything else async), so
  // the second signal still gets preventDefault()'d but does NOT call
  // History.undo/redo a second time. Session-wide (the two signals of one
  // physical gesture are dispatched at the document/root level).
  // A claim also remembers its event: only the same event or one of the other kind is its pair,
  // so a second keydown (or beforeinput) in the same tick is a new gesture (see `urPaired`).
  let handled = false;
  let claimedBy: Event | null = null;
  const markHandled = (by: Event | null = null): void => {
    handled = true;
    claimedBy = by;
    queueMicrotask(() => {
      handled = false;
      claimedBy = null;
    });
  };

  // Undo/redo needs a dedupe that survives across a TASK boundary, unlike
  // `handled` above. With a live table, one
  // Cmd+Z's keydown fires on the focused CELL host, but its paired historyUndo
  // beforeinput arrives in a SEPARATE task -- handled by the ROOT binding after
  // the browser's own undo machinery has already nudged the selection out of the
  // cell. The two signals straddle a microtask checkpoint, so a microtask-reset
  // flag clears BETWEEN them and the second signal double-unwinds (verified in
  // ../e2e/table.e2e.ts: a cross-host Cmd+Z reverted TWO hosts).
  //
  // The dedupe is CONSUME-on-pair: the FIRST of a gesture's two signals does the
  // undo/redo and arms `urArmed`; the SECOND (the paired keydown or
  // beforeinput -- a real browser fires BOTH per Cmd+Z) sees it armed and
  // DISARMS it in place, skipping its own undo. A gesture's second signal is
  // either the SAME event reaching a second binding (a cell's keydown bubbles to
  // the root, whose host the undo has just moved the caret into) or the OTHER
  // KIND of event. So the arming remembers its events: a second, distinct keydown
  // (or beforeinput) is always a new gesture, however fast it follows, and each
  // late signal of the other kind consumes one of them. Most presses fire the
  // keydown alone (its preventDefault suppresses the beforeinput), and an arming
  // that forgot its event swallowed the next press whenever it beat the timer
  // below. The setTimeout(0) only stops a never-paired arming from lingering.
  // Session-wide, same as `handled`.
  const urArmed = new Set<Event>();
  /** True when this signal belongs to a gesture already handled; otherwise arms and the caller acts. */
  const urPaired = (e: Event): boolean => {
    if (urArmed.has(e)) return true;
    for (const armed of urArmed) {
      if (armed.type === e.type) continue;
      urArmed.delete(armed);
      return true;
    }
    urArmed.add(e);
    setTimeout(() => urArmed.delete(e), 0);
    return false;
  };

  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };

  // rootEl (not a fresh element) is the editing host: make it contenteditable
  // and clear any prior content, then hand it to createBinding below, which
  // populates it via reconcile against an empty root -- reconcile treats "no
  // existing keyed children" as "render every block fresh", making the
  // initial mount and every subsequent edit go through the exact same code
  // path.
  rootEl.setAttribute("contenteditable", "true");
  while (rootEl.firstChild) rootEl.removeChild(rootEl.firstChild);

  // The set of live NESTED editing-host elements (a table's cell `<td>`s), maintained by
  // ensureCells below (add on create, remove on destroy). This is how a binding's routing
  // (isForeign) tells "inside another host" from "my own content" WITHOUT knowing any
  // island's host attribute: a host is exactly an element mount has a nested binding for.
  // Empty for a plain (table-less) doc, so the flat routing path is untouched.
  const cellHostEls = new Set<HTMLElement>();

  // Every binding's selection handler, called by ONE document listener: a listener per binding
  // made each edit that rebinds a table's cells cost the square of their count, since adding or
  // removing a listener scans the ones the document already holds. Called as the document calls
  // its own: in the order added, those added during the event not called, those removed not called.
  const selectionHandlers = new Set<() => void>();
  const onDocumentSelectionChange = (): void => {
    for (const handler of [...selectionHandlers]) if (selectionHandlers.has(handler)) handler();
  };
  document.addEventListener("selectionchange", onDocumentSelectionChange);

  // The per-host input/selection/sync loop, parameterized by (host element,
  // doc-view ctx). Constructed once for the root here; a later task
  // constructs one per editable table cell with a cell-scoped ctx, reusing
  // this exact loop instead of forking it. Everything AUTHORITATIVE (doc,
  // history, allocator, undo/redo stacks, the MutationObserver, the
  // dedupe/counter state above) stays owned by `mount` and is reached through
  // `ctx` or closed over; everything PER-HOST (this host's offset/node maps,
  // its burst + pending-format state, its selection read/write) lives here.
  const createBinding = (hostEl: HTMLElement, ctx: BindingCtx) => {
    // `drawn` is what redraw keeps between passes (reconcile.ts); `map` is its offset map, which
    // redraw updates in place and replaces only when it draws everything. `drawnAt` is the `drift`
    // count this host last drew at: any structural change the browser made since means the DOM
    // may not be what the last pass left, so the next pass draws everything.
    // A grouped pass carries the selection's focus, whose part a cut keeps in place (groups.ts).
    const grouped = (): GroupPass | undefined =>
      ctx.groups && { size: ctx.groups.size, focus: document.getSelection()?.focusNode ?? null };
    let tree = ctx.project(ctx.getDoc());
    let gen = redraw(hostEl, tree, undefined, byType, false, grouped());
    let drawnAt = drift;
    let map: OffsetMap = gen.drawn.offsetMap;
    let lastTouched = gen.touched;
    let lastRemoved = gen.removed;

    // Does this host actually PAINT the given model offset? `offsetToDomPoint` answers by
    // consulting the live OffsetMap and throws when no rendered block covers the offset (offset
    // 0, before the first marker, is one). Used by the delete SYNTHESIS below, the one place that
    // invents a model span instead of reading one from the DOM. Read-only and allocation-free
    // apart from the returned point.
    const renders = (d: Doc, offset: number): boolean => {
      try {
        offsetToDomPoint(d, map, offset);
        return true;
      } catch {
        return false;
      }
    };

    // --- Coalescing burst state (§C.1): a coalesced typing burst is contiguous
    // to THIS host, so this state is per-binding. The undo/redo STACKS it feeds
    // are mount-owned (session-wide) -- this is only the "does the next edit
    // continue the current group" bookkeeping.
    let lastGroup: string | null = null;
    let lastCaretAfter = -1; // no previous edit yet -- never equals a real lo
    let lastBlock: string | null = null;

    // Pending format: a command's `nextMarks` -- a collapsed Ctrl+B/I, or the programmatic
    // toggleMark, with nothing selected -- is stored here, transiently,
    // view-side ONLY: `pendingMarks` is NEVER written to the Doc (Doc-purity,
    // same guarantee as Sel/UndoUnit above) -- the next typed run consumes it
    // via a real addMark. `null` = no pending toggle in effect; a set = the
    // marks the next typed char would receive, read back as `nextMarks`.
    let pendingMarks: ReadonlySet<string> | null = null;
    // The caret offset a pending toggle EXPECTS the next selectionchange to
    // land at -- either where applyEdit armed it, or (once a typed
    // insert has consumed it) the caret position that insert just advanced to.
    // onSelectionChange (below) compares the live caret against this to tell
    // "the burst's own typing moved the caret forward" (keep pending) apart
    // from "something else moved the caret" (arrow key, click, etc. -- clear
    // pending).
    let pendingExpectedCaret = -1;

    // The ONLY way pending is ever cleared, so a toolbar is notified: a non-typing selectionchange,
    // a non-insert edit, an undo/redo.
    const clearPending = (): void => {
      pendingMarks = null;
      pendingExpectedCaret = -1;
      notify();
    };
    // A selection written without a selectionchange to follow (a command's, `select`, a remote
    // edit's caret restore) drops the armed marks unless it is the caret they were armed at.
    const keepArmedAt = (sel: Sel): void => {
      if (pendingMarks !== null && (sel.lo !== sel.hi || sel.lo !== pendingExpectedCaret)) clearPending();
    };

    // The nearest ancestor-or-self data-z key for `node`. render.ts/reconcile.ts's
    // invariant is that block-child elements are the ONLY elements ever carrying
    // data-z (see reconcile.ts's partitionChildren doc comment), so walking up
    // from any point inside a block's own content lands on exactly that block's
    // key. Used only to detect a block change for the burst policy below --
    // never touches the model. Stops at THIS binding's hostEl (for the root,
    // rootEl; for a cell, the cell host) so a point inside a nested editing
    // host resolves against the nested host's own blocks, not the outer root's.
    const blockKeyOf = (node: Node): string | null => {
      let cur: Node | null = node;
      while (cur && cur !== hostEl) {
        if (cur.nodeType === Node.ELEMENT_NODE && (cur as Element).hasAttribute("data-z")) {
          return (cur as Element).getAttribute("data-z");
        }
        cur = cur.parentNode;
      }
      return null;
    };

    // The current live Selection's range, as a StaticRangeLike -- the valve's
    // fallback source when getTargetRanges() reports nothing (jsdom always;
    // some real browsers for some event types). Unlike the old readCaret, this
    // is NOT collapsed to a single offset here: a non-collapsed Selection must
    // survive into targetRangeToModel as a real [lo,hi) span, not get flattened
    // to a caret before the valve even sees it.
    const readSelectionRange = (): StaticRangeLike | null => {
      const s = window.getSelection();
      if (!s || s.rangeCount === 0) return null;
      const r = s.getRangeAt(0);
      return { startContainer: r.startContainer, startOffset: r.startOffset, endContainer: r.endContainer, endOffset: r.endOffset };
    };

    // The live Selection's DIRECTION. Exact, not heuristic: getRangeAt(0)'s start IS
    // min(anchor, focus) by spec, so anchor-equals-start is precisely "forward". A collapsed
    // selection has no direction and reports false.
    //
    // Deliberately NOT folded into readSelectionRange: that returns a StaticRangeLike, modelling a
    // browser type which genuinely has no direction, and getTargetRanges() cannot supply one either.
    // Direction can only come from the live Selection, so it is read from there and nowhere else.
    const selectionBackward = (): boolean => {
      const s = window.getSelection();
      if (!s || s.rangeCount === 0 || s.isCollapsed) return false;
      const r = s.getRangeAt(0);
      return s.anchorNode !== r.startContainer || s.anchorOffset !== r.startOffset;
    };

    // The node holding both ends of the live selection, or null when there's no selection: a
    // selection from a cell out into the text is the outer binding's (Julian 2026-12-20, 'Stop
    // typing at the table'). The node a routing decision (below) is made against -- NOT the event target,
    // which in a real browser is the ce=true editing host but in jsdom tests is
    // wherever `dispatchEvent` was called, so the selection is the reliable
    // "where is this edit happening" signal both share.
    const selContainer = (): Node | null => {
      const s = window.getSelection();
      return s && s.rangeCount > 0 ? s.getRangeAt(0).commonAncestorContainer : null;
    };

    // The exact DOM shape produced by an atomic island click: selectNode(islandEl) creates
    // a one-child range in the containing block. This is intentionally stricter than merely
    // asking for a one-position model range (a selected character is also one position).
    const selectedAtomicIsland = (): HTMLElement | null => {
      const selection = window.getSelection();
      if (selection === null || selection.rangeCount !== 1) return null;
      const range = selection.getRangeAt(0);
      if (
        range.collapsed ||
        range.startContainer !== range.endContainer ||
        range.endOffset !== range.startOffset + 1
      ) return null;
      const node = kidsOf(range.startContainer)[range.startOffset];
      return node instanceof HTMLElement && node.hasAttribute("data-z-island") ? node : null;
    };

    const renderedIsland = (id: PositionId): HTMLElement | null => {
      const key = `${id.peer}:${id.counter}`;
      return [...hostEl.querySelectorAll<HTMLElement>("[data-z-island]")]
        .find((candidate) => candidate.getAttribute("data-z-island") === key) ?? null;
    };

    // The registered, rendered island occupying the position immediately before a block
    // marker. Unregistered islands paint as a text placeholder and are ordinary inline content;
    // only a real ce=false shell is a void the keyboard can select atomically.
    const islandImmediatelyBefore = (block: { off: number }): PositionId | null => {
      if (block.off <= 0) return null;
      const doc = ctx.getDoc();
      const id = positionIdAt(doc, block.off - 1);
      const first = doc.store.runsFrom(id)[Symbol.iterator]().next().value;
      if (first === undefined || first.deleted === true || first.kind !== "island") return null;
      return renderedIsland(first.id) === null ? null : first.id;
    };

    // ROUTING: a cell `<td>` host is ce=true INSIDE the
    // ce=false table shell, itself under rootEl -- so a beforeinput/keydown fired
    // at a cell BUBBLES to rootEl and reaches the ROOT binding's listener too.
    // Exactly one binding must act. `isForeign(node)` is true when `node` lives
    // in a DIFFERENT binding's host than this one: walking up from `node`, the
    // FIRST ancestor that is a live nested host (`cellHostEls`, mount-owned) is the
    // owning host (a node's owner is its nearest nested host, else rootEl). This
    // binding owns the event iff that owner IS its own hostEl; otherwise it bails.
    // For the root (hostEl===rootEl) this bails on any node inside a cell and
    // handles everything else -- and for a plain (table-less) doc `cellHostEls` is
    // empty, so every node's owner is rootEl and the root never bails (zero
    // behaviour change on the flat path). Mount never queries a host attribute
    // itself: the host set is populated only from the regions a view declared with
    // `ctx.slot`. A null node (no selection) is never foreign, so selection-free signals
    // (e.g. a historyUndo) route unchanged.
    const isForeign = (node: Node | null): boolean => {
      if (node === null) return false;
      let cur: Node | null = node;
      while (cur && cur !== rootEl) {
        if (cur.nodeType === Node.ELEMENT_NODE && cellHostEls.has(cur as HTMLElement)) {
          return cur !== hostEl; // inside a nested host -> foreign unless it's mine
        }
        cur = cur.parentNode;
      }
      return hostEl !== rootEl; // reached rootEl with no nested host between: mine iff I AM the root
    };
    // An event aimed inside a node a block view drew is the view's, not an edit.
    const isViewOwnedEvent = (target: EventTarget | null): boolean => {
      for (let n = target instanceof Node ? target : null; n !== null; n = n.parentNode) if (viewOwned.has(n)) return true;
      return false;
    };

    // A triple-click selects the clicked block's text, from its start to the next line break
    // (Julian 2026-12-20, 'Handle the triple-click'): Chromium and WebKit end its selection at the
    // start of the next block, so typing joined the two, and in WebKit a cell's or a caption's ran
    // into the next host. A click inside an island, on what a view drew, or in a block holding line
    // breaks (a code block's lines, where WebKit selects the clicked line) is left to the browser.
    const onMouseDown = (e: MouseEvent): void => {
      if (e.detail !== 3 || !(e.target instanceof Node) || isViewOwnedEvent(e.target)) return;
      let el: Node | null = e.target;
      for (; el !== null && el !== hostEl && !(el instanceof HTMLElement && map.blocks.has(el)); el = el.parentNode)
        if (el instanceof Element && el.hasAttribute("data-z-island")) return;
      const entry = el instanceof HTMLElement ? map.blocks.get(el) : undefined;
      if (el === null || entry === undefined || blockTextOf(entry).includes("\n")) return;
      const doc = ctx.getDoc();
      const lo = domPointToOffset(doc, map, el, 0);
      let hi = lo;
      while (hi < positionCount(doc) && kindAt(doc, hi) !== "marker") hi++;
      e.preventDefault();
      writeSelection({ lo, hi });
    };

    // The current selection as a model [lo,hi), or null if there's no resolvable
    // selection. Shared by the programmatic API and the keydown link path. Collapsed
    // selections resolve to lo === hi (NOT null).
    // Resolves against THIS binding's doc-view (ctx.getDoc()) + its OffsetMap.
    const resolveRange = (): Sel | null => selOfRange(chooseRange([], readSelectionRange()).range);
    // A DOM range as model offsets, with the live selection's direction; null when it maps to none.
    const selOfRange = (range: StaticRangeLike | null): Sel | null => {
      if (range === null) return null;
      try {
        const { lo, hi } = targetRangeToModel(range, ctx.getDoc(), map);
        // exactOptionalPropertyTypes: omit the key rather than writing `backward: false`.
        return selectionBackward() ? { lo, hi, backward: true } : { lo, hi };
      } catch {
        return null;
      }
    };

    // PRODUCTION "current selection as model offsets" accessor (the
    // selection->model-offset seam -- the gap that kept comment CREATION disabled in the
    // seam-demo page). Unlike debugResolveDomPoint (TEST/DEBUG ONLY, a single-point
    // accessor for exercising the container-addressed descent), this is a real editing-API
    // entry: it reads the LIVE Selection and maps it to a `[from, to)` model range via the
    // SAME resolveRange path onInput/dispatch use. `from`/`to` are offsets in THIS binding's
    // doc-view; a collapsed caret resolves to from === to (never null) so a caller can tell
    // "caret here" from "no selection". Returns null when there is no resolvable selection,
    // OR when the selection lives in a DIFFERENT host than this binding (isForeign): a
    // selection inside a table cell is foreign to the ROOT binding, so `handle`'s
    // root-delegated selectionOffsets() returns null for it rather than a bogus root offset.
    const selectionOffsets = (): { from: number; to: number; backward?: boolean } | null => {
      if (isForeign(selContainer())) return null;
      const r = resolveRange();
      if (r === null) return null;
      return r.backward === true ? { from: r.lo, to: r.hi, backward: true } : { from: r.lo, to: r.hi };
    };

    // ── THE PROBE CHAIN ─────────────────────────────────────────────────────
    //
    // A command's `state.after` builds an evolving PROBE doc: `probe =
    // apply(probe, tx(...))` once per call, so a multi-item command's lookups for
    // each root see the previous roots' moves. Every one of those probes is a NEW store,
    // and `readingOf` memoizes on the store object -- so without this, a Tab over
    // N selected items pays N-1 full `recomputeIndex` walks of the document, one
    // per probe generation, for a batch whose per-item change is a single mark.
    //
    // The loop already HAD every transaction, in order. `advanceProbe` is the
    // only place a probe advances now, and it records what it applied through
    // `recordHint` -- the one construction site (packages/model/src/reading.ts)
    // -- so the next `readingFor` FOLDS those txns onto the previous
    // generation's memoized index instead of rebuilding it.
    //
    // `state.after` is the one probe site, and every read goes through `readingFor`.
    let pendingHints: HintLink[] = [];

    // The chain is handed to the next read and CLEARED, whether or not it was
    // usable -- it is a hint, not a log, and a chain kept past the read it was
    // recorded for is a doc-tracker nobody asked for. It is offered only when it
    // actually ENDS at the doc being read (`apply` returns a fresh object, so
    // that is a reference compare): a probe chain presented to a read of some
    // OTHER doc could never verify, and offering it anyway would report
    // `hint-rejected` -- whose triage note says "chase the seam" -- for a
    // situation that is honestly "no hint for this doc". Verification itself is
    // unchanged and still happens in `readingOf`; this decides only whether
    // there is anything worth presenting.
    const readingFor = (doc: Doc): Reading => {
      const probeChain = pendingHints;
      pendingHints = [];
      if (probeChain.length > 0 && probeChain[probeChain.length - 1]!.after === doc) return readingOf(doc, probeChain);
      // Not a probe read: ask the SEAM. The two chains are never concatenated and must not be --
      // a probe doc branches off `ctx.getDoc()` and is thrown away, so it is not a continuation of
      // the loop's own lineage. Whichever chain ends at the doc in hand is the one that describes
      // it; at most one ever can.
      const seamChain = ctx.takeHints?.();
      const usable = seamChain !== undefined && seamChain[seamChain.length - 1]!.after === doc;
      return readingOf(doc, usable ? seamChain : undefined);
    };

    // The ONE place a probe doc advances. Returns the next probe and records the
    // link, so "the loop has the txs" and "the reads get the txs" cannot drift
    // apart the way they would if a call site did its own push.
    //
    // Stamped with the loop's `nextClock()`, NOT `highClock(probe) + 1`: the whole batch commits
    // as ONE transaction at the loop's clock, so every probe step must resolve registers at that
    // same clock or a later root's lookups see a different document than the commit produces.
    const advanceProbe = (probe: Doc, ops: readonly Op[]): Doc => {
      const txn = { ops, meta: { origin: "probe", peer: alloc.peer, clock: loop.nextClock() } };
      const next = apply(probe, txn);
      pendingHints.push(recordHint(probe, txn, next));
      return next;
    };

    // Effective blockType/parent for a KNOWN marker id -- shared by `blockInfo`
    // (below, which first has to FIND the marker) and the lookups that already
    // have the marker id in hand.
    //
    // THE MARKER QUESTION -- "what is THIS marker's block" -- is
    // `Reading.blockInfo(markerId)`, which is what this function now is. Never
    // re-derive it via `blockAt` on the marker's own offset: `blockAt` is
    // strictly preceding, so it answers with the block BEFORE this one. That
    // composition is gone from this file; the trap is pinned by the BOUNDARY
    // test in packages/model/src/reading.test.ts.
    //
    // "Effective" mirrors segment.ts's own rule for projecting a marker's
    // block: the MARK (turnInto/indent, i.e. a blockType/parent addMark over
    // the marker's own [off, off+1) position) wins when present, falling back
    // to the marker RUN's own markerType/parent field otherwise (a `parent`
    // field of "root" -- not present as a mark -- reads as no parent, i.e.
    // top-level). `Reading.blockInfo` resolves exactly that, off the marker
    // index rather than by scanning the document.
    //
    // `doc` defaults to THIS binding's live doc-view; a command's `state.after`
    // passes an evolving PROBE doc
    // instead, so every lookup this function makes must go through the SAME
    // `doc` param -- never re-derive via ctx.getDoc() internally. `readingFor`
    // is a memo LOOKUP keyed on that doc's own store, so a probe doc reads
    // itself and nothing else; its entry dies with the probe -- and that
    // lookup arrives carrying the probe chain that produced the doc, so
    // a miss is a FOLD of the batch's own txns rather than a document walk.
    const infoForMarker = (markerId: PositionId, doc: Doc = ctx.getDoc()): BlockInfo | null =>
      blockInfoForMarker(readingFor(doc), markerId);

    // The block owning `caretOffset`: its marker id/offset, effective blockType,
    // and effective parent -- the nearest PRECEDING marker (doc.store.blockAt's
    // strictly-preceding contract), read via infoForMarker above. Returns null
    // when the caret has no preceding block marker at all (nothing precedes it
    // in the doc).
    /**
     * The live block a rendered element's `data-z` names, or null when the model no longer holds
     * it. `zid` is `${peer}:${counter}` (render.ts) and a counter is a number, so the last colon is
     * the only separator there can be, even when a peer name itself contains ':'.
     */
    const markerOfZid = (key: string): BlockInfo | null => {
      const at = key.lastIndexOf(":");
      if (at <= 0) return null;
      const counter = Number(key.slice(at + 1));
      if (!Number.isSafeInteger(counter) || counter < 0) return null;
      return infoForMarker({ peer: key.slice(0, at), counter });
    };

    const blockInfo = (caretOffset: number): BlockInfo | null => {
      const doc = ctx.getDoc();
      const markerId = doc.store.blockAt(caretOffset);
      if (markerId === null) return null;
      return infoForMarker(markerId);
    };

    // True iff the block whose marker is `bi.markerId` has NO content of its
    // own -- i.e. the marker run is immediately followed (in doc/run order,
    // skipping tombstones) by another marker, or by nothing at all (doc end).
    // A text/island/inline-object run right after it means real content, so
    // it's non-empty.
    //
    // ── WHY THIS DOES NOT GO THROUGH `Reading.blockSpan` ────────────────────
    //
    // `blockSpan(markerId).text === ""` is a DIFFERENT predicate: an island or
    // inline-object occupies an offset while contributing no text (reading.ts's
    // `spanFrom`), so a list item whose only content is a figure has
    // `text === ""` while this predicate says it has content. Enter after that
    // image must split the item, not outdent it.
    //
    // What DID change is the door: `runsFrom(markerId)` (the bounded iterator
    // Reading itself is built on) starts at this marker's own run, so the walk
    // stops at the first live run after it instead of materialising the whole
    // document to find where to start. Same answer, O(1) live runs examined.
    const isBlockEmpty = (bi: { markerId: PositionId }): boolean => {
      const doc = ctx.getDoc();
      if (doc.store.isDeleted(bi.markerId)) return true; // defensive: bi came from a live blockAt lookup
      let seenSelf = false;
      for (const r of doc.store.runsFrom(bi.markerId)) {
        if (!seenSelf) {
          // `runsFrom` is inclusive of the run holding `markerId`; anything before
          // that (an unknown id yields nothing at all) is not this block's content.
          if (r.kind === "marker" && pidEquals(r.id, bi.markerId)) seenSelf = true;
          continue;
        }
        if (r.deleted) continue;
        return r.kind === "marker"; // immediately followed by another marker -> empty; text/island/inline-object -> has content
      }
      return true; // nothing live follows at all -> doc end (or an unknown marker) -> empty
    };

    // THE HEADLINE. This walked every run in the document and called
    // `infoForMarker` per live marker -- and `infoForMarker` in turn
    // materialised the whole document again to find the run for the id it had
    // just been handed. O(document^2), once per Enter. `Reading.hasChildren` is
    // two map lookups and no loop, because the index keys child counts BY
    // PARENT.
    //
    // BEHAVIOUR CHANGE, DELIBERATE: this never checked the PARENT's own
    // liveness -- it asked only whether some live marker claimed `parentId` --
    // so a retired blockquote with orphaned children answered `true`.
    // `Reading.hasChildren` answers `false` for a deleted parent, on the
    // grounds that `blockInfo(p) === null` and `hasChildren(p) === true` would
    // be the same interface contradicting itself (reading.ts states the full
    // argument). The single call site below passes `bi.markerId` from a live
    // `blockAt` lookup, so no reachable gesture observes the difference.
    const hasChildBlocks = (parentId: PositionId): boolean =>
      readingFor(ctx.getDoc()).hasChildren(parentId);

    // The live selection's collapsed caret offset, or -1 for "no resolvable
    // selection" OR "a real (non-collapsed) range" -- either way, not a single
    // caret offset onSelectionChange below could meaningfully compare against
    // pendingExpectedCaret (a range selection or no selection is never "the
    // burst's own typing", so it always looks like a move).
    const currentCaret = (): number => {
      const r = resolveRange();
      return r !== null && r.hi === r.lo ? r.lo : -1;
    };

    // Pending's other clear trigger, alongside a non-insert edit: the DOM's own
    // selectionchange event, which fires for EVERY caret/selection move --
    // typing included (writeCaret below moves the caret on every insert, and
    // that move fires this same event). The two are told apart by comparing the
    // live caret against pendingExpectedCaret: the insert-consume block in
    // onInput (above resolveRange in file order, but earlier in a keystroke's
    // execution) advances pendingExpectedCaret to plan.caretAfter BEFORE
    // writeCaret runs, so the selectionchange writeCaret triggers sees
    // currentCaret() === pendingExpectedCaret and does nothing -- "the burst's
    // own typing", not a move. A caret landing anywhere ELSE (arrow key, click,
    // Home/End) means something other than this pending intent's own typing
    // moved the caret, and clears it.
    //
    // An armed set may be empty (toggling a mark OFF from inside a run that has
    // it), which is armed: the guard below is null, not empty.
    let normalizingTaskBoundary = false;
    const onSelectionChange = (): void => {
      // selectionchange is document-level: every binding's listener fires for a
      // caret move anywhere. Only the binding that OWNS the current selection
      // should act on it (route to its own pending-format bookkeeping); a caret
      // that moved into another host only drops this binding's armed marks.
      if (isForeign(selContainer())) { if (pendingMarks !== null) clearPending(); return; }
      // A view's control is synthetic DOM before the block's text (a task's checkbox). Chromium can
      // expose `(block, 0)` as an extra keyboard stop; turn it into text-start.
      const s = window.getSelection();
      const anchor = s?.anchorNode;
      if (
        !normalizingTaskBoundary &&
        s?.isCollapsed === true &&
        anchor instanceof HTMLElement &&
        s.anchorOffset === 0 &&
        anchor.firstChild !== null &&
        viewOwned.has(anchor.firstChild)
        // ...AND THE MAP KNOWS THIS BLOCK. `domPointToOffset` throws for a node the map has not
        // got (a list item this render has just created, before the map is rebuilt), and this
        // runs inside a document-level selectionchange listener: typing "[ ] " in the reading
        // page's document threw on every keystroke (87 console errors in one scene) with nothing
        // to catch it. An unmappable caret simply is not a task boundary to normalise.
        && map.blocks.has(anchor)
      ) {
        const offset = domPointToOffset(ctx.getDoc(), map, anchor, 0);
        normalizingTaskBoundary = true;
        writeCaret(offset);
        normalizingTaskBoundary = false;
        return;
      }
      // A caret inside a caretless control a view drew (a details' toggle): WebKit puts ArrowUp/Down
      // there when the block has no text, and types nothing. The reader takes such a point as its
      // gap; the caret is written back where the writer puts that gap. A mapped block must hold it.
      // A view's editable chrome (the callout's tone button) is left to the browser.
      const control = anchor instanceof Node ? (anchor instanceof Element ? anchor : anchor.parentElement)?.closest('[contenteditable="false"]') ?? null : null;
      let block = control !== null && viewOwned.has(control) ? control.parentElement : null;
      while (block !== null && !map.blocks.has(block)) block = block.parentElement;
      if (!normalizingTaskBoundary && s?.isCollapsed === true && anchor instanceof Node && block !== null) {
        normalizingTaskBoundary = true;
        writeCaret(domPointToOffset(ctx.getDoc(), map, anchor, s.anchorOffset));
        normalizingTaskBoundary = false;
        return;
      }
      if (pendingMarks === null) return;
      if (currentCaret() !== pendingExpectedCaret) clearPending();
    };

    // Writes the caret at `offset` and returns the DOM point it resolved, for a caller that needs it too.
    const writeCaret = (offset: number): { node: Node; offset: number } => {
      const doc = ctx.getDoc();
      const p = offsetToDomPoint(doc, map, offset);
      const s = window.getSelection();
      if (!s) return p;
      const r = document.createRange();
      r.setStart(p.node, p.offset);
      r.collapse(true);
      s.removeAllRanges();
      s.addRange(r);
      ctx.groups?.drawn(); // the caret's groups are marked before the browser's selectionchange
      return p;
    };

    // Restores a FULL Sel -- collapsed (a caret, via writeCaret) or a real
    // [lo,hi) span (undo/redo restoring a pre-edit selection that had a range
    // selected, e.g. the type-over headline gesture). Both endpoints go through
    // the same offsetToDomPoint writeCaret already trusts.
    const writeSelection = (sel: Sel): void => {
      const doc = ctx.getDoc();
      if (sel.lo === sel.hi) {
        writeCaret(sel.lo);
        return;
      }
      const a = offsetToDomPoint(doc, map, sel.lo);
      const b = offsetToDomPoint(doc, map, sel.hi);
      const s = window.getSelection();
      if (!s) return;
      // setBaseAndExtent, NOT createRange + addRange. A Range is normalized start<=end by spec, so
      // addRange can only ever produce anchor=start/focus=end -- it FORCES a backward selection
      // forward, losing selection direction. setBaseAndExtent names anchor and focus separately, and
      // replaces the selection outright (no removeAllRanges needed).
      if (sel.backward === true) s.setBaseAndExtent(b.node, b.offset, a.node, a.offset);
      else s.setBaseAndExtent(a.node, a.offset, b.node, b.offset);
      ctx.groups?.drawn();
    };

    // Anchor-based caret snapshot across an edit: Sel is
    // OFFSET-based, so a raw numeric snapshot would land on the wrong character
    // once an edit inserts/deletes text before it. `snapshotCaretAsAnchor`
    // names the live caret/selection via `anchorAt` (packages/model) instead --
    // an anchor re-resolves to the SAME LOGICAL CHARACTER after any edit, no
    // transform math required. This is the primitive `applyExternal`
    // uses to preserve the local caret across a remote transaction.
    //
    // Bias choice: `lo` binds "before" its following atom (anchorAt's `ref` is
    // the atom currently AT `lo`) -- a collapsed caret is conventionally glued
    // to the character it precedes, so typing/inserting AT the caret pushes
    // that atom (and the anchor tracking it) forward, moving the caret past the
    // new text -- exactly typical editor behavior, and what makes row (a) of
    // the three-row gate work (an insert strictly before `lo` shifts the
    // anchored atom's offset, so the restored caret shifts by the insert
    // length; an insert strictly after leaves it untouched -- row (c)).
    // `hi` binds "after" its preceding atom (anchorAt's `ref` is the atom
    // immediately BEFORE `hi`) so a real range's trailing edge stays glued to
    // the LAST character inside the selection, not the first character after
    // it -- an edit at/after `hi` never silently grows the selection. For a
    // COLLAPSED caret (lo === hi) `hi` reuses the exact same anchor as `lo`
    // (rather than independently computing an "after" bias) so the pair always
    // resolves back to lo === hi -- resolveAnchor is a pure function of
    // (doc, anchor), so two IDENTICAL anchors always resolve identically,
    // guaranteeing a caret can never come back as a spurious range.
    const snapshotCaretAsAnchor = (): { lo: Anchor; hi: Anchor; backward?: boolean } | null => {
      const r = resolveRange();
      return r === null ? null : anchorsOf(r);
    };
    const anchorsOf = (r: Sel): { lo: Anchor; hi: Anchor; backward?: boolean } => {
      const d = ctx.getDoc();
      const lo = anchorAt(d, r.lo, "before");
      const hi = r.hi === r.lo ? lo : anchorAt(d, r.hi, "after");
      // Direction rides the snapshot. Without this the flag dies HERE -- before the anchors
      // exist -- and no amount of care in writeSelection can recover it.
      return r.backward === true ? { lo, hi, backward: true } : { lo, hi };
    };
    // A selection offset is never 0, which is before the first block's marker: an anchor whose
    // characters were all at the document's start resolves there, so it lands just after that marker.
    const resolveAnchors = (snap: { lo: Anchor; hi: Anchor; backward?: boolean }, doc: Doc): Sel => {
      const at = (a: Anchor): number => Math.max(resolveAnchor(doc, a), Math.min(1, positionCount(doc)));
      const resolved = { lo: at(snap.lo), hi: at(snap.hi) };
      return snap.backward === true ? { ...resolved, backward: true } : resolved;
    };

    // Re-resolves a snapshot taken by `snapshotCaretAsAnchor` against `doc` (the
    // POST-edit doc -- never re-derived via ctx.getDoc() internally, so a caller
    // mid-transition between old/new doc controls exactly which version this
    // resolves against) and writes the result as the live selection. Returns
    // the resolved Sel so a caller (or a test) can inspect it without a second
    // DOM selection round-trip.
    const restoreCaretFromAnchor = (
      snap: { lo: Anchor; hi: Anchor; backward?: boolean },
      doc: Doc,
    ): Sel => {
      const sel = resolveAnchors(snap, doc);
      writeSelection(sel);
      keepArmedAt(sel);
      return sel;
    };

    // THIS binding's caret-restoration identity, stamped onto every UndoUnit it
    // pushes so a later cross-host undo/redo restores the caret through the
    // binding that OWNS the unit's offsets (see UndoUnit.owner / restoreSel).
    const selfWriter: SelWriter = { host: hostEl, writeSelection };

    // Push an undo unit tagged with this binding as owner, evicting the oldest
    // to stay bounded with History (history.ts's tail-only evict). Every push
    // site funnels through here so no unit can ever be pushed untagged.
    const pushUndo = (u: { group: string; selBefore: Sel; selAfter: Sel }, owner: SelWriter | undefined = selfWriter, ownerBefore: SelWriter = owner): void => {
      undoStack.push({ ...u, owner, ownerBefore });
      if (undoStack.length > loop.getHistory().maxDepth) undoStack.shift();
    };

    // Restore a unit's selection through its OWNING binding, not necessarily
    // this (the acting) one. When the owner is a DIFFERENT host (only reachable
    // with a live table), focus it first so the restored DOM Selection lands in
    // -- and keeps typing focus on -- that ce=true host, then the NEXT undo's
    // keydown naturally routes to the owning binding. The cross-host focus shift
    // this causes mid-gesture is exactly why undo/redo dedupe on `urArmed`
    // (macrotask reset) rather than `handled`: the shift straddles a task
    // boundary and would otherwise let the paired historyUndo beforeinput
    // double-unwind (see urPaired). For a single-binding (flat) doc
    // owner.host === hostEl always, so no focus() fires and owner.writeSelection
    // IS this binding's writeSelection -- byte-identical to the pre-fix call.
    const restoreSel = (owner: SelWriter, sel: Sel): void => {
      if (owner.host !== hostEl && typeof owner.host.focus === "function") owner.host.focus();
      owner.writeSelection(sel);
    };

    // Shared by onInput's edit path and doHistory: re-project THIS host's
    // doc-view and bring its DOM back in sync via the SAME incremental
    // reconcile + observer-drain both paths need (undo's DOM cost is O(dirty)
    // through this exact path -- see incremental-undo.test.ts at the model
    // layer for the underlying guarantee).
    // Reconcile-only: bring THIS host's DOM back in sync with its doc-view and
    // refresh its offset/node maps + touched/removed counters, then drain the
    // shared observer of the records this reconcile just produced. Carries NO
    // cross-binding or notify side effects, so it is the safe primitive another
    // binding's onCommitted (or the mount-level cell-layer refresh) calls to
    // re-sync a host it does NOT own without triggering a syncDom cascade. The
    // observer is mount-owned + rootEl-scoped and shared by every binding; a
    // cell binding's reconcile happens inside its `<td>` (which IS under rootEl),
    // so its mutations flow to this SAME observer -- draining them here (via
    // takeRecords, exactly as the root path does) is what keeps them from being
    // miscounted as escapes with two (or more) bindings live.
    const reconcileHost = (): void => {
      tree = ctx.project(ctx.getDoc());
      // Records not yet delivered are the browser's, and are discarded below as before; one that
      // changed structure means this pass must not trust the last one's DOM.
      if (observer.takeRecords().some((m) => m.type === "childList")) drift++;
      gen = redraw(hostEl, tree, gen.drawn, byType, drawnAt !== drift, grouped());
      drawnAt = drift;
      map = gen.drawn.offsetMap;
      lastTouched = gen.touched;
      lastRemoved = gen.removed;
      ctx.groups?.drawn(); // a cut or a removed group can change which groups are near
      // Drains records our own reconcile call just produced so the
      // MutationObserver callback never sees (and never counts) them as escapes.
      observer.takeRecords();
    };

    const syncDom = (): void => {
      reconcileHost();
      // Cross-binding refresh: a commit on THIS host may have changed
      // the outer doc in a way OTHER live hosts must reflect (a cell edit changes
      // the outer doc's island slot; the root shell + sibling cells re-sync).
      // Runs AFTER this host's own reconcile so the editing host is already
      // current, and BEFORE notify so subscribers observe a fully-synced view.
      ctx.onCommitted?.();
      // Every doc-changing path (onInput edit, applyEdit, doHistory) runs
      // syncDom exactly once per edit -- this is the single choke point where
      // subscribers (a toolbar's refresh signal) get notified, always AFTER
      // doc/map/nodeMap are already the post-edit generation.
      //
      // ORDERING NOTE: notify() fires here, at the END of syncDom -- which the
      // mutating paths call BEFORE their trailing writeSelection/writeCaret. So a
      // `subscribe` listener observes the post-edit DOC (getDoc() is authoritative)
      // but the DOM Selection is NOT YET restored to the caret/range the edit
      // implies (reconcile may have just collapsed it). `subscribe` is therefore a
      // DOC-CHANGE signal only; UI that depends on the SELECTION (e.g. `markAt(state())`
      // at the caret) must ALSO listen to the DOM `selectionchange` event, which
      // fires after the selection is restored -- exactly what the playground toolbar
      // does. (Enforced-nothing: listeners must not synchronously mutate the doc, or
      // they re-enter syncDom -> notify unbounded; a refresh that only reads is safe.)
      notify();
      // Transactions OUT: drain whatever this commit (or, for the
      // pending-mark-consume burst, these TWO commits) queued in loop.commit/
      // loop.undoRedo -- fired AFTER notify(), same choke point, same post-render
      // guarantee. `onCommit` listeners are free to synchronously call `dispatch` (see
      // `loop.runExclusive` below); that call is queued, never nested here.
      loop.drainCommits();
    };

    // An undo/redo always starts a fresh burst: whatever `lastGroup` pointed at
    // no longer sits at the tail of History's log the way it did (undo replaces
    // the unit with an "undo"-kind entry; redo appends a fresh one), so letting
    // a subsequent edit "continue" it would be a stale, meaningless label. Not
    // a correctness bug (topUnitToUndo groups only edit entries), but this
    // keeps the burst state honest.
    const resetBurst = (): void => {
      lastGroup = null;
      lastCaretAfter = -1;
      lastBlock = null;
    };

    // Undo or redo. Either ends any pending format intent -- it isn't "typing right after the
    // toggle" (the burst this pending mark belongs to is exactly what's unwound or replayed). The
    // unit's selection comes back through the binding that owns it. A unit with no entry (a
    // repair's) has none; grouped, the selection is written anyway, since a cut may have moved its
    // anchor (groups.ts).
    const doHistory = (kind: "undo" | "redo"): void => {
      if (pendingMarks !== null) clearPending();
      const stackOf = (k: "undo" | "redo"): UndoUnit[] => (k === "undo" ? undoStack : redoStack);
      const snap = ctx.groups && stackOf(kind).length === 0 ? snapshotCaretAsAnchor() : null;
      if (!ctx.applyHistory(kind)) return; // nothing to undo or redo -- exact no-op
      syncDom();
      const entry = stackOf(kind).pop();
      resetBurst();
      if (entry) {
        stackOf(kind === "undo" ? "redo" : "undo").push(entry);
        if (kind === "undo") restoreSel(entry.ownerBefore, entry.selBefore);
        else restoreSel(entry.owner, entry.selAfter);
      } else if (snap) restoreCaretFromAnchor(snap, ctx.getDoc());
    };

    // A handle for each block of `doc`, made when first asked for: `handleOf` for a block known to
    // be drawn (the caret's), `block` for any id, undefined unless drawn. Where a block is drawn
    // comes from the session projector while `drawn` is the tree it returned last (the root's
    // tree), at the cost of the block and its children; for any other tree (a cell's, the one
    // `after` projects, or the root's once a later edit drew another) it is indexed from `drawn`,
    // in one walk, the first time it is asked, with a drawn container with no id (a shadow) skipped.
    const blockHandles = (doc: Doc, drawn: ProjTree) => {
      const made = new Map<string, BlockHandle | undefined>();
      let placed: Map<string, Place> | undefined;
      const placeOf = (id: PositionId): Place | undefined => {
        // Asked each time: a handle read after a later edit (a host holding `state()`) finds the
        // projector moved on, and walks the tree it was made from.
        const kept = placed === undefined ? placesOf(p, drawn) : undefined;
        if (kept !== undefined) {
          const place = kept(id);
          placeVisits += place === undefined ? 1 : 1 + place.children.length;
          return place;
        }
        if (placed === undefined) {
          const index = new Map<string, Place>();
          const visit = (nodes: readonly ChildNode[], parent: PositionId | undefined): void => {
            for (const n of nodes) {
              placeVisits++;
              if (n.kind === "block") index.set(serializePositionId(n.id), { parent, children: n.children.map((c) => c.id) });
              visit(n.children, n.kind === "block" ? n.id : parent);
            }
          };
          visit(drawn.children, undefined);
          placed = index;
        }
        return placed.get(serializePositionId(id));
      };
      const handleOf = (id: PositionId): BlockHandle | undefined => {
        const key = serializePositionId(id);
        if (!made.has(key)) {
          const bi = infoForMarker(id, doc);
          const text = bi === null ? null : blockModelTextOf(doc, id);
          made.set(key, bi === null || text === null ? undefined : {
            id, type: bi.type, attrs: fitting(attributesAt(doc, bi.off), schema.block(bi.type)?.attrs ?? {}),
            text, length: text.length, isEmpty: text.length === 0,
            get parent() {
              const parent = placeOf(id)?.parent;
              return parent === undefined ? undefined : handleOf(parent);
            },
            get children() {
              return (placeOf(id)?.children ?? []).flatMap((c) => handleOf(c) ?? []);
            },
          });
        }
        return made.get(key);
      };
      return { handleOf, block: (id: PositionId) => (placeOf(id) === undefined ? undefined : handleOf(id)) };
    };

    // The selection `r` as a command reads it, or null when it names no block.
    const selectionAt = (doc: Doc, r: Sel, handleOf: (id: PositionId) => BlockHandle | undefined): EditorSelection | null => {
      const pointAt = (o: number): Point | null => {
        const bi = blockInfo(o);
        const block = bi === null ? undefined : handleOf(bi.markerId);
        return bi === null || block === undefined ? null : { block, offset: o - bi.off - 1 };
      };
      const start = pointAt(r.lo);
      if (start === null) return null;
      if (r.hi === r.lo + 1) {
        for (const run of doc.store.runsFrom(positionIdAt(doc, r.lo))) {
          if (run.kind === "island") return { kind: "island", island: { id: run.id, type: run.islandType }, ...start };
          break;
        }
      }
      const end = r.hi === r.lo ? start : pointAt(r.hi);
      if (end === null) return null;
      if (r.hi === r.lo) return { kind: "cursor", ...start };
      return r.backward === true ? { kind: "range", anchor: end, focus: start, start, end } : { kind: "range", anchor: start, focus: end, start, end };
    };

    // `doc` as a command reads it, drawn as `drawn`, with the selection `selectionIn` reads from
    // its handles. `after` draws its result as this host would.
    const stateOf = (doc: Doc, drawn: ProjTree, selectionIn: (handles: ReturnType<typeof blockHandles>) => EditorSelection | null): EditorState | null => {
      const handles = blockHandles(doc, drawn);
      const selection = selectionIn(handles);
      if (selection === null) return null;
      return {
        doc, schema, views, selection, block: handles.block, ...(pendingMarks === null ? {} : { nextMarks: pendingMarks }), id: (count) => alloc.alloc(count ?? 1)[0]!,
        after: (ops) => {
          const next = advanceProbe(doc, ops);
          return stateOf(next, project(next, undefined, { schema }), ({ block }) => {
            const kept = (p: Point): Point => {
              const moved = block(p.block.id);
              if (moved === undefined) throw new Error(`after: the selection's block ${p.block.id.peer}:${p.block.id.counter} is no longer drawn`);
              return { block: moved, offset: p.offset };
            };
            const s = selection;
            if (s.kind === "cursor") return { kind: "cursor", ...kept(s) };
            if (s.kind === "island") {
              // The island's own place now: the block it stands in and its offset there.
              const at = next.store.isDeleted(s.island.id) ? null : offsetOf(next, s.island.id);
              const owner = at === null ? null : next.store.blockAt(at);
              const moved = owner === null ? undefined : block(owner);
              if (at === null || moved === undefined) throw new Error(`after: the selected island ${s.island.id.peer}:${s.island.id.counter} is no longer drawn`);
              return { ...s, block: moved, offset: at - offsetOf(next, moved.id)! - 1 };
            }
            const start = kept(s.start), end = kept(s.end);
            return s.anchor === s.start ? { kind: "range", anchor: start, focus: end, start, end } : { kind: "range", anchor: end, focus: start, start, end };
          })!;
        },
      };
    };

    const stateAt = (r: Sel): EditorState | null => {
      const doc = ctx.getDoc();
      states++;
      return stateOf(doc, tree, ({ handleOf }) => selectionAt(doc, r, handleOf));
    };

    // The first edit `commands` return for the selection `r`. A command that throws is skipped
    // and reported; the next one is asked.
    const editAt = (r: Sel, commands: readonly Command[], key: string): Edit | null => {
      const state = stateAt(r);
      if (state === null) return null;
      for (const command of commands) {
        try {
          const edit = command(state);
          if (edit !== null) return edit;
        } catch (e) {
          opts?.onSkip?.({ code: "hook-threw", detail: `a command for "${key}" threw and was skipped: ${e instanceof Error ? e.message : String(e)}` });
        }
      }
      return null;
    };

    // `s` with both ends inside the live document.
    const clampSel = (s: Sel): Sel => {
      const count = positionCount(ctx.getDoc());
      return { ...s, lo: Math.max(0, Math.min(s.lo, count)), hi: Math.max(0, Math.min(s.hi, count)) };
    };

    // An edit's selection as offsets in the live document, each point held inside its block; null
    // when it has none, or names a block the document does not hold.
    const selOf = (s: Edit["selection"]): Sel | null => {
      const doc = ctx.getDoc();
      const offset = (p: EditPoint): number | null => {
        const text = blockModelTextOf(doc, p.block);
        return text === null ? null : offsetOf(doc, p.block)! + 1 + Math.max(0, Math.min(p.offset, text.length) || 0);
      };
      const anchor = s === undefined ? null : offset(s.anchor);
      const focus = s?.focus === undefined ? anchor : offset(s.focus);
      if (anchor === null || focus === null) return null;
      return focus < anchor ? { lo: focus, hi: anchor, backward: true } : { lo: anchor, hi: focus };
    };

    // `r` as an edit's selection: each end by its block and offset in the live document; undefined
    // when an end is in no block.
    const pointsOf = (r: Sel): Edit["selection"] => {
      const at = (o: number): EditPoint | null => {
        const bi = blockInfo(o);
        return bi === null ? null : { block: bi.markerId, offset: o - bi.off - 1 };
      };
      const lo = at(r.lo), hi = at(r.hi);
      if (lo === null || hi === null) return undefined;
      return r.backward === true ? { anchor: hi, focus: lo } : { anchor: lo, focus: hi };
    };

    // Applies a command's edit to the selection `before` it was computed for. Ops are their OWN
    // undo unit: a fresh group, never joined to a typing burst, and `resetBurst()` after so a
    // later keystroke cannot continue into it. Undo restores `before`, direction included.
    // An edit with ops that names no selection keeps `before` by block and offset; when one of its
    // blocks is gone (joined into another, or removed), by the characters at its ends, as
    // `applyExternal` keeps the caret, so a caret in a joined block lands where its text went.
    // `nextMarks` alone arms the schema's plain marks it names for the next typed text, at `before`'s caret.
    // An edit that asks for nothing counts as a bail.
    const applyEdit = (before: Sel, edit: Edit): void => {
      if (edit.ops !== undefined && edit.ops.length > 0) {
        if (pendingMarks !== null) clearPending();
        const kept = edit.selection ?? pointsOf(before);
        const anchors = edit.selection === undefined ? anchorsOf(before) : undefined;
        const group = `group-${groupSeq++}`;
        ctx.commit({ ops: edit.ops, meta: { origin: "user", peer: alloc.peer, undoGroup: group } }, "edit");
        syncDom();
        const selAfter = clampSel(selOf(kept) ?? (anchors === undefined ? before : resolveAnchors(anchors, ctx.getDoc())));
        writeSelection(selAfter);
        pushUndo({ group, selBefore: before, selAfter });
        redoStack = [];
        resetBurst();
      } else if (edit.selection !== undefined) {
        const sel = clampSel(selOf(edit.selection) ?? before);
        // A selected island holds the focus, as a click or Backspace toward it leaves it.
        const doc = ctx.getDoc();
        if (sel.hi - sel.lo === 1 && kindAt(doc, sel.lo) === "island") renderedIsland(positionIdAt(doc, sel.lo))?.focus({ preventScroll: true });
        writeSelection(sel);
        keepArmedAt(sel);
      } else if (edit.nextMarks !== undefined) {
        // Empty is armed too: the next typed text gets no plain mark, whatever it would inherit.
        pendingMarks = new Set([...edit.nextMarks].filter((name) => valued(schema.mark(name), undefined)));
        // A selectionchange that fires here still sees the caret at this offset and keeps pending.
        pendingExpectedCaret = before.lo;
        notify(); // a toolbar reading `state()` lights up
      } else {
        bailed++;
      }
    };

    // A gesture's commands, claimed or not. A claimed gesture is prevented; its edit is applied
    // once, by whichever of a keydown and its beforeinput arrives first (`handled`); the second
    // is prevented without asking any command. Another signal of the claiming one's kind is a new
    // gesture and is asked. A claim that asks for nothing counts as a bail.
    // The commands are asked at `at`, and undo restores `r`; `once: false` leaves `handled` unset,
    // for a gesture no second signal follows.
    const claim = (e: Event, r: Sel | null, commands: readonly Command[], key: string, at = r, once = true): boolean => {
      if (handled && (claimedBy === null || claimedBy === e || claimedBy.type !== e.type)) {
        e.preventDefault();
        return true;
      }
      const edit = at === null ? null : editAt(at, commands, key);
      if (r === null || edit === null) return false;
      e.preventDefault();
      if (once) markHandled(e);
      loop.runExclusive(() => applyEdit(r, edit));
      return true;
    };

    const run = (command: Command): boolean => {
      const r = resolveRange();
      const edit = r === null ? null : editAt(r, [command], "run");
      if (r === null || edit === null) return false;
      applyEdit(r, edit);
      return true;
    };

    // Shared commit tail for a CALLER-PREPARED Op[] as ONE transaction, ONE undo unit --
    // never continues a typing burst, never coalesces with whatever came before. The ONE
    // commit primitive both `commitInsertAt` (below) and `onCompositionEnd` use.
    //
    // `selBefore` is OPTIONAL: a caller who already knows which selection this edit targeted
    // (`commitInsertAt`'s caller has the live resolved range in hand) passes it explicitly, so
    // `backward` rides along by construction -- same direction discipline `applyEdit` follows.
    // A caller with no such range (`onCompositionEnd`'s net-effect commit: there is no single
    // "the selection this edit targeted", only hunks scattered across a diff) gets a DERIVED
    // collapsed caret instead. NOT `resolveRange()`: for onCompositionEnd (this primitive's
    // only selBefore-omitting caller today), the live DOM selection at this instant ALREADY
    // reflects the post-composition text -- the browser wrote it before compositionend ever
    // fired -- so resolving that already-mutated DOM against the pre-commit doc/map can
    // produce an offset past the pre-commit doc's own bounds (composing "helo"->"hello" left
    // the DOM caret at in-block offset 9 while the pre-commit doc had only 9 live positions,
    // 0..8), which a later undo()'s writeCaret/offsetToDomPoint threw on ("offset N maps to no
    // block") -- caught by this file's "ONE transaction, ONE undo unit" gate.
    //
    // The DERIVATION (clamping alone is SAFE but not CORRECT): `caretAfter` is already in the AFTER-commit doc's offset space (once the
    // diff that produced `ops` is applied, the DOM caret's in-block offset IS a model offset --
    // no hunk arithmetic needed). Subtracting the commit's own net position delta
    // (`positionCount(after) - positionCount(before)`) walks that same caret back into the
    // BEFORE-commit doc's offset space, which is exactly where the user's caret sat when
    // composition started IF the edit region sat entirely at-or-before the final caret (true
    // for ordinary typing/composition, where the edit tracks the caret). Measured: a mid-block
    // composition ("Say helo world" -> "Say hello world", net +1 position) under clamping alone
    // left undo's restored caret off by exactly that delta (in-block 9 instead of 8, silently, on
    // EVERY mid-block composition -- the end-of-block fixtures in this file's test suite never
    // exercised it because the delta happens to vanish there). Still clamped into
    // `[0, positionCount(before)]` as a FLOOR/CEILING, not as the answer -- the clamp is what
    // keeps a degenerate case safe (never throws), the subtraction is what makes the common
    // case correct.
    const commitOps = (ops: readonly Op[], caretAfter: number, selBefore?: Sel): boolean => {
      if (ops.length === 0) return false;
      const beforeDoc = ctx.getDoc();
      const group = `group-${groupSeq++}`;
      const meta = { origin: "user" as const, peer: alloc.peer, undoGroup: group };
      const txn = { ops, meta };
      ctx.commit(txn, "edit");
      syncDom();
      const afterDoc = ctx.getDoc();
      const clamped = Math.max(0, Math.min(caretAfter, positionCount(afterDoc)));
      const selAfter: Sel = { lo: clamped, hi: clamped };
      writeSelection(selAfter);
      if (selBefore === undefined) {
        const netDelta = positionCount(afterDoc) - positionCount(beforeDoc);
        const derived = Math.max(0, Math.min(caretAfter - netDelta, positionCount(beforeDoc)));
        selBefore = { lo: derived, hi: derived };
      }
      pushUndo({ group, selBefore, selAfter });
      redoStack = [];
      resetBurst();
      return true;
    };

    // A bare `[lo,hi)` text replace, as its own fresh undoGroup, via the ONE commit tail
    // above. `range` is passed through as `commitOps`'s explicit `selBefore` -- the live
    // resolved selection this edit targeted, `backward` and all -- rather than letting
    // `commitOps` derive one, since this caller (unlike onCompositionEnd) already knows it.
    const commitInsertAt = (range: Sel, str: string): boolean => {
      const doc = ctx.getDoc();
      const intent: Intent = { kind: "replace", lo: range.lo, hi: range.hi, text: str };
      const plan = planEdit(doc, alloc, intent, undefined, schema); // no group: commitOps mints its own
      if (!plan) return false;
      return commitOps(plan.txn.ops, plan.caretAfter, range);
    };

    // A focused ce=false island does not reliably produce beforeinput after a Delete or
    // Backspace keydown. Commit its already-resolved atomic selection directly while keeping
    // ordinary text selections on the browser's authoritative beforeinput path.
    // Takes the full `Sel` (its one caller already holds the `resolveRange()` result
    // synchronously, see onKeyDown's Backspace/Delete branch below) rather than loose
    // `lo`/`hi`, so a backward-selected atomic island's direction survives into `selBefore`.
    const commitAtomicDelete = (range: Sel): boolean => {
      const doc = ctx.getDoc();
      const group = `group-${groupSeq++}`;
      const plan = planEdit(doc, alloc, { kind: "delete", lo: range.lo, hi: range.hi }, group, schema);
      if (!plan) return false;
      ctx.commit(plan.txn, "edit");
      syncDom();
      const caret = Math.max(0, Math.min(plan.caretAfter, positionCount(ctx.getDoc())));
      writeCaret(caret);
      pushUndo({ group, selBefore: range, selAfter: { lo: caret, hi: caret } });
      redoStack = [];
      resetBurst();
      return true;
    };

    // Backspace from the empty leaf immediately after a void is a two-step deletion: retire
    // the empty block now and select the void, so a SECOND Backspace is the explicit gesture
    // that removes it. Letting the browser own this boundary makes getTargetRanges() select the
    // ce=false island itself, skipping that intermediate state and deleting content too early.
    const commitEmptyBlockBeforeIsland = (
      block: { markerId: PositionId; off: number },
      range: Sel,
      islandId: PositionId,
    ): void => {
      const doc = ctx.getDoc();
      const group = `group-${groupSeq++}`;
      const meta = { origin: "user", peer: alloc.peer, undoGroup: group };
      const txn = tx(meta, spliceAt(doc, block.off, 1, [], undefined, undefined, alloc.alloc(1)[0]!));
      ctx.commit(txn, "edit");
      syncDom();

      const islandOffset = block.off - 1;
      const selectedIsland: Sel = { lo: islandOffset, hi: islandOffset + 1 };
      renderedIsland(islandId)?.focus({ preventScroll: true });
      writeSelection(selectedIsland);
      pushUndo({ group, selBefore: range, selAfter: selectedIsland });
      redoStack = [];
      resetBurst();
    };

    // The no-selection fallback: the doc's live end, which every block drawn reaches.
    const docEnd = (d: Doc): { lo: number; hi: number } => {
      const end = positionCount(d);
      return { lo: end, hi: end };
    };

    // Programmatic model-authoritative insert (the DX façade's `type` delegates
    // here). Mirrors applyEdit's commit/syncDom/writeSelection/undo tail.
    // Inserts at the current selection; with NO resolvable selection (e.g. right
    // after mount, before any user caret) it falls back to the doc's LIVE end so
    // `editor.type()` works immediately. One undo unit.
    const insertText = (str: string): void => {
      const doc = ctx.getDoc();
      if (str.length === 0) return;
      const r = resolveRange() ?? docEnd(doc);
      commitInsertAt(r, str);
    };

    // Commands IN: commit a caller-built op (or ops) through the exact
    // same commit/syncDom/writeSelection/pushUndo/resetBurst tail as applyEdit and
    // insertText above -- one compound transaction, one undo unit, real render.
    // Unlike those two, dispatch's ops arrive fully-formed from OUTSIDE (a demo,
    // a collab client): there's no planEdit call computing a caretAfter for
    // them, so the selection policy here is deliberately simple and documented,
    // not a general "map the caret through this op" solver (that's the
    // anchor-based `applyExternal` seam's job, a later capability):
    //   - snapshot the CURRENT selection (or the doc's live end, if none is
    //     resolvable -- same fallback insertText uses) before committing;
    //   - after committing, if BOTH endpoints are still valid offsets in the
    //     new doc (<= its new positionCount), keep them EXACTLY as they were --
    //     this is the common case for a structural island op (addRow/
    //     removeColumn and friends occupy exactly one root position each,
    //     unaffected by their own internal structural changes, so a caret
    //     anywhere else in the doc is untouched by construction);
    //   - otherwise (the op shrank the doc below the old caret, e.g. a delete
    //     dispatched past it) clamp both endpoints to the new live end, so the
    //     caret lands at a valid, nearby offset rather than a stale one.
    // A no-op dispatch (empty ops array) commits nothing and pushes no undo
    // unit -- mirrors insertText's `str.length === 0` early return.
    // `caretIn`: the caret is in another host (a table cell, or the root), which owns it.
    // This binding writes no caret of its own, and the undo step is that host's to restore.
    // `caretFrom`: the caret was in another host and `select` moves it here; undo puts it back
    // through `caretFrom`.
    const dispatch = (op: Op | readonly Op[], opts?: { select?: Sel; caretIn?: SelWriter; caretFrom?: SelWriter }): void => {
      const ops: Op[] = Array.isArray(op) ? [...op] : [op];
      if (ops.length === 0) return;
      const doc = ctx.getDoc();
      // A genuinely empty nested slot is projected with an implicit text block purely so it
      // has a visible host. Its synthetic marker is intentionally absent from the Doc, so
      // selection resolution cannot address it. A handle dispatch still lands here when the
      // selection sits in such a slot and no focus seeded it; its pre-selection is the empty
      // range [0,0).
      const before = positionCount(doc) === 0 ? { lo: 0, hi: 0 } : resolveRange() ?? docEnd(doc);
      const group = `group-${groupSeq++}`;
      const meta = { origin: "user", peer: alloc.peer, undoGroup: group };
      const txn = { ops, meta };
      ctx.commit(txn, "dispatch");
      syncDom();
      // `opts.select` is the caller SAYING where the caret belongs, in post-commit
      // offsets. The preserve-or-clamp fallback below is a guess, and once an op
      // changes how many positions precede the caret that guess is only right by
      // luck: the stale offset stays "valid" whenever there is more document after
      // this block, so the caret silently lands in the NEXT one. Measured against a
      // real document — a `> ` conversion left the caret one position past
      // where the author was typing, a ```fence five. A caller composing a
      // structural op knows where the caret belongs; nothing in here can.
      // Direction's headline site: `clampSel` spreads its source, so `backward` rides along.
      const selAfter = clampSel(opts?.select ?? before);
      if (opts?.caretIn === undefined) writeSelection(selAfter);
      pushUndo({ group, selBefore: before, selAfter }, opts?.caretIn, opts?.caretFrom);
      redoStack = [];
      resetBurst();
    };

    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === "Enter" && !e.isComposing) {
        enterPending = e.shiftKey ? "Shift-Enter" : "Enter";
        setTimeout(() => { enterPending = undefined; }, 0);
      }
      if (isViewOwnedEvent(e.target) && !(e.target instanceof HTMLInputElement && e.target.type === "checkbox")) return;
      // ROUTING: a keydown while the caret is in another binding's host bubbles
      // to rootEl too (structural Tab/Backspace/Delete, Cmd+Z, Cmd+B/I/K). Bail
      // unless the selection is ours -- the owning binding handles it.
      if (isForeign(selContainer() ?? (e.target instanceof Node ? e.target : null))) return;
      const key = e.key.toLowerCase();
      if ((key === "backspace" || key === "delete") && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const islandEl = selectedAtomicIsland();
        const range = islandEl === null ? null : resolveRange();
        if (range !== null && range.lo < range.hi) {
          e.preventDefault();
          markHandled();
          loop.runExclusive(() => commitAtomicDelete(range));
          return;
        }
      }
      if (key === "arrowdown" && e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && selectedAtomicIsland() !== null) {
        // A focused ce=false island has no native caret for macOS's document-end gesture to
        // move. Hand the gesture back to the owning editing host, then write the real model
        // end. offsetToDomPoint maps an ending island to its parent block boundary.
        e.preventDefault();
        hostEl.focus({ preventScroll: true });
        writeCaret(positionCount(ctx.getDoc()));
        return;
      }
      if ((key === "backspace" || key === "delete") && !e.metaKey && !e.ctrlKey && !e.altKey) {
        // The keymaps first, for any selection. Unclaimed, Backspace in an empty block just after
        // an island selects the island, and core keeps an empty first block. Every other
        // Backspace or Delete falls through to beforeinput/browser handling unchanged.
        const r = resolveRange();
        const composing = e.isComposing || gate.composing();
        const name = keyOf(e);
        const commands = composing ? [] : boundTo(name);
        if (commands.length > 0 && claim(e, r, commands, name)) return;
        const bi = key === "backspace" && r !== null && r.lo === r.hi ? blockInfo(r.lo) : null;
        const atStart = r !== null && bi !== null && r.lo === bi.off + 1 ? bi : null;
        if (r === null || atStart === null) return;
        const leaf = isBlockEmpty(atStart) && !hasChildBlocks(atStart.markerId);
        const precedingIslandId = leaf ? islandImmediatelyBefore(atStart) : null;
        if (precedingIslandId !== null) {
          e.preventDefault();
          markHandled();
          loop.runExclusive(() => commitEmptyBlockBeforeIsland(atStart, r, precedingIslandId));
          return;
        }

        // WEBKIT REMOVES THE LEADING EMPTY BLOCK ON BACKSPACE WITHOUT FIRING `beforeinput`, and
        // it does so for EVERY block type but one. The model then keeps its block while the DOM
        // has none, so typing lands in unmapped DOM: input rules never fire, nothing is committed,
        // and the surface behaves exactly as the owner described it -- "like the editor was
        // unmounted and now I'm just editing an uncontrolled contenteditable".
        //
        // Measured, Backspace at the start of the lone remaining element:
        //
        //             lone empty p   lone empty h2   lone empty blockquote   lone empty pre   lone li
        //   chromium   beforeinput    beforeinput     beforeinput             beforeinput      beforeinput
        //   webkit     NONE           NONE            NONE                    NONE             beforeinput
        //
        // THIS USED TO SAY `bi.type === "paragraph"`, which closed the reported shape instead of
        // the class -- and the shape a reader actually reaches is the HEADING, because a
        // document commonly begins with a headline typed as "# ...". Clear that headline and the
        // last block left is an empty <h1>; the guard stood by and WebKit ate it.
        //
        // Refusing costs nothing anywhere else: a first block has nothing before it to merge into,
        // so `planEdit` already returns null and Chromium already refuses this gesture through the
        // `!plan` exit. This makes WebKit agree with Chromium rather than inventing a behaviour.
        if (!composing && atStart.off === 0 && leaf) {
          e.preventDefault();
          markHandled();
        }
        return;
      }
      const mod = e.metaKey || e.ctrlKey;
      if (mod && key === "z") {
        e.preventDefault();
        if (urPaired(e)) return; // paired signal of this gesture -- consume + disarm
        // Re-entrancy guard: a NATIVE Cmd+Z/Cmd+Shift+Z
        // reaches doHistory directly (never through the already-wrapped
        // `undo`/`redo` MountHandle entries), so this call site is the guard's
        // own seam -- wrapping doHistory itself would double-wrap the
        // API path instead.
        loop.runExclusive(() => doHistory(e.shiftKey ? "redo" : "undo"));
        return;
      }
      // KeyboardEvent has no getTargetRanges() -- the live Selection is the only span source
      // on this signal.
      const name = keyOf(e);
      const commands = name === "Enter" || e.isComposing || gate.composing() ? [] : boundTo(name);
      if (commands.length > 0 && claim(e, resolveRange(), commands, name)) return;
    };

    // CHROMIUM DROPS THE HTML FROM A PASTE'S beforeinput. Its `paste` event carries both
    // flavours, but the `insertFromPaste` beforeinput that follows it carries only text/plain
    // -- measured on a copy made inside this editor: paste types=[text/plain,
    // text/html], beforeinput types=[text/plain]. Reading beforeinput alone turned every
    // in-editor copy into a plain-text paste there: formatting, nesting and todo state lost.
    // WebKit carries both on beforeinput. And with an island selected, Chromium's beforeinput
    // carries no clipboard at all (measured on the kitchen sink: a plain-text paste over a
    // selected figure was refused). The `paste` event always fires first, so its text and HTML
    // are held for exactly the beforeinput it announces and dropped on the next task.
    let pendingPaste: { readonly text: string; readonly html: string } | undefined;
    // Set by an uncomposed Enter keydown, for the beforeinput it produces: which Enter it was.
    let enterPending: "Enter" | "Shift-Enter" | undefined;
    const onPasteEvent = (e: ClipboardEvent): void => {
      const text = e.clipboardData?.getData("text/plain") ?? "", html = e.clipboardData?.getData("text/html") ?? "";
      pendingPaste = text || html ? { text, html } : undefined;
      if (pendingPaste !== undefined) setTimeout(() => { pendingPaste = undefined; }, 0);
    };
    const takePaste = (): { readonly text: string; readonly html: string } | undefined => {
      const held = pendingPaste;
      pendingPaste = undefined;
      return held;
    };
    // Whether the live caret is in a block that holds no line break: resolved as
    // `flushComposition` resolves it, from the DOM node, never from an offset, which a composition
    // has moved past the model. A caret it cannot resolve is not known to be in one.
    const caretInProse = (): boolean => {
      const sel = readSelectionRange();
      if (sel === null) return false;
      let markerId: PositionId;
      try {
        markerId = findBlock(map, sel.startContainer).entry.markerId;
      } catch {
        return false;
      }
      const type = infoForMarker(markerId)?.type;
      return type !== undefined && schema.block(type)?.multiline !== true;
    };

    const onInput = (e: InputEvent): void => {
      // A form control (an island's own <input>, say) edits itself, never the document.
      if (isViewOwnedEvent(e.target) || e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      // ROUTING: a beforeinput fired at a cell host bubbles to
      // rootEl, so the root binding's listener also fires. Bail unless the
      // selection is inside THIS binding's host -- the owning binding acts (and
      // preventDefault()s) alone. Bailing here does NOT preventDefault: the
      // owning binding already did (or will), and a foreign event is not this
      // binding's edit to control or count.
      // With no live selection, the event's target (its editing host) says whose it is.
      if (isForeign(selContainer() ?? (e.target instanceof Node ? e.target : null))) return;
      if (e.inputType === "historyUndo" || e.inputType === "historyRedo") {
        // Routed straight to History -- NEVER through the range reader/valve
        // below: an undo/redo has no model span of its own to compute,
        // and reading one from a stale/synthetic target range would be wrong.
        e.preventDefault();
        if (!urPaired(e)) {
          // Re-entrancy guard: same reasoning as
          // onKeyDown's Cmd+Z branch above -- this is the native beforeinput
          // counterpart, also unwrapped by any MountHandle entry.
          loop.runExclusive(() => doHistory(e.inputType === "historyUndo" ? "undo" : "redo"));
        }
        return;
      }
      // A bound format type: resolved via the SAME valve (getTargetRanges + getSelection
      // fallback) the typing edit path below uses, but never part of a typing burst. An
      // unbound or unclaimed one falls through and is refused below like any inputType nothing models.
      const formatCommands = e.inputType.startsWith("format") ? boundTo(`input:${e.inputType}`) : [];
      if (formatCommands.length > 0) {
        const targetRanges: readonly StaticRangeLike[] =
          typeof e.getTargetRanges === "function" ? e.getTargetRanges() : [];
        const { range, source } = chooseRange(targetRanges, readSelectionRange());
        if (claim(e, selOfRange(range), formatCommands, `input:${e.inputType}`)) {
          if (source === "fallback") fallbacks++;
          else if (source === "multi-first") multiRange++;
          return;
        }
      }
      // A bound character, word or line delete, for a delete no key asked about (a phone
      // keyboard's, or macOS's Ctrl+K): asked at the selection as it stands, as its key would be,
      // not at what the browser would delete. Not while composing, as a key's bindings are not:
      // the delete is the composition's own.
      const deleteCommands = e.inputType.startsWith("delete") && !e.isComposing && !gate.composing() ? boundTo(`input:${e.inputType}`) : [];
      if (deleteCommands.length > 0 && claim(e, resolveRange(), deleteCommands, `input:${e.inputType}`)) return;
      // A mod-key keydown gesture we already handled (Ctrl+K link, Ctrl+B/I format) can be
      // accompanied by a residual NATIVE beforeinput for the same physical gesture -- most
      // notably macOS's Ctrl+K "kill to end of line" (deleteHardLineForward). The format branch
      // above already consults `handled` for its own inputTypes; the undo/redo (Ctrl+Z / z) path
      // consults `urArmed` and returns EARLIER, before this gate. Any OTHER inputType arriving
      // while `handled` is set is such a residual native edit and must NOT be replayed as a model
      // edit. Suppress it (preventDefault so the browser's native edit doesn't happen either).
      if (handled) {
        e.preventDefault();
        return;
      }
      if (isComposition(e.inputType) || !e.cancelable) {
        // Composition must not be intercepted (would break IME); a
        // non-cancelable event can't be preventDefault()'d at all. Either way
        // we don't control what the browser is about to do to the DOM. This is
        // NOT counted in `escapes` directly -- if the browser's un-prevented
        // default goes on to mutate the DOM, the MutationObserver (still
        // attached and un-drained on this path) will count it there. Counting
        // it here too would double-count the same mutation.
        bailed++;
        return;
      }
      // A PLAIN Enter is a paragraph break whatever inputType the engine chose for it. Chromium
      // reports Enter in an empty todo item -- caret beside the item's non-editable checkbox -- as
      // `insertLineBreak` (measured), which this surface refuses as Shift+Enter; the
      // Enter did nothing and the todo list could not be left. Playwright's WebKit reports
      // Shift+Enter as `insertParagraph`, even in a bare contenteditable (measured 2026-12-21,
      // 'Mirror the Enter rule'), so it split the line. The keydown just before says which key it
      // really was.
      const inputType = e.inputType === "insertLineBreak" && enterPending === "Enter" ? "insertParagraph"
        : e.inputType === "insertParagraph" && enterPending === "Shift-Enter" ? "insertLineBreak" : e.inputType;
      enterPending = undefined;
      // An Enter while a composition is open, that will split or take a line (Enter anywhere,
      // Shift+Enter in a block declared multiline), with commands bound or not: the DOM is ahead
      // of the model, so the composed text is committed first and the composition ends, and
      // everything below reads the document after it. Declined, the model is still behind: the
      // Enter is refused, as the `!intent` and no-plan arms below refuse, since a split planned
      // on that model, or the browser's own, loses the composed text at the next reconcile; the
      // composition stays open for compositionend. A Shift+Enter the surface refuses anyway
      // commits nothing and leaves the composition open. Each declined Enter counts its decline;
      // compositionend does not count that decline again.
      const enterKey = inputType === "insertParagraph" ? "Enter" : inputType === "insertLineBreak" ? "Shift-Enter" : undefined;
      const flush = enterKey !== undefined && gate.composing() && (enterKey === "Enter" || !caretInProse()) ? flushComposition() : undefined;
      if (flush !== undefined && flush !== true) {
        countDecline(flush);
        enterDeclines.add(flush);
        e.preventDefault();
        return;
      }
      const flushed = flush === true;
      if (flushed) {
        endComposition();
        flushedEnters++;
      }
      // Still composing: a Shift+Enter in a block that holds no line break, refused as the
      // `!intent` arm below refuses it, but here, before any offset is read against a model the
      // composition has moved past (one read past this block's end lands in the next block).
      // A refused edit is cancelled, so the browser's default never runs (see the `!intent` arm).
      const refuse = (detail: string): void => {
        e.preventDefault();
        bailed++;
        opts?.onSkip?.({ code: "unsupported-input", detail: `${detail}; the gesture was cancelled` });
      };
      if (enterKey !== undefined && gate.composing()) {
        refuse(`beforeinput inputType "${e.inputType}" is not modelled by this surface`);
        return;
      }
      const doc = ctx.getDoc();
      // THE VALVE (valve.ts's chooseRange): getTargetRanges() is the primary
      // source -- it's the browser's own account of what DOM span this edit
      // will affect, authoritative for non-collapsed selections, word-deletes,
      // line-deletes, anything. jsdom's InputEvent has no getTargetRanges
      // method at all (hence the typeof guard, not just an empty-array return
      // value), so jsdom-driven tests always fall through to the getSelection
      // fallback below -- that's expected, not a gap: the real getTargetRanges
      // plumbing is proven against a real browser in the e2e suite.
      // After a flush the target ranges name DOM the flush's reconcile may have replaced, so
      // the live selection (which the flush wrote) is the span: counted as `flushedEnters`,
      // not as a fallback, since the browser did not fail to give ranges.
      const targetRanges: readonly StaticRangeLike[] =
        !flushed && typeof e.getTargetRanges === "function" ? e.getTargetRanges() : [];
      const selRange = readSelectionRange();
      let { range, source } = chooseRange(targetRanges, selRange);
      const place = (r: StaticRangeLike | null): { lo: number; hi: number } | null => {
        if (r === null) return null;
        try { return targetRangeToModel(r, doc, map); } catch { return null; }
      };
      // A target range naming a node no block holds (Firefox's on a group element, by child index)
      // gives way to the live selection, as when the browser gives none (Julian 2026-12-20). The
      // live selection is placed even there: Firefox's select-all is on the editor's own element.
      // So does one with an end in another binding's host (Julian 2026-12-21, 'WebKit figure
      // Backspace'): WebKit's Backspace after a figure starts at its caption's end, which this
      // binding reads as its own caret, so the delete was empty and selected nothing.
      const readable = (n: Node): boolean => inBlock(map, n) && !isForeign(n);
      let placed = source === "fallback" || range === null || (readable(range.startContainer) && readable(range.endContainer)) ? place(range) : null;
      if (placed === null && source !== "fallback") {
        range = selRange;
        source = "fallback";
        placed = place(selRange);
      }
      if (source === "fallback" && !flushed) fallbacks++;
      else if (source === "multi-first") multiRange++;
      // Neither placed, the edit is refused, not left to the browser, whose edit the model would
      // never see (Julian 2026-12-20).
      if (placed === null || range === null) {
        refuse(`beforeinput inputType "${e.inputType}" names a range this surface cannot place in the document`);
        return;
      }
      let { lo, hi } = placed;
      // SELECTION WINS (Julian 2026-12-19): over a selection around an island, Chromium widens the
      // target range out to the nearest caret places, the end of the line before and the start of
      // the line after; with an island selected by a click, it reports a point at the end of the
      // line before (Julian 2026-12-20, 'Replace the figure'). When all that lies between the range
      // and the live selection is line breaks, the selection is the span; a range apart from it by
      // text (a smart delete's space) is used as given.
      if (source !== "fallback" && selRange !== null) {
        const own = place(selRange);
        const breaksOnly = (a: number, b: number): boolean => {
          for (let o = a; o < b; o++) if (kindAt(doc, o) !== "marker") return false;
          return true;
        };
        if (own !== null && own.lo < own.hi && breaksOnly(Math.min(lo, own.lo), own.lo) && breaksOnly(own.hi, Math.max(hi, own.hi))) ({ lo, hi } = own);
      }

      // FALLBACK-ARM DEGRADATION: when the valve had to fall back to
      // getSelection() (no getTargetRanges() span), a collapsed selection maps
      // to lo === hi. planEdit's delete case treats hi-lo === 0 as "nothing
      // selected, no-op" (by design -- see input.ts), which would silently swallow
      // every Backspace/Delete on a browser (or jsdom) that reports no target
      // ranges -- mount had already preventDefault()'d the event (intent itself
      // is non-null), so nothing would happen at all. To honor at least a
      // single-char delete in this degraded case, synthesize a directional
      // 1-char span around the collapsed offset -- exactly the character
      // a caret+direction model would delete -- guarded at the doc
      // boundary so a boundary Backspace/Delete still degrades to a genuine
      // no-op (not a lost keystroke) instead of going out of range. This ONLY
      // applies on the fallback arm: when getTargetRanges() gives a real range
      // (source "target"), it's used as-is -- the browser's own span, including
      // non-collapsed selections and word/line deletes, is authoritative and
      // must not be second-guessed here.
      // One exception: a browser range over nothing but a view's chrome holds nothing to delete
      // (Chromium's Delete at a summary's end runs up to the toggle after its text), so the delete
      // goes as with no range (Julian 2026-12-25, 'Delete as with no range').
      const domSpan = range.startContainer !== range.endContainer || range.startOffset !== range.endOffset;
      if ((source === "fallback" || domSpan) && lo === hi) {
        const isBackwardDelete =
          e.inputType === "deleteContentBackward" ||
          e.inputType === "deleteWordBackward" ||
          e.inputType === "deleteHardLineBackward" ||
          e.inputType === "deleteSoftLineBackward";
        const isForwardDelete =
          e.inputType === "deleteContentForward" ||
          e.inputType === "deleteWordForward" ||
          e.inputType === "deleteHardLineForward" ||
          e.inputType === "deleteSoftLineForward";
        const caret = lo; // the collapsed offset, before either endpoint is invented
        if (isBackwardDelete) {
          lo = lo - 1;
        } else if (isForwardDelete) {
          hi = hi + 1;
        }
        // ...but NEVER onto a position this host does not draw. The synthesized span is pure
        // model arithmetic (±1 in offset space), so a Backspace at the start of the first block
        // would reach offset 0, before the first marker, and delete that marker. A synthesized
        // endpoint must be addressable in this host's own OffsetMap; every ordinary cross-block
        // merge stays untouched (a neighbour's boundary offset lies at the end of the preceding
        // block's span), and an unaddressable one degrades to a genuine no-op.
        if (lo !== hi && !(renders(doc, lo) && renders(doc, hi))) { lo = caret; hi = caret; }
      }

      // Where this event's clipboard payload actually lives. For a paste the browser
      // puts plain text and rich HTML on `dataTransfer` and leaves `.data` null (Input Events Level 2);
      // for everything else `.data` is it. Reading it HERE keeps intentOf a pure
      // table (see its comment). `dataTransfer` is only readable during dispatch,
      // which is exactly where we are -- and the optional chaining is not
      // defensive dressing: jsdom's InputEvent has no such field at all, and a
      // clipboard carrying no requested flavour yields "".
      // What the beforeinput lacks, the paste event before it held (see `pendingPaste`).
      const pasteEvent = e.inputType === "insertFromPaste" || e.inputType === "insertFromPasteAsQuotation";
      const held = pasteEvent ? takePaste() : undefined;
      const payload = pasteEvent ? (e.dataTransfer?.getData("text/plain") || held?.text) ?? null : e.data;
      const htmlPayload = pasteEvent ? e.dataTransfer?.getData("text/html") || held?.html || undefined : undefined;

      // Whether the caret's block holds line breaks — what Enter means depends on it (a fence
      // takes a line where a paragraph takes a split). `blockInfo` reads the marker the caret
      // sits under; with no resolvable block there is nothing to hold a line break.
      const caretBlock = blockInfo(lo);
      const multiline = caretBlock !== null && schema.block(caretBlock.type)?.multiline === true;
      let intent = intentOf(inputType, payload, lo, hi, multiline);
      const pasting = e.inputType === "insertFromPaste" || e.inputType === "insertFromPasteAsQuotation";

      // The span this edit affects, pre-edit, with the selection's direction: what undo
      // restores, for a claimed Enter or paste and for the native edit alike. `lo`/`hi` may come from
      // `getTargetRanges()` or be synthesized +-1 on the fallback arm, so they need not be the
      // live Selection's span; the direction is still safe, because `selectionBackward()` is
      // true only for a non-collapsed live Selection, and the fallback arm synthesizes only
      // from a collapsed one.
      const selBefore: Sel = selectionBackward() ? { lo, hi, backward: true } : { lo, hi };

      // A paste asks the `paste` handlers, as Enter asks its commands: not for an empty clipboard.
      if (pasting) {
        const clipboard = { text: payload ?? "", html: htmlPayload ?? "" };
        const handlers = clipboard.text === "" && clipboard.html === ""
          ? [] : paste.map((handler): Command => (state) => handler(clipboard, state));
        if (handlers.length > 0 && claim(e, selBefore, handlers, "paste", selBefore, false)) return;
      }
      if (!intent) {
        // REFUSED, not declined. An inputType we cannot model is cancelled here,
        // so the browser's default never runs and the DOM cannot acquire content
        // the model does not have.
        //
        // This arm used to return WITHOUT preventDefault, on the reasoning that
        // letting the browser proceed was the gentler degradation. Measured, it is
        // the opposite: a real drag-drop into the editor produced 14 unauthored DOM
        // mutations and text present in the DOM and absent from the model, and
        // Shift+Enter (insertLineBreak) appended a "\n\n" the model never saw. Both
        // last exactly until the next reconcile discards them -- a failure that
        // looks like success, which is the one shape to forbid.
        //
        // Note this is reached only by events we could otherwise have handled:
        // composition and non-cancelable events return EARLIER (see the gate
        // above), so IME is untouched and nothing is preventDefault()'d that
        // cannot be.
        refuse(pasting
          ? `the clipboard held no text to paste, and no paste handler claimed it`
          : `beforeinput inputType "${e.inputType}" is not modelled by this surface`);
        return;
      }

      // Enter asks its keymaps: as `Enter` where it splits, and in a block declared multiline,
      // where intentOf made it a newline, as `Enter` or (insertLineBreak) `Shift-Enter`. What an
      // Enter there means beyond a newline (leaving the block, say) is a command's to decide;
      // unclaimed, the newline lands. Enter asks during a composition too, once the flush above
      // has brought the model level with the DOM and ended it (a declined flush refused the Enter
      // above). Typed text asks its `text:` keymap only outside a composition
      // (the DOM is then ahead of the model). No second signal follows a beforeinput, so a claim
      // leaves the next keystroke alone.
      const line = multiline && intent.kind === "replace" && intent.text === "\n" ? enterKey : undefined;
      const typed = asksText && e.inputType === "insertText" && e.data ? `text:${e.data}` : undefined;
      const asked = intent.kind === "split" ? "Enter" : line ?? typed;
      const shut = gate.composing() || (asked === typed && e.isComposing);
      const commands = asked === undefined || shut ? [] : boundTo(asked);
      if (asked !== undefined && commands.length > 0 && claim(e, selBefore, commands, asked, selBefore, false)) return;

      // A paste no handler claimed lands as its plain text, a newline making a block: of the
      // schema's text block under the caret block's parent when that parent (or the top level)
      // can hold one, else of the caret block's own type there -- three lines in a list item are
      // three items, since a list holds no paragraph.
      if (intent.kind === "paste") {
        const bi = blockInfo(lo);
        if (bi) {
          const parent = bi.parent === "root" ? undefined : bi.parent;
          const holds = schema.canContain(parent === undefined ? ROOT : infoForMarker(parent)?.type ?? "", schema.textBlock);
          intent = { ...intent, sibling: { type: holds ? schema.textBlock : bi.type, ...(parent === undefined ? {} : { parent }) } };
        }
      }

      // Coalescing burst policy (§C.1): CONTINUE the current undo group iff
      // this edit is a pure insert (a "replace" that deletes nothing) or a
      // collapsed backward delete, in the SAME block, with the caret picking
      // up exactly where the last edit in this burst left it. The
      // caret-adjacency check differs by kind, since an insert and a backward
      // delete relate to `lastCaretAfter` in opposite ways:
      //  - pure insert: the insert STARTS at the last caret, so lo ===
      //    lastCaretAfter.
      //  - collapsed backward delete: its target range is [caret-1, caret) --
      //    it ENDS at the last caret, so hi === lastCaretAfter (after it, the
      //    caret rests at lo, which is exactly the NEXT backspace's hi). Using
      //    lo === lastCaretAfter here (the insert check) can never hold for a
      //    backward delete, since its lo is always caret-1, never caret --
      //    that was the bug: consecutive backspaces never coalesced.
      // A caret move, even to a spot that happens to look adjacent, breaks the
      // burst since it wouldn't satisfy the relevant equality unless it truly
      // is the last caret. A range op (hi>lo replace/delete), a split, a
      // different block, or no prior burst at all all fall through to
      // starting a fresh group.
      const curBlock = blockKeyOf(range.startContainer);
      const isPureInsert = intent.kind === "replace" && hi === lo;
      const isCollapsedBackDelete = intent.kind === "delete" && e.inputType === "deleteContentBackward" && hi - lo <= 1;
      const caretAdjacent = isPureInsert ? lo === lastCaretAfter : isCollapsedBackDelete ? hi === lastCaretAfter : false;
      // Cross-binding guard: `lastGroup`/`lastBlock`/
      // `lastCaretAfter` are per-binding and are NOT reset when focus leaves this
      // binding, so on their own they can report `continues` even after another
      // cell committed in between -- reusing `lastGroup` there would splice a
      // NON-CONTIGUOUS run onto an undoGroup already used earlier, violating
      // history.ts's unitId-uniqueness INVARIANT (undoing the later run would
      // mark the earlier one undone too) AND mutating a shared-tail unit this
      // binding doesn't own. Continue the burst ONLY when the shared undoStack
      // tail was pushed by THIS binding. For a table-less (single-binding) doc
      // the tail is always this binding's whenever `continues` would otherwise
      // hold, so this is byte-identical to the pre-fix flat path.
      const tailOwnedByMe = undoStack.length > 0 && undoStack[undoStack.length - 1]!.owner === selfWriter;
      const continues = lastGroup !== null && curBlock !== null && curBlock === lastBlock && caretAdjacent && tailOwnedByMe;
      const group = continues ? lastGroup! : `group-${groupSeq++}`;

      e.preventDefault();
      // A delete of exactly one block's marker joins that block's text onto the block before it.
      // It is refused where the schema says either block holds no text: the block before would
      // take text it cannot hold, and the block deleted would orphan what it holds.
      const textless = (bi: BlockInfo | null): boolean => bi !== null && schema.block(bi.type)?.text === false;
      if (intent.kind === "delete" && hi - lo === 1 && blockInfo(hi)?.off === lo && (textless(blockInfo(lo)) || textless(blockInfo(hi)))) {
        bailed++;
        return;
      }
      // An island owns its line (input.ts): a Backspace or Delete of the one marker between an
      // island and content joins nothing. Toward the island it selects it; away from it, the caret
      // crosses the marker.
      if (intent.kind === "delete" && hi - lo === 1 && keptMarker(doc, lo, hi)?.at === lo) {
        const backward = e.inputType.endsWith("Backward");
        const into = backward ? lo - 1 : hi;
        if (kindAt(doc, into) !== "island") writeCaret(backward ? lo : hi);
        else {
          renderedIsland(positionIdAt(doc, into))?.focus({ preventScroll: true });
          writeSelection({ lo: into, hi: into + 1 });
        }
        return;
      }
      const plan = planEdit(doc, alloc, intent, group, schema);
      if (!plan) {
        // NO PLAN -- and the gesture is REFUSED, whatever it was. Treating this as a "genuine
        // no-op" where the browser default stays uncontrolled is half true in a way that costs
        // data: the contenteditable is no longer managed in this failure mode.
        //
        // A declined INSERT is not a no-op: the browser writes raw text into the contenteditable,
        // the author sees it, no transaction records it, and saving files nothing. Measured on
        // the live surface: DOM `- dwqdqwZZmarker`, document unchanged, txn count unchanged -- ZERO
        // transactions, not a wrong one.
        //
        // A declined DELETE is not a no-op either, and this is the subtler half: it cannot
        // manufacture CONTENT but it destroys STRUCTURE. Left to the browser, a Backspace over a
        // full-document selection removes the <p> ELEMENT, leaving a bare contenteditable host
        // with no block the model owns -- the reported zero-block state. It never went through
        // `commit`, which is exactly why the txn loop's own repair (which hooks `commit`) never
        // saw it. A commit-routed delete that empties the doc IS repaired; this path is how the
        // browser gets there without one (packages/editor/src/empty-document.test.ts).
        //
        // The rule: the editor derives from the model, so the DOM is a PROJECTION and
        // never an author. Refusing a genuine boundary no-op costs nothing -- the browser default
        // would have done nothing there too.
        return;
      }
      // Re-entrancy guard: this NATIVE gesture's whole
      // commit -> syncDom (render + drainCommits) -> writeCaret -> pushUndo tail
      // runs inside `loop.runExclusive`, exactly like every API-initiated
      // MountHandle entry point below (dispatch/undo/redo/run/...) --
      // see that object's own doc comment. Without this, `committing` would be
      // false while `syncDom`'s `drainCommits()` fires this commit's `onCommit`
      // listeners, so a listener that synchronously calls `handle.dispatch(...)`
      // would nest a SECOND commit->history->render loop inside this one
      // instead of queuing behind it -- corrupting the relative order of
      // History.log vs. this binding's own `undoStack` (the listener's push
      // would land BEFORE this gesture's own `pushUndo` below, since that call
      // is queued and only drained once THIS closure returns).
      loop.runExclusive(() => {
      ctx.commit(plan.txn, "edit");

      // Pending-format consumption: a pure insert (this edit
      // added text and deleted nothing -- hi===lo, and the insert actually grew
      // the doc) while a pending mark is armed applies that mark over EXACTLY
      // the just-inserted run [lo, plan.caretAfter), as a SECOND transaction in
      // the SAME undoGroup (`group`) as the insert -- one undo unit removes
      // both the text and its marks together. Anchors are computed against the
      // POST-insert `doc` (the authoritative doc after the commit above), which
      // is correct: the marks must bind to the run that now exists, not the
      // pre-insert doc.
      // A non-insert edit (delete, split, a real range replace) while pending
      // is active ends the pending intent instead -- it was never "typing a
      // char right after the toggle", so nothing should silently inherit it.
      // Defensive: the insert must additionally land exactly at
      // `pendingExpectedCaret` -- the armed caret (or, mid-burst, wherever the
      // burst's own last insert advanced it to). In a real browser a caret
      // move away from that spot always fires selectionchange BEFORE the next
      // edit reaches here, which clearPending()s pending on its own; this
      // guard makes that guarantee explicit rather than relying on
      // selectionchange timing, so a pending toggle can never be applied to a
      // run at the wrong offset. A pending-active insert that fails this check
      // falls into the else-if below, which ends the pending intent instead.
      if (pendingMarks !== null && intent.kind === "replace" && hi === lo && plan.caretAfter > lo && lo === pendingExpectedCaret) {
        const meta = { origin: "user", peer: alloc.peer, undoGroup: group };
        const postInsert = ctx.getDoc();
        const ops = [];
        // Where the typed text starts: after the block typing beside an island opens (input.ts).
        const from = plan.caretAfter - intent.text.length;
        // Only what the typed run lacks: a mark it already inherited is not written again. A plain
        // mark it inherited that is not armed comes off it.
        for (const mark of pendingMarks) {
          if (!rangeFullyMarked(postInsert, from, plan.caretAfter, mark)) ops.push(addMark(postInsert, from, plan.caretAfter, mark, alloc.alloc(1)[0]!, true, undefined, schema));
        }
        for (const [mark, def] of Object.entries(schema.data.marks)) {
          if (def.value === undefined && !pendingMarks.has(mark) && attributesAt(postInsert, from)[mark] === true) ops.push(removeMark(postInsert, from, plan.caretAfter, mark, alloc.alloc(1)[0]!, undefined, schema));
        }
        if (ops.length > 0) {
          ctx.commit({ ops, meta }, "edit");
        }
        // Pending persists across the rest of this burst: the caret it expects moves to where THIS
        // insert left it, BEFORE writeCaret runs below -- see the ORDERING note on onSelectionChange.
        pendingExpectedCaret = Math.max(0, Math.min(plan.caretAfter, positionCount(ctx.getDoc())));
      } else if (pendingMarks !== null) {
        // This edit -- insert or not -- is not "the burst this pending intent
        // belongs to" continuing, so the intent is over either way.
        clearPending();
      }

      syncDom();
      // plan.caretAfter is already an AFTER-doc offset (planEdit computes it
      // against the post-transaction position space -- e.g. caret + inserted
      // length for insertText/split). Nothing mutates `doc` between the commit
      // above and here (this loop is fully synchronous), so ctx.getDoc()/`map`
      // are already the after-doc/after-map: no anchor round-trip is needed,
      // just resolve the offset directly. (An anchor-based scheme to keep the
      // caret durable across a re-project from another source is unnecessary
      // for this synchronous loop and is deferred to a later slice once
      // async/concurrent editing is in play.)
      const clamped = Math.max(0, Math.min(plan.caretAfter, positionCount(ctx.getDoc())));
      const caret = writeCaret(clamped);

      // View-side selection snapshot: mirror History's undo unit here,
      // in the view -- the engine's Doc/Transaction/History carry no caret
      // field at all (Doc-purity). Every commit, continuing or not, starts a
      // fresh redo horizon, same as History.commit() unconditionally clearing
      // `redoable`.
      const selAfter: Sel = { lo: clamped, hi: clamped };
      if (continues && undoStack.length > 0) {
        // A continuing burst is contiguous to THIS binding (same lastGroup/
        // lastBlock, both per-binding), so the tail unit it updates was pushed
        // by this same binding -- its owner is already correct, only selAfter
        // grows.
        undoStack[undoStack.length - 1]!.selAfter = selAfter;
      } else {
        // pushUndo tags this binding as owner and evicts tail-only, mirroring
        // history.ts's own bounded evict.
        pushUndo({ group, selBefore, selAfter });
      }
      redoStack = [];

      // Enter and paste are always their own undo step: typing after one starts a new one.
      if (intent.kind === "split" || intent.kind === "paste") resetBurst();
      else {
        lastGroup = group;
        lastCaretAfter = clamped;
        lastBlock = blockKeyOf(caret.node); // the point writeCaret resolved: same offset, doc and map
      }
      });
    };

    // Walks `el`'s DOM subtree collecting the LIVE leaf nodes at the exact granularity
    // render.ts's captureInline records into entry.inlines: a Text node is a leaf; a
    // registered island shell (`data-z-island`) or an inline object's element is a leaf too, NEVER descended into (its
    // rendered interior belongs to the island, not this block's own text -- same rule
    // block-text.ts's blockTextOf follows); a registered NESTED BLOCK element stops the walk
    // (its content belongs to a different entry); anything else (a mark wrapper like
    // <strong>/<em>/<a>) is transparent and gets descended into. This is deliberately a walk
    // over the LIVE DOM, not a read of `entry.inlines` -- it exists to be compared AGAINST
    // `entry.inlines`, see mapIsStaleFor below.
    const liveInlineLeaves = (el: HTMLElement): Node[] => {
      const out: Node[] = [];
      const walk = (node: Node): void => {
        if (viewOwned.has(node) || (node !== el && node instanceof HTMLElement && map.blocks.has(node))) return; // a view's own node, or a nested child block
        if ((node instanceof HTMLElement && node.hasAttribute("data-z-island")) || inlineObjectElements.has(node)) { out.push(node); return; } // opaque leaf
        if (node.nodeType === Node.TEXT_NODE) { out.push(node); return; }
        for (const child of kidsOf(node)) walk(child);
      };
      walk(el);
      return out;
    };

    // TRUE when `entry`'s recorded inline nodes no longer describe `el`'s LIVE DOM structure.
    // CRITICAL: Gboard routinely SPLITS a text node mid-composition --
    // the recorded node shrinks in place and a NEW sibling Text node appears next to it, a
    // mutation the MutationObserver sees (composedMutations) but that never goes through
    // render.ts's reconcile, so `entry.inlines` still names only the ORIGINAL (now-shrunk)
    // node. `blockTextOf(entry)` then reads back SHORT against a model that hasn't changed,
    // the inverter mistakes the gap for a deletion, and commits it -- silent data loss with no
    // counter, no throw (see the "SPLITS the block's recorded text node" gate in
    // mount.composition.test.ts for the reproduction).
    //
    // NOT `blockTextOf(entry) !== el.textContent`, the cheap first idea. Precisely: for an island WITH a view (render.ts
    // records its shell element with `len: 1`, "ONE opaque inline position"), that shell's DOM
    // textContent is the concatenation of everything rendered inside it (a table's cells, say),
    // which `blockTextOf`'s single `OBJECT_REPLACEMENT` placeholder never includes -- so the two
    // sides would never agree for any block holding an island with a view, staleness or not, and
    // this predicate would decline every such composition unconditionally. (An island with NO
    // view renders as a literal `"￼"` Text node via render.ts's generic placeholder path, so for
    // THAT case the naive comparison happens to read identically on both sides and would not
    // misfire; mount.composition.test.ts's crossed gate uses a view-less island for exactly this reason, so it alone
    // would not have caught this.) The with-a-view case is what an island-with-a-view composition
    // gate below exists to prove this predicate handles correctly, where the naive one would not.
    // This instead walks the SAME shape `entry.inlines` was built from (`liveInlineLeaves`, above)
    // and compares that walk's result, by NODE IDENTITY and ORDER, against what's recorded -- an
    // island shell is ONE leaf on both sides regardless of what the view's render() put inside it.
    //
    // HONEST LIMITS, stated rather than overclaimed: this detects an ADDED or REMOVED leaf
    // node -- exactly Gboard's node-split (shrink + new sibling). It does NOT detect a
    // browser reusing/repurposing an EXISTING recorded node's identity for materially
    // different content without adding or removing any node: render.ts's own construction
    // gives no signal to distinguish that from an ordinary in-place textContent edit (which
    // `blockTextOf` already reads correctly), so that case is not attempted here and is not
    // claimed to be covered.
    //
    // A SECOND, NARROWER gap in the same family: this predicate compares node
    // IDENTITY and COUNT, never `len`. `blockTextOf` reads each recorded node's LIVE
    // `textContent` (correct, and how the inverter reads the composed text at all), but
    // `domPointToOffset` (selection.ts) -- the ONE caret reader, used both for
    // `onCompositionEnd`'s own `caretOffset` and for restoring a caret on undo/redo -- sums
    // the RECORDED `entry.inlines[].len` whenever a caret is addressed to the BLOCK ELEMENT
    // itself rather than to a text node directly (the `node === el` branch's own-inline-sum
    // loop, and the mark-wrapper/fallback branches' identical `acc += inl.len` pattern).
    // `len` is exactly what the map's staleness (or lack of it) can't speak to: EVERY
    // composition makes the live text longer (or shorter) than the `len` recorded at the
    // last render BY CONSTRUCTION -- that gap between recorded and live length is the thing
    // the inverter exists to reconcile, not a symptom of staleness. So when the caret is
    // addressed to the block element (not the text node) after an IN-PLACE text change with
    // NO node added or removed -- e.g. composing "Say helo" -> "Say hello" with the caret
    // read as `(blockEl, 1)`, "after this one child node", rather than `(textNode, 9)` --
    // `mapIsStaleFor` correctly reports NOT stale (the node set is unchanged, so it should:
    // the composed TEXT is real and belongs in the model), the inverter commits the correct
    // model text, but the caret offset `domPointToOffset` computes for that same DOM point
    // sums the OLD recorded `len` (8, "helo") instead of the new live length (9, "hello") --
    // landing the caret one position short of where the composed text actually ends
    // (absolute 9 instead of 10 for this example), and because `commitOps`'s derived
    // `selBefore` is built from that same wrong `caretAfter` (see commitOps's own comment),
    // the pre-composition caret undo restores to is ALSO wrong by the same delta. The TEXT
    // is unaffected; only the CARET (both the immediate post-composition one and the
    // derived undo target) is off.
    //
    // This predicate CANNOT catch it: a `len`-vs-live-length comparison is indistinguishable
    // from the normal, expected state of every in-flight composition (see the "would decline
    // every composition, disabling IME input entirely" reasoning below -- the exact same
    // argument, one level more specific). Closing it for real means changing
    // `domPointToOffset`'s block-element-addressed branch to resolve against LIVE text
    // rather than recorded `len` -- a shared selection seam every caller of that function
    // relies on, not something scoped to composition -- and is out of scope here.
    // No test is added for this: there is nothing this guard can gate, and a test asserting
    // the wrong caret would enshrine the defect rather than pin a fix.
    //
    // DO NOT "fix" this by extending the check above to compare `inline.len` against live
    // text length: `len` is the MODEL length recorded at the last render, and every
    // composition makes the live text longer than that by construction -- adding that
    // comparison here would make EVERY composition read as stale and decline, which disables
    // IME input entirely. This paragraph exists so that temptation is refused with the
    // reasoning attached, not just the conclusion.
    const mapIsStaleFor = (el: HTMLElement, entry: OffsetMapEntry): boolean => {
      const live = liveInlineLeaves(el);
      if (live.length !== entry.inlines.length) return true;
      for (let i = 0; i < live.length; i++) if (live[i] !== entry.inlines[i]!.node) return true;
      return false;
    };

    // THE DIVERGENCE ORACLE. See MountHandle.divergence's and DivergenceEntry's own
    // doc comments for the "why a capability, not an assertion" and "why a required
    // discriminant" reasoning; this is the implementation.
    //
    // Walks THIS binding's own OffsetMap (`map.blocks`, one entry per live block this host
    // renders) and, for each block, diffs `blockTextOf(entry)` (the DOM read, in model-offset
    // space -- block-text.ts) against `blockModelTextOf(ctx.getDoc(), entry.markerId)` (the
    // SAME model-offset space, read from the Doc directly). Never `Reading.blockSpan(...).text`
    // -- that omits islands entirely (see block-text.ts's header), which would make every
    // island-bearing block report a permanent false divergence.
    //
    // THE STALE-MAP INTERACTION. `mapIsStaleFor` exists
    // because the recorded node set can stop describing a block's LIVE DOM structure (Gboard's
    // mid-composition node split -- see mapIsStaleFor's own comment). When that's true,
    // `blockTextOf(entry)` reads the OLD node(s) and can come back short or wrong even though
    // nothing is actually wrong between the model and what the user is looking at -- the map is
    // stale, not necessarily the content. Diffing anyway would conflate two distinct questions
    // ("does the DOM disagree with the model" vs. "is our bookkeeping of the DOM current")
    // under one name.
    //
    // SKIPPING a stale block from the result entirely would fix the conflation but break
    // something else: it would make `divergence() === []` ambiguous between "every block agrees" and "some blocks were never
    // checked", exactly during the unbounded window (until the next reconcile -- see
    // onCompositionEnd's STALE-MAP GUARD comment) where a stale block's DOM genuinely CAN hold
    // uncommitted composed text. A silent skip is the same one-instrument-two-questions failure
    // wearing the opposite face. So a stale block is REPORTED, as `{ kind: "unchecked",
    // blockId, modelText }` -- distinct from a `"diverged"` entry, carrying only the side
    // (`modelText`) this function can honestly vouch for. `staleMapDeclines()` remains the
    // instrument for "how many times has this happened since mount" (cumulative history); this
    // is "is THIS block stale RIGHT NOW" (a live gauge) -- two different questions, two
    // distinct, visible answers, neither one hidden behind the other.
    const divergence = (): DivergenceEntry[] => {
      const out: DivergenceEntry[] = [];
      const doc = ctx.getDoc();
      for (const [el, entry] of map.blocks) {
        const modelText = blockModelTextOf(doc, entry.markerId);
        if (modelText === null) continue; // never seen, or a deleted marker -- no block to report.
        const blockId = el.getAttribute("data-z") ?? zid(entry.markerId);
        if (mapIsStaleFor(el, entry)) {
          out.push({ kind: "unchecked", blockId, modelText });
          continue;
        }
        const domText = blockTextOf(entry);
        if (domText !== modelText) {
          out.push({ kind: "diverged", blockId, domText, modelText });
        }
      }
      return out;
    };

    hostEl.addEventListener("paste", onPasteEvent);
    hostEl.addEventListener("mousedown", onMouseDown);
    hostEl.addEventListener("beforeinput", onInput as EventListener);
    // capture:true isn't needed -- hostEl IS the target for a Cmd+Z pressed
    // while focus is inside it (keydown bubbles), same as beforeinput above.
    hostEl.addEventListener("keydown", onKeyDown);
    // IME composition, root AND cell hosts alike: the gate is ONE mount-wide instance
    // (constructed below, after this factory function -- see `gate`'s own forward-decl
    // comment), so composing in any host toggles the SAME buffer/apply-now decision every
    // `applyExternal` call consults, root or nested. Named (not inline) so destroy's
    // removeEventListener below unregisters the SAME reference, same discipline as
    // onInput/onKeyDown.
    // Clears the mount-wide cross-block accumulator at the START of every
    // composing window -- but ONLY when one isn't already in progress.
    // `createCompositionGate`'s own `start()` is already idempotent (`composing = true`,
    // harmless to set twice); this mirrors that SAME "already composing" predicate for the
    // clear rather than inventing a second notion of it. Some IMEs fire `compositionstart`
    // TWICE inside one composition -- this repo already knows and tests for it
    // (composition.test.ts: "nested start() is idempotent"). An UNGUARDED clear here wiped
    // everything `dirtiedDuringComposition` had accumulated so far the moment that second
    // `compositionstart` arrived, reopening the cross-block stomp the accumulator closes through a
    // narrower door: measured, a duplicate compositionstart landing between two blocks'
    // mutations reproduced the identical silent stomp (crossBlockDeclines() staying 0).
    // `gate.composing()` is read BEFORE `gate.start()` runs (which would itself flip it to
    // true), so a genuinely NEW composition (composing() false) still clears normally.
    const onCompositionStart = (event: CompositionEvent): void => {
      if (isViewOwnedEvent(event.target)) return;
      if (!gate.composing()) dirtiedDuringComposition.clear();
      gate.start();
    };
    // The composed run must land in the MODEL too, as one
    // transaction/one undo unit, or it only ever exists as an uncommitted DOM mutation the
    // next reconcile would stomp.
    //
    // `event.data` is NOT an input to the edit -- it is a payload not to trust. Trusting it
    // as a pure insertion at the caret (`lo = caret - data.length`) is correct for desktop IME, which only ever composes
    // fresh text at the caret, but WRONG on Android/Gboard whenever the composition SPANS
    // text the model already holds (a recomposed word, an autocorrect swap, a mid-word
    // backspace) -- `data` is the browser's account of the WHOLE composed word while the
    // model still holds the pre-composition text, so inserting `data` at caret-minus-length
    // duplicates instead of replacing (measured: composing "helo" -> "hello" produced
    // " Say hellohelo", not " Say hello" -- see mount.composition.test.ts's "REPLACES existing
    // text" gate).
    //
    // Inverting the NET effect instead covers replacement, autocorrect, and mid-composition
    // backspace alike with the SAME read-back: diff the composing block's DOM text (via the
    // hardened caret/text reader, never a second walker) against the model's block text, and
    // commit whatever hunks that diff produces as ONE transaction. Order matters: this commit runs BEFORE gate.end() drains any buffered external txns, so a
    // queued remote insert whose offset falls PAST the composition point lands relative to the
    // POST-composition doc, not the pre-composition one.
    // Every `onCompositionEnd` exit routes through here, NOT just `gate.end()`
    // directly: `dirtiedDuringComposition` must ALSO be cleared after the decision is made,
    // not only guarded at `gate.start()`. A start-only clear leaks whenever a composing
    // window never cleanly ends (Android supplies exactly that input free of charge -- a
    // composition abandoned without a matching compositionend, or one this function declines
    // before ever reaching a real "end" of the SESSION the set was tracking); clearing here
    // too means the set is provably empty at the top of the NEXT `onCompositionEnd`
    // regardless of how the PREVIOUS one got there. This is also what dissolves the
    // "stray compositionend with no preceding start" case: such a call still reads whatever
    // was left over from the LAST real session, but it always LEAVES the set empty behind
    // it, so it can never poison a session after itself.
    const endComposition = (): void => {
      dirtiedDuringComposition = new Set();
      enterDeclines = new Set();
      gate.end();
    };
    const onCompositionEnd = (event: CompositionEvent): void => {
      if (isViewOwnedEvent(event.target)) return;
      const flush = flushComposition();
      if (flush !== true && !enterDeclines.has(flush)) countDecline(flush);
      endComposition();
    };
    // Commits the composed text, for compositionend and for an Enter that will split or take a
    // line while a composition is open (onInput), so it lands on a model that holds the text. True
    // when the model and the DOM now agree (committed, or nothing to commit); else why it
    // declined, and the model is still behind the DOM: the caller counts it (`countDecline`). It
    // never ends the composition: compositionend always does, the Enter only on true, so a
    // declined (and refused) Enter leaves the composition, and the evidence gathered for it, to
    // compositionend.
    const flushComposition = (): true | Decline => {
      // SYNCHRONOUS DRAIN, BEFORE THE COMMIT. reconcileHost() calls observer.takeRecords()
      // unconditionally (it drains and DISCARDS everything queued, not only its own records),
      // so any composition mutation still pending when our commit reconciles would be wiped
      // rather than counted. Draining here first is what makes the split correct WITHOUT
      // surgery on the drain itself -- that seam is what every existing counter test is
      // written against. gate.composing() is still true at this point (gate.end() runs below),
      // so every record this drains is composing-window traffic, not an escape.
      //
      // Captured into a local, not just summed inline: the SAME drained
      // records are ALSO the cross-block detection input below. observer.takeRecords()
      // drains AND DISCARDS its queue -- calling it a second time down there would see
      // nothing. One drain, two uses, so inspecting the records for cross-block evidence
      // can never change what `composedMutations` counts.
      const records = observer.takeRecords();
      composedMutations += records.length;
      if (records.some((m) => m.type === "childList")) drift++;

      // CROSS-BLOCK DETECTION. A composition whose mutations span MORE THAN ONE block must
      // decline -- commit nothing -- rather than diff the wrong region. Resolving the CARET's
      // own block (the narrower throw-based decline further below) never inspects whether the
      // composing window's mutations actually touched more than one block.
      //
      // Resolving only THIS drain's own records to blocks and checking for >1 is not enough:
      // that is blind once a microtask checkpoint runs
      // between two blocks' mutations -- exactly what a real keyboard produces (separate
      // tasks per DOM mutation, not one synchronous batch) -- because the observer callback
      // ITSELF drains-and-discards each batch as it arrives (composedMutations's own
      // comment above), so by the time THIS drain runs, an earlier block's mutation may
      // already be gone from the queue, drained by a PRIOR callback invocation. Union with
      // `dirtiedDuringComposition` (declared above `observer`, accumulated continuously by
      // the SAME callback for the WHOLE composing window, cleared only at `gate.start()`)
      // fixes that: no single drain has to see everything.
      //
      // Without detection, a genuine cross-block composition (a merge, a spanning autocorrect,
      // or any engine quirk that edits two blocks before compositionend) resolves the caret's
      // block fine, commits THAT block's diff, and lets `syncDom` silently stomp the OTHER
      // block's DOM edit back to whatever the model still said -- uncounted, unlogged,
      // invisible (measured: crossBlockDeclines() stayed 0, with and without a microtask
      // checkpoint between the two blocks' mutations). `mapIsStaleFor` does NOT
      // already catch this under a different name either -- checked, not assumed: the
      // resolved block's own node set is unchanged by a mutation that happened in a
      // DIFFERENT block, so it correctly (if uselessly, for this question) reports "not
      // stale".
      //
      // Resolve each record's `target`'s block KEY (`dataZKeyOf`, mount-level -- see its own
      // comment for why this is a string key rather than `findBlock`'s HTMLElement, and why
      // that doesn't need `map`) and union into the running accumulator. A record whose
      // target resolves to no key (a detached node, a node outside any block) is EXCLUDED,
      // not counted as "a second block" -- an unresolvable target is not cross-block
      // EVIDENCE, and treating it as one would flag every stray unresolvable mutation as a
      // false cross-block decline.
      for (const record of records) {
        const key = dataZKeyOf(record.target);
        if (key !== null) dirtiedDuringComposition.add(key);
      }
      if (dirtiedDuringComposition.size > 1) {
        // Declining means committing NOTHING at all -- not "the first block's diff,
        // hoping the rest reconciles". Both blocks' DOM edits are left exactly where the
        // browser wrote them, for the next reconcile to resolve against the (unchanged)
        // model -- the same harmless decline behaviour every other guard in this function
        // uses, not a partial commit.
        return "crossBlock";
      }

      const sel = readSelectionRange();
      // No `e`/`e.data` parameter at all -- "e.data is not an input to the
      // edit" is structural (nothing to read it from), not merely a convention nobody
      // reaches for by accident. Counted as `bailed`: "no resolvable
      // selection at compositionend" is exactly as much an unobserved decline as every other
      // `bailed++` site in this file -- it should not read as a silently-handled zero.
      if (sel === null) return "bailed";

      // Resolve the composing block via `findBlock` (selection.ts) -- the SAME DOM-node ->
      // block-element walk `domPointToOffset`/`targetRangeToModel` already use internally, not
      // a second, parallel walker. `findBlock` THROWS for a node that owns no block (rather
      // than returning null): caught here and routed to the SAME conservative decline
      // `entry === null` would have been in a nullable-return design.
      //
      // NOT subsumed by the cross-block detection above: that inspects the
      // MUTATION RECORDS' targets, this resolves the CARET's own position -- a genuinely
      // different question. The caret can resolve fine even when 2+ blocks were dirtied
      // (caught above, before this ever runs) or fail to resolve even when only ONE block's
      // mutation records exist (e.g. the caret itself ends up on a detached/foreign node).
      // Counted under the SAME `crossBlockDeclines` name deliberately: both conditions are
      // instances of "cannot safely diff a single well-defined block region", the thing this
      // counter exists to gate, even though the mutation-record detection is the one that
      // matches the counter's name literally.
      let resolved: { el: HTMLElement; entry: ReturnType<typeof findBlock>["entry"] } | null = null;
      try {
        resolved = findBlock(map, sel.startContainer);
      } catch {
        resolved = null;
      }
      if (resolved === null) return "crossBlock";
      const { el, entry } = resolved;

      // COMPANION GUARD. `dirtiedDuringComposition.size > 1` is
      // caught above; this catches the companion silent outcome the same code path can
      // still produce: EXACTLY ONE block was dirtied, but it is NOT the block the CARET
      // resolved to. That happens when the composing window's mutation landed somewhere
      // other than where the caret ended up (e.g. the browser moved the caret away from the
      // block it just edited, or the two readings simply disagree for any other reason) --
      // without this check, the code below would diff the CARET's block (unmutated, so
      // `blockTextOf(entry) === blockModelTextOf(...)`), `invertBlockText` would return
      // `null` (its documented "texts are equal, nothing to do" case), nothing would
      // commit, NO counter would move, and the block that WAS actually mutated gets stomped
      // by the next reconcile exactly like the >1 case -- just with
      // `dirtiedDuringComposition.size` reading 1 instead of 2, invisible to a reader
      // checking only for the multi-block symptom. `el.getAttribute("data-z")` is safe
      // unchecked: `el` is a block element `findBlock` resolved, and data-z is the SAME
      // invariant `dataZKeyOf` reads (every block-child element carries it).
      if (dirtiedDuringComposition.size === 1 && !dirtiedDuringComposition.has(el.getAttribute("data-z") ?? "")) return "crossBlock";

      // STALE-MAP GUARD (a data-loss regression without it). See mapIsStaleFor's
      // own comment for the predicate and its honest limits. Declining leaves the composed
      // text sitting in the DOM until the next reconcile overwrites it with whatever the
      // model still says -- the SAME harmless-decline behaviour the old e.data-trusting path
      // had for this exact input (it also failed to resolve a usable offset here). Committing
      // nothing beats diffing a map that no longer describes the live DOM: that diff reads a
      // real deletion out of a mutation that never happened, and syncDom then erases the
      // composed text from the DOM too, on top of losing it from the model.
      if (mapIsStaleFor(el, entry)) return "staleMap";

      // THE CARET COMES FROM domPointToOffset (selection.ts), never a second walker. It sums
      // the SAME entry.inlines[].len accounting blockTextOf (below) uses -- the same offset
      // space -- but is the HARDENED form: it also handles points addressed to a mark wrapper,
      // to the block element itself, and to a container block, none of which a naive same-
      // module walker resolves. A refusal at compositionend is NOT a safe decline: the composed
      // text never reaches the model while the DOM keeps it until the next reconcile wipes it
      // -- visible lost typing, in exactly Gboard's habitat (it ends compositions at word
      // boundaries, and word boundaries are where marks live). It returns an ABSOLUTE model
      // offset (it already adds the block's own start) -- never add contentStart to it again.
      let caretOffset: number;
      try {
        caretOffset = domPointToOffset(ctx.getDoc(), map, sel.startContainer, sel.startOffset);
      } catch {
        return "bailed";
      }

      const domText = blockTextOf(entry);
      // MODEL SIDE IN MODEL OFFSET SPACE -- never `Reading.blockSpan(...).text`, which omits
      // islands entirely and would shift every hunk offset by the number of preceding islands
      // (see block-text.ts's own header comment). `span.contentStart` IS still the right value
      // to splice against -- only its `.text` field is the wrong space.
      const span = readingFor(ctx.getDoc()).blockSpan(entry.markerId);
      const modelText = span === null ? null : blockModelTextOf(ctx.getDoc(), entry.markerId);

      if (span === null || modelText === null) {
        // No resolvable block content -- refuse rather than guess. A guessed offset is the
        // caret-teleport failure.
        return "bailed";
      }
      const ops = invertBlockText(ctx.getDoc(), alloc, span.contentStart, modelText, domText);
      if (ops !== null) {
        // ONE transaction for the whole net effect, however many hunks: one undo unit, one
        // authorship stamp. Once the model text equals the DOM text, the DOM caret's offset
        // within the block IS a model offset -- no hunk arithmetic needed at this point.
        loop.runExclusive(() => { commitOps(ops, caretOffset); });
      }
      // ops === null means modelText === domText already -- composition was a net no-op
      // (e.g. cancelled), nothing to commit.
      return true;
    };
    hostEl.addEventListener("compositionstart", onCompositionStart);
    hostEl.addEventListener("compositionend", onCompositionEnd);
    // selectionchange is a document-level event (Selection is global, not
    // scoped to hostEl) -- fires for every caret/selection move anywhere,
    // including outside hostEl entirely; onSelectionChange's own
    // pendingMarks===null short-circuit makes that harmless (a no-op check)
    // rather than something that needs filtering here.
    selectionHandlers.add(onSelectionChange);

    return {
      host: hostEl,
      // Reconcile-only re-sync of THIS host against the current outer doc, with
      // no cross-binding/notify side effects -- the primitive the mount-level
      // cell-layer refresh and a sibling's onCommitted call to keep every live
      // host consistent after any commit (see reconcileHost's doc comment).
      update: reconcileHost,
      /**
       * Put back elements the BROWSER removed without asking, and return the caret to the block it
       * took. The keys are the `data-z` of what was removed, read off the MutationRecords.
       *
       * `reconcileHost` alone restores the elements, and that is enough to keep the editor alive —
       * but not enough to keep it USABLE. Measured: after a bare re-render the caret is left on
       * the host rather than in a block, and the next keystrokes commit transactions whose text
       * lands nowhere a reader can see. The document read back `"#·"` while the person typed a
       * sentence. So the caret is restored HERE, from the model, rather than guessed.
       *
       * A key whose marker the model no longer holds is skipped rather than forced: the browser
       * may have removed an element for a block a peer legitimately deleted, and inventing a
       * caret inside a dead block would be a second wrong.
       */
      /**
       * Does the model still hold the block this `data-z` names?
       *
       * THE ONLY QUESTION THE BACKSTOP MAY ASK. "An owned element was removed" is NOT the test:
       * blocks are legitimately removed all the time — by an undo, by a peer's transaction, by a
       * migration that replaces them — and a repair that fires on those FIGHTS the model instead
       * of defending it. Measured: reading-migration.test.ts replaces eight blocks, the backstop
       * resurrected them, the reconcile removed them again, and the two took turns until the
       * event loop starved. A 0.7s gate stopped finishing at all.
       *
       * The invariant is one-directional, and this is where that shows: the DOM may not
       * CONTRADICT the model. A block the model has let go is not the DOM's to keep, and not this
       * function's to restore.
       */
      holdsBlock: (key: string): boolean => markerOfZid(key) !== null,
      repairRemoved: (removedKeys: readonly string[]): void => {
        reconcileHost();
        for (const key of removedKeys) {
          const info = markerOfZid(key);
          if (info === null) continue; // the model no longer holds it; nothing to return to
          hostEl.focus({ preventScroll: true });
          writeSelection({ lo: info.off + 1, hi: info.off + 1 }); // content start, as the guards read it
          return;
        }
      },
      touched: (): number => lastTouched,
      removed: (): number => lastRemoved,
      undo: () => doHistory("undo"),
      redo: () => doHistory("redo"),
      run,
      select: (s: NonNullable<Edit["selection"]>): boolean => {
        const r = selOf(s);
        if (r === null) return false;
        writeSelection(clampSel(r));
        keepArmedAt(clampSel(r));
        return true;
      },
      state: (): EditorState | null => { const r = resolveRange(); return r === null ? null : stateAt(r); },
      insertText,
      dispatch,
      // Materialise an implicit empty slot: committed and rendered like any edit, but
      // nobody did it, so it is not an undo step and leaves redo alone.
      seed: (op: Op): void => {
        ctx.commit(tx({ origin: "seed", peer: alloc.peer }, op), "dispatch");
        syncDom();
      },
      // A nested host may need to materialise an implicit empty slot during the
      // very gesture that is trying to focus it. Give mount a single way to put
      // both DOM focus and the model-offset selection onto the live binding
      // after that commit/reconcile cycle has completed.
      focusSelection: (sel: Sel): void => {
        hostEl.focus({ preventScroll: true });
        writeSelection(sel);
      },
      selectionOffsets,
      divergence,
      debugResolveDomPoint: (node: Node, offset: number): number => domPointToOffset(ctx.getDoc(), map, node, offset),
      debugSnapshotCaretAsAnchor: snapshotCaretAsAnchor,
      debugRestoreCaretFromAnchor: restoreCaretFromAnchor,
      debugWriteSelection: writeSelection,
      destroy: (): void => {
        hostEl.removeEventListener("beforeinput", onInput as EventListener);
        hostEl.removeEventListener("paste", onPasteEvent);
        hostEl.removeEventListener("mousedown", onMouseDown);
        hostEl.removeEventListener("keydown", onKeyDown);
        hostEl.removeEventListener("compositionstart", onCompositionStart);
        hostEl.removeEventListener("compositionend", onCompositionEnd);
        selectionHandlers.delete(onSelectionChange);
      },
    };
  };

  // The ONE authoritative doc+history mutation seam, shared by EVERY binding's commit (the
  // root's directly; a cell's after path-prefixing) -- now a thin delegation into
  // `loop.commit`/`loop.undoRedo` (txn-loop.ts owns doc/History/the apply+commit+queue
  // sequence). ONE doc, ONE history, ONE allocator: cell bindings own none.
  const applyTxn = (txn: Transaction, origin: CommitOrigin): void => loop.commit(txn, origin);
  // Whole-editor undo/redo of the shared history, shared verbatim by root + cell
  // bindings (undo/redo is session-wide, never per-host).
  const applyHistoryShared = (kind: "undo" | "redo"): boolean => loop.undoRedo(kind);

  // Live nested-host bindings (a table's cells), keyed by a canonical serialization of
  // the host's slot Path (`pathKey` below). Mount-owned; each entry is a SECOND
  // createBinding instance whose doc-view is one slot's doc and whose commit
  // path-prefixes onto the outer doc.
  type CellEntry = { binding: ReturnType<typeof createBinding>; prefix: Path; cleanup?: () => void };
  const cellBindings = new Map<string, CellEntry>();

  // A stable string key for a slot Path. For a single-step cell path [{islandId, slotId}]
  // this is `<islandZid>|<slotId>` = `<islandZid>|<rowZid>|<colZid>` -- byte-identical to
  // the `data-z-slot` value `ctx.slot` stamps (render.ts), so `debugCell(key)` keeps its
  // existing key contract without mount ever naming that attribute.
  const pathKey = (prefix: Path): string => prefix.map((s) => `${s.islandId.peer}:${s.islandId.counter}|${s.slotId}`).join("/");

  // The groups marked near the caret (groups.ts), marked again on every selection change, after
  // every root pass and when the root binding writes the selection. Only a grouped mount listens.
  // WebKit settles a selection when it is set: one set into a group the host's CSS skips lands at
  // the next drawn place, and stays there once the group is drawn. So a selection whose focus has
  // come to rest in a group that was not near is set again once it is (not mid-composition, which
  // a selection write would end); the write's own selectionchange finds the marks unchanged.
  let near: readonly HTMLElement[] = [];
  const markNearFocus = (): void => {
    const s = document.getSelection();
    const focus = s?.focusNode ?? null;
    const was = near;
    near = markNear(rootEl, focus, near);
    if (s === null || focus === null || s.anchorNode === null || gate.composing()) return;
    if (near.some((g) => g.contains(focus) && !was.includes(g))) s.setBaseAndExtent(s.anchorNode, s.anchorOffset, focus, s.focusOffset);
  };

  // The ROOT binding: pathPrefix [], doc-view = the outer doc, project via the
  // session projector against the current decorations, commit/applyHistory via
  // the shared seams above. onCommitted refreshes the cell layer so a ROOT edit
  // (or undo/redo) keeps every cell binding in sync with the new outer doc.
  const rootBinding = createBinding(rootEl, {
    getDoc: () => loop.getDoc(),
    // The ROOT tree only: a nested host (a table cell) projects its own slot doc, where the
    // consumer's body-text rule has no meaning -- `makeHostBinding` below deliberately keeps
    // the pure `project`.
    project: (d) => p.project(d, currentDecorations()),
    pathPrefix: [],
    commit: applyTxn,
    applyHistory: applyHistoryShared,
    takeHints: () => loop.takeHints(),
    onCommitted: () => refreshCellLayer(),
    ...(opts.groups === undefined ? {} : { groups: { size: opts.groups.size, drawn: markNearFocus } }),
  });
  if (opts.groups !== undefined) document.addEventListener("selectionchange", markNearFocus);

  // Firefox keeps the caret inside the focused editing host, and a click into an island slot
  // focuses the slot's own host, so no arrow key moved the caret out of a cell or a caption.
  // After a plain arrow in a slot that nothing claimed and that left the caret where it was -- or,
  // for Down and Up, only moved it along its line (Firefox's first press from mid-line goes to the
  // line's end or start) -- the caret goes to the next (Down, Right) or previous (Up, Left) drawn,
  // editable line outside that host: a text, or an empty line's caret-filler <br>; that line's
  // host is focused. The document-end and -start keys (Cmd+Down/Up, Ctrl+End/Home) that left it in
  // the slot write the document's end or start, as the root's own Cmd+Down does. Engines that move
  // the caret themselves never leave it in place, or on its line, at a slot's edge.
  const editingHost = (n: Node | null | undefined): HTMLElement | null => {
    const host = (n instanceof Element ? n : n?.parentElement)?.closest<HTMLElement>("[contenteditable]") ?? null;
    return host?.getAttribute("contenteditable") === "true" && rootEl.contains(host) ? host : null;
  };
  // The caret's line: the top of its box against the host's, so a scroll cannot fake one; null
  // where none is measured (some empty lines; jsdom's Range has no getBoundingClientRect at all).
  const caretLine = (s: Selection, host: HTMLElement): number | null => {
    const range = s.rangeCount === 0 ? null : s.getRangeAt(0);
    const box = typeof range?.getBoundingClientRect === "function" ? range.getBoundingClientRect() : null;
    return box === null || box.height === 0 ? null : box.top - host.getBoundingClientRect().top;
  };
  const onSlotArrow = (e: KeyboardEvent): void => {
    const vertical = e.key === "ArrowDown" || e.key === "ArrowUp";
    const forward = e.key === "ArrowDown" || e.key === "ArrowRight" || e.key === "End";
    const toEdge = (vertical && e.metaKey && !e.ctrlKey) || ((e.key === "Home" || e.key === "End") && e.ctrlKey && !e.metaKey);
    const plain = !e.metaKey && !e.ctrlKey && (vertical || e.key === "ArrowLeft" || e.key === "ArrowRight");
    if (!(toEdge || plain) || e.shiftKey || e.altKey || e.isComposing) return;
    const s = document.getSelection();
    const host = editingHost(s?.focusNode);
    if (s === null || host === null || host === rootEl || !s.isCollapsed) return;
    const [node, offset, line] = [s.focusNode, s.focusOffset, caretLine(s, host)];
    setTimeout(() => {
      if (e.defaultPrevented || !s.isCollapsed || !host.isConnected) return;
      if (toEdge) {
        const at = forward ? positionCount(loop.getDoc()) : 1; // 1: the first block's start, after its marker
        if (host.contains(s.focusNode)) rootBinding.focusSelection({ lo: at, hi: at });
        return;
      }
      const unmoved = s.focusNode === node && s.focusOffset === offset;
      const alongLine = vertical && host.contains(s.focusNode) && line !== null && caretLine(s, host) === line;
      if (!unmoved && !alongLine) return;
      const walker = document.createTreeWalker(rootEl, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
      const places: Node[] = [];
      while (walker.nextNode()) {
        const n = walker.currentNode;
        if (n instanceof Text || (n.nodeName === "BR" && n.parentElement?.textContent === "")) places.push(n);
      }
      const outside = places.filter((t) => !host.contains(t) && editingHost(t) !== null && (t.parentElement?.checkVisibility?.() ?? true));
      const next = forward
        ? outside.find((t) => host.compareDocumentPosition(t) & Node.DOCUMENT_POSITION_FOLLOWING)
        : outside.filter((t) => host.compareDocumentPosition(t) & Node.DOCUMENT_POSITION_PRECEDING).at(-1);
      if (next === undefined) return;
      editingHost(next)!.focus({ preventScroll: true });
      if (next instanceof Text) s.collapse(next, forward ? 0 : next.length);
      else s.collapse(next.parentNode, 0); // an empty line's caret-filler <br> is its only inline
    }, 0);
  };
  rootEl.addEventListener("keydown", onSlotArrow);

  // A double-click past a line's text puts the caret at the line's end (Julian 2026-12-21, 'Caret
  // at the line's end'). Chromium and WebKit select only what follows it: the line break, and in
  // WebKit a cell's or caption's selection runs out of the slot, and a closed details block's runs
  // across its hidden body ('WebKit details data loss'), so typing joined lines, was lost, or
  // deleted what could not be seen. A selection between two nodes that holds no drawn text and no
  // whole island goes to its start; a word, and anything else, are left alone.
  const onDoubleClickUp = (e: MouseEvent): void => {
    const s = document.getSelection();
    const range = e.detail !== 2 || s === null || s.rangeCount === 0 ? null : s.getRangeAt(0);
    if (range === null || range.startContainer === range.endContainer) return;
    for (const island of rootEl.querySelectorAll("[data-z-island]")) {
      if (range.intersectsNode(island) && !island.contains(range.startContainer) && !island.contains(range.endContainer)) return;
    }
    const texts = document.createTreeWalker(range.commonAncestorContainer, NodeFilter.SHOW_TEXT);
    for (let t = texts.nextNode() as Text | null; t !== null; t = texts.nextNode() as Text | null) {
      const own = t.data.slice(t === range.startContainer ? range.startOffset : 0, t === range.endContainer ? range.endOffset : t.length);
      if (range.intersectsNode(t) && own !== "" && (t.parentElement?.checkVisibility?.() ?? true)) return;
    }
    s!.collapseToStart();
  };
  rootEl.addEventListener("mouseup", onDoubleClickUp);

  // Constructs a nested-host binding on `host`, addressing the outer doc's slot at
  // `prefix` (`[{ islandId, slotId }]` for a region a top-level island declared). The
  // path-prefixing lives in THIS commit CLOSURE: each op the binding built
  // in the SLOT doc's own offset space gets its `path` prefixed here before the shared
  // apply+history runs, so the op lands in the outer doc's slot. getDoc reads the CURRENT
  // slot doc (docAtPath over the live outer doc) every call. A binding may be read after its
  // island left the doc (an undo begun inside a cell that undoes the island's own insertion
  // reconciles the cell before `ensureCells` runs); that is safe because a deleted island stays
  // in the store as a tombstone and still resolves, and a missing slot reads as an empty doc. project
  // uses the PURE `project` (never the root's session projector, whose cache follows the outer
  // doc's lineage), remembering the last slot doc and its tree: a cell whose doc did not change
  // projects to the same BlockNodes, so redraw leaves it untouched. Without that every update
  // redrew every block of every cell, taking each text node out and back (a caret in it dropped).
  // A projector per cell did the same and also skipped unchanged chunks of an edited cell, for
  // ~3.4 KB a cell in Chromium. applyHistory delegates to the whole-editor shared
  // history; onCommitted re-syncs the root shell + all cells.
  const makeHostBinding = (host: HTMLElement, prefix: Path): CellEntry => {
    let drawn: { doc: Doc; tree: ProjTree } | undefined;
    const binding = createBinding(host, {
      getDoc: () => docAtPath(loop.getDoc(), prefix),
      project: (d) => drawn?.doc === d ? drawn.tree : (drawn = { doc: d, tree: project(d, undefined, { schema }) }).tree,
      pathPrefix: prefix,
      commit: (txn, origin) => {
        const prefixed: Transaction = {
          meta: txn.meta,
          ops: txn.ops.map((op): Op => ({ ...op, path: [...prefix, ...(op.path ?? [])] })),
        };
        applyTxn(prefixed, origin);
      },
      applyHistory: applyHistoryShared,
      onCommitted: () => {
        rootBinding.update(); // re-sync the root shell (reuses the table verbatim)
        refreshCellLayer();
      },
    });
    // Compatibility for islands written before an editable slot was persisted. Projection
    // can paint an implicit empty text block, but that block has no model marker, so a DOM
    // range inside it cannot resolve. Materialise the slot on first interaction; subsequent
    // typing then follows the ordinary nested-host path. This is generic for any genuinely
    // empty editable island slot and stays lazy: merely opening a document writes nothing.
    const ensureEditableSlot = (event: Event): void => {
      const current = docAtPath(loop.getDoc(), prefix);
      if (positionCount(current) !== 0) return;
      // The native focus action for pointerdown runs after listeners return. If
      // we reconcile the empty slot during that listener and allow the default
      // action to continue, the browser can restore the selection it had before
      // the click instead of the caret written after the seed. Own this
      // one exceptional first gesture; ordinary clicks on a persisted caption
      // keep their native behaviour.
      if (event.type === "pointerdown") {
        const pointer = event as MouseEvent;
        if (typeof pointer.button === "number" && pointer.button !== 0) return;
        event.preventDefault();
      }
      const selection = { lo: 1, hi: 1 };
      binding.seed(spliceAt(current, 0, 0, [marker(alloc.alloc(1)[0]!, schema.textBlock)]));
      // Structural island rendering is allowed to replace a host. Resolve the
      // stable slot path again after the seed rather than assuming the binding
      // that received pointerdown is still the live one.
      const liveBinding = cellBindings.get(pathKey(prefix))?.binding ?? binding;
      liveBinding.focusSelection(selection);
    };
    host.addEventListener("pointerdown", ensureEditableSlot);
    host.addEventListener("focusin", ensureEditableSlot);
    return {
      binding,
      prefix,
      cleanup: () => {
        host.removeEventListener("pointerdown", ensureEditableSlot);
        host.removeEventListener("focusin", ensureEditableSlot);
      },
    };
  };

  // Every live nested editing host across all islands: for each top-level island run in the
  // outer doc, mount locates its element by the `data-z-island` key and reads the regions its
  // view declared with `ctx.slot` (`islandRegions`). A region outside that element is skipped.
  // Only top-level island runs are walked, matching the single-step slot prefixes these
  // bindings address; a nested island's regions are recorded but never read here. Empty for
  // an island-less doc, and for an island with no view.
  const enumerateHostBindings = (): { key: string; host: HTMLElement; prefix: Path }[] => {
    const out: { key: string; host: HTMLElement; prefix: Path }[] = [];
    for (const run of islandReadingOf(loop.getDoc()).topLevelIslands()) {
      const islandEl = rootEl.querySelector<HTMLElement>(`[data-z-island="${run.id.peer}:${run.id.counter}"]`);
      if (islandEl === null) continue;
      for (const { slotId, host } of islandRegions(islandEl)) {
        if (!islandEl.contains(host)) continue;
        const prefix: Path = [{ islandId: run.id, slotId }];
        out.push({ key: pathKey(prefix), host, prefix });
      }
    }
    return out;
  };

  // Nested-host-binding lifecycle: after any outer-doc change, ensure exactly one binding
  // per LIVE host. A view declares a region for a live slot (the table one per live
  // row x live col), so the enumerated set IS the live hosts -- CREATE a
  // binding on a host's first appearance, and DESTROY one whose host has left the tree (a
  // removed row/col, or the island itself). `cellHostEls` (used by isForeign routing) is
  // kept in lockstep here. For a plain (table-less) doc the enumeration is empty, so this
  // is a no-op and the flat path is untouched.
  const ensureCells = (): void => {
    const wanted = new Set<string>();
    for (const { key, host, prefix } of enumerateHostBindings()) {
      wanted.add(key);
      const existing = cellBindings.get(key);
      // A LIVE shell rebuild (e.g. dispatch(addColumn(...)) on an already-mounted
      // table) can hand back a slot key that PERSISTS across the rebuild but whose
      // DOM host does not -- captureInline builds a fresh host and detaches the old
      // one. If left alone, `cellBindings.has(key)` below would skip creation
      // (stale binding still keyed) while the cleanup loop then deletes it anyway
      // (its host is detached) -- net: the persisted key ends up with NO binding at
      // all. Detect that case here and REBIND: destroy the stale binding and fall
      // through to create a fresh one on the new host, same as first appearance.
      if (existing !== undefined && existing.binding.host !== host) {
        cellHostEls.delete(existing.binding.host);
        existing.cleanup?.();
        existing.binding.destroy();
        cellBindings.delete(key);
      }
      if (!cellBindings.has(key)) {
        cellBindings.set(key, makeHostBinding(host, prefix));
        cellHostEls.add(host);
      }
    }
    for (const [key, entry] of [...cellBindings]) {
      if (!wanted.has(key) || !rootEl.contains(entry.binding.host)) {
        cellHostEls.delete(entry.binding.host);
        entry.cleanup?.();
        entry.binding.destroy();
        cellBindings.delete(key);
      }
    }
  };

  // Reconcile the whole cell layer against the current outer doc: reconcile the
  // create/destroy set, then UPDATE (reconcile-only) every live cell so each
  // cell's `<td>` interior reflects the current slot doc. Called from a binding's
  // onCommitted after ANY commit.
  const refreshCellLayer = (): void => {
    ensureCells();
    for (const entry of cellBindings.values()) entry.binding.update();
  };

  // Transactions IN: integrate a peer's transaction(s) -- see the
  // MountHandle.applyExternal doc comment above for the full contract. `loop.applyExternal`
  // (txn-loop.ts) owns the actual doc-mutation + clock-advance semantics (no
  // History.commit, no onCommit queueing); mount supplies the DOM-shaped tail as callbacks
  // -- the caret anchor snapshot/restore (reads/writes the live DOM Selection) and the
  // render (rootBinding.update() + refreshCellLayer(), mirroring syncDom's own reconcile ->
  // cross-binding-refresh ordering, but WITHOUT syncDom's notify/drainCommits, driven
  // explicitly below instead). subscribe() fires (the UI must repaint) but onCommit
  // deliberately does NOT -- echoing a remote txn back onto that channel would loop it back
  // onto the wire.
  //
  // The `loop.runExclusive` wrap is HERE rather than at the MountHandle-level entry's own
  // call site, because this function is also the
  // composition gate's `applyNow` (composition.ts) -- reached from `gate.end()`
  // fired by the compositionend listener, a call path that never goes through the public
  // `applyExternal` wrapper below at all. Folding the guard in here means every actual
  // doc-mutating apply, on any path (immediate or gate-drained), goes through the exact
  // same re-entrancy guard exactly once.
  const applyExternalNow = (txn: Transaction | readonly Transaction[]): void => {
    loop.runExclusive(() => {
      const held = holdCaret();
      const applied = loop.applyExternal(txn, {
        snapshotCaret: () => (held === null ? rootBinding.debugSnapshotCaretAsAnchor() : null),
        afterApply: () => {
          rootBinding.update();
          refreshCellLayer();
        },
        restoreCaret: (snap, postDoc) => rootBinding.debugRestoreCaretFromAnchor(snap, postDoc),
      });
      restoreHeldCaret(held);
      if (applied) notify();
    });
  };
  // composition.ts owns the "buffer or apply now?" decision; mount owns the
  // applier (applyExternalNow above). Assigns the forward-declared `gate` (see its
  // own comment near escapes/bailed/fallbacks, above) now that applyExternalNow --
  // which needs rootBinding + refreshCellLayer -- actually exists.
  gate = createCompositionGate((txns) => applyExternalNow(txns));

  // Public applyExternal (MountHandle's contract, unchanged from the caller's view):
  // normalizes `txn` to a list, then either applies it as ONE batch right now (outside a
  // composition window -- preserves the single-reconcile-pass contract
  // mount.applyExternal.test.ts's bulk test pins: routing a multi-txn array through
  // `gate.enqueue` one-by-one would apply/reconcile/notify once PER txn instead of once
  // for the whole batch) or, if a composition window is open, enqueues each txn
  // individually into the gate's FIFO buffer -- which itself drains as ONE batch through
  // this same applyExternalNow at compositionend, so the single-reconcile contract holds
  // on that path too.
  const applyExternalPublic = (txn: Transaction | readonly Transaction[]): void => {
    const list = Array.isArray(txn) ? (txn as readonly Transaction[]) : [txn as Transaction];
    if (gate.composing()) {
      for (const t of list) gate.enqueue(t);
    } else {
      applyExternalNow(list);
    }
  };

  // CONDITIONAL RESTORE, for `refresh` below. A reconcile removes and re-appends a block's inline nodes
  // whenever its inline shape changes, which collapses any live Range anchored inside them, so
  // a restore is still needed when a reconcile genuinely moved the caret -- but writing on
  // EVERY call fires a spurious `selectionchange` that a host's presence publisher listens
  // to (POST, echo, repaint, write, POST). A fix that depends on two OTHER dampers (a host's
  // echo gate and its `json === lastSelection` guard) to avoid oscillating is the wrong shape.
  // Restore only when the reconcile actually disturbed the selection. Direction is part of
  // "disturbed": identical lo/hi with a flipped backward flag is a different selection, and
  // comparing offsets alone would skip a restore that was needed.
  //
  // Through the binding whose offsets `snap` is in: the root, or the cell holding the caret
  // (holdCaret / restoreHeldCaret), whose host is focused first when `focus` (it had focus), as
  // undo's restoreSel does. Restored through the root, a caret in a cell landed outside the table.
  const restoreCaretIfDisturbed = (
    binding: ReturnType<typeof createBinding>,
    snap: { lo: Anchor; hi: Anchor; backward?: boolean },
    docAfter: Doc,
    focus: boolean,
  ): void => {
    try {
      const want = { lo: resolveAnchor(docAfter, snap.lo), hi: resolveAnchor(docAfter, snap.hi) };
      const live = binding.selectionOffsets();
      const intact = live !== null
        && live.from === want.lo && live.to === want.hi
        && (live.backward === true) === (snap.backward === true);
      if (intact) return;
      if (focus) binding.host.focus({ preventScroll: true });
      binding.debugRestoreCaretFromAnchor(snap, docAfter);
    } catch (e) {
      opts?.onSkip?.({
        code: "hook-threw",
        detail: `restoreCaret: ${e instanceof Error ? e.message : String(e)}`,
      });
    }
  };

  // Initial cell bindings for the table(s) the root binding just rendered.
  // BEFORE observer.observe so the cell bindings' first reconcile (which merely
  // reconciles the interior render.ts already built into each `<td>`) is not
  // observed and miscounted as an escape -- exactly why the root binding is
  // constructed before observe as well.
  ensureCells();

  // Find the binding that owns the current DOM selection. A cell host is contained by the
  // root host, so cells must be tested first. The Selection is authoritative; activeElement is
  // only a fallback for an empty Selection (for example immediately after programmatic focus).
  const activeBinding = (): { binding: ReturnType<typeof createBinding>; prefix: Path } => {
    const selection = rootEl.ownerDocument.defaultView?.getSelection() ?? null;
    const node = selection?.anchorNode ?? rootEl.ownerDocument.activeElement;
    if (node !== null) {
      for (const entry of cellBindings.values()) {
        if (entry.binding.host === node || entry.binding.host.contains(node)) {
          return { binding: entry.binding, prefix: entry.prefix };
        }
      }
    }
    return { binding: rootBinding, prefix: [] };
  };

  // The binding at `prefix`: the root's at [], else a cell's, found again by path (a cell drawn
  // afresh has a new one); undefined when the cell is gone.
  const bindingAt = (prefix: Path) => prefix.length === 0 ? rootBinding : cellBindings.get(pathKey(prefix))?.binding;
  // A caret in a cell (with `orRoot`, in the root too), held across a change made through another
  // host: its host's path, an anchor snapshot in that host's own offsets, and whether the host had
  // focus (a peer's change must not take it from elsewhere). Null when the caret is in no such host.
  const holdCaret = (orRoot = false): { prefix: Path; snap: { lo: Anchor; hi: Anchor; backward?: boolean }; focused: boolean } | null => {
    const { binding, prefix } = activeBinding();
    const snap = prefix.length === 0 && !orRoot ? null : binding.debugSnapshotCaretAsAnchor();
    return snap === null ? null : { prefix, snap, focused: binding.host.contains(rootEl.ownerDocument.activeElement) };
  };
  // A root change that redraws the table takes every cell out of the document for a moment, kept or
  // drawn afresh, and the browser drops a caret inside one. Put it back through its host's binding;
  // nothing when the cell is gone.
  const restoreHeldCaret = (held: ReturnType<typeof holdCaret>): void => {
    if (held === null) return;
    const host = bindingAt(held.prefix);
    if (host !== undefined) restoreCaretIfDisturbed(host, held.snap, docAtPath(loop.getDoc(), held.prefix), held.focused);
  };
  // The owner of an undo step for a change made through one host with the caret in another: undo and
  // redo put the caret back through that host, found again by path (undoing the change redraws a
  // cell), from the held anchors, which follow its text through the change and its undo; the step's
  // own offsets, the committing host's, are not used. When the cell is gone (its row removed, or the
  // table), the caret goes just after the table, in the root, clamped to the doc's end (a deleted
  // table's offset is where it was).
  const heldCaretOwner = (held: NonNullable<ReturnType<typeof holdCaret>>): SelWriter => {
    const cell = () => bindingAt(held.prefix);
    return {
      get host() { return cell()?.host ?? rootBinding.host; },
      writeSelection: () => {
        const live = cell();
        if (live !== undefined) {
          live.host.focus({ preventScroll: true });
          live.debugRestoreCaretFromAnchor(held.snap, docAtPath(loop.getDoc(), held.prefix));
          return;
        }
        const doc = loop.getDoc();
        const at = offsetOf(doc, held.prefix[0]!.islandId);
        if (at === null) return;
        const after = Math.min(at + 1, positionCount(doc));
        rootBinding.focusSelection({ lo: after, hi: after });
      },
    };
  };
  // A change through `target` (the root's binding or a cell's) with the caret in another host: that
  // host keeps the caret, through the change, its undo and its redo, and `target` writes none;
  // with a named selection, only undo returns the caret to that host.
  const dispatchKeepingCaret = (target: ReturnType<typeof createBinding>, op: Op | readonly Op[], opts?: { select?: Sel }): void => {
    const held = holdCaret(true);
    if (held === null || bindingAt(held.prefix) === target) return target.dispatch(op, opts);
    const focused = rootEl.ownerDocument.activeElement;
    const owner = heldCaretOwner(held);
    // The caller names where the caret goes: there; undo puts it back in its host.
    if (opts?.select !== undefined) return target.dispatch(op, { select: opts.select, caretFrom: owner });
    target.dispatch(op, { caretIn: owner });
    const host = bindingAt(held.prefix);
    // The cell gone with the change (its row removed): where its undo step's redo puts the caret.
    if (host === undefined) return owner.writeSelection({ lo: 0, hi: 0 });
    // The focused element redrawn away with the change (a todo's box, focused by the click that
    // checked it): focus goes back to the caret's host, or typing and Mod-z go nowhere.
    if (focused !== null && !focused.isConnected) host.host.focus({ preventScroll: true });
    restoreHeldCaret(held);
  };

  // THE REPAIR, installed here and not a line later: this is the last point before the observer
  // starts, and every binding it needs already exists. It was briefly installed inside
  // `refreshCellLayer` instead, which meant it only came alive after the FIRST COMMIT — the e2e
  // never noticed, because typing the fixture commits, and only a jsdom test that removes an
  // element without typing anything exposed it. A backstop that arms itself after the first edit
  // is not a backstop for a document nobody has edited yet.
  //
  // Cells first, then the root: a cell host lives inside the root host, and re-rendering the root
  // can replace the very element a cell binding is bound to.
  repairEscapedRemoval = (removedKeys: readonly string[]): void => {
    // THE INVARIANT IS "THE HOST ALWAYS HAS A BLOCK THE MODEL OWNS", AND NOTHING WIDER.
    //
    // Two narrower rules were tried and both were wrong, in the same direction:
    //
    //   * "an owned element was removed" — blocks are legitimately removed constantly (undo, a
    //     peer's transaction, a migration that replaces them), so this repaired against the model
    //     rather than for it.
    //   * "...and the model still holds its marker" — closer, and still wrong: a marker can be
    //     live in the store while the PROJECTION has stopped rendering it, so the repair and the
    //     reconcile took turns, each undoing the other. Measured on reading-migration.test.ts
    //     (512 blocks, eight replaced): a 0.7s gate stopped finishing at all, because the two
    //     microtasks starved the event loop rather than timing out.
    //
    // A partial removal needs no backstop: the next reconcile corrects it, and until then the
    // document still has somewhere to type. Losing the LAST block is the only state that costs the
    // person their editor, and it is the state empty-document.test.ts already states as the rule:
    // there must never be a DOM position a keystroke can land in that the model does not own.
    //
    // Narrow also means cheap and unambiguous: one read of the root's blocks (through groups and
    // shadows, as ownedKeysRemovedBy reads them), no per-key reasoning, and nothing a
    // legitimate render can trip — a reconcile that leaves zero owned blocks is already a bug.
    if (blocksUnder(rootEl).length > 0) return;
    const contradicted = removedKeys;
    repairs += 1;
    for (const entry of cellBindings.values()) entry.binding.update();
    rootBinding.repairRemoved(contradicted);
    // DRAIN WHAT THE REPAIR ITSELF DID — the same discipline `reconcileHost` already applies to
    // its own reconcile, and for the same reason: a mutation we made must never be read back as
    // one the browser made. `reconcileHost` drains its reconcile, but the caret restore that
    // follows it (focus + writeSelection) mutates afterwards, and those records were landing in
    // the next callback as a fresh "escape" — which repaired, which mutated, which escaped. The
    // loop starves the event loop with microtasks, so it does not time out: it hangs. Found by
    // reading-migration.test.ts, a boundedness gate that runs 512 blocks and went from 0.7s to
    // never finishing.
    observer.takeRecords();
  };

  observer.observe(rootEl, { childList: true, subtree: true, characterData: true, attributes: true });

  const run = (command: Command): boolean => {
    let had = false;
    loop.runExclusive(() => { had = activeBinding().binding.run(command); });
    return had;
  };

  const handle: MountHandle = {
    getDoc: () => loop.getDoc(),
    // Every mutating MountHandle entry point below routes through `loop.runExclusive`
    // (re-entrancy). Internal DOM-event-driven edits (typing, Cmd+B,
    // Cmd+Z, Tab/Backspace/Delete structural edits, etc.) call the binding's own
    // methods directly, bypassing THIS wrapper -- but they are NOT exempt from
    // re-entrancy: a listener's synchronous `dispatch`/`applyExternal` call can be
    // triggered from a NATIVE gesture's `onCommit` firing exactly as easily as from
    // one of these API entries. Each native call site (onInput's main edit tail,
    // claim's `applyEdit` call, onKeyDown/onInput's undo/redo branches) wraps
    // its OWN commit -> syncDom -> pushUndo tail in `loop.runExclusive` at its own
    // call site instead (see each site's own comment) -- calling `loop.runExclusive`
    // here, on top of an already-wrapped API entry like `run`/`undo` below,
    // would double-wrap (harmless, since `runExclusive` merely queues when already
    // `committing`, but pure overhead), so the guard lives at the outermost call
    // site of every commit-producing path, native or API, not just here.
    undo: () => loop.runExclusive(() => rootBinding.undo()),
    redo: () => loop.runExclusive(() => rootBinding.redo()),
    run,
    select: (s) => loop.runExclusive(() => { if (!rootBinding.select(s)) activeBinding().binding.select(s); }),
    state: () => activeBinding().binding.state(),
    insertText: (text) => loop.runExclusive(() => activeBinding().binding.insertText(text)),
    dispatch: (op, opts) => loop.runExclusive(() => activeBinding().binding.dispatch(op, opts)),
    dispatchRoot: (op, opts) => loop.runExclusive(() => dispatchKeepingCaret(rootBinding, op, opts)),
    onCommit: (listener) => loop.onCommit(listener),
    applyExternal: (txn) => applyExternalPublic(txn),
    // The caret snapshot/restore here uses the SAME primitives `applyExternal` does
    // (`debugSnapshotCaretAsAnchor` / `debugRestoreCaretFromAnchor`), for the same
    // reason: `rootBinding.update()` reconciles, and reconcileBlockInto removes and
    // re-appends a block's inline nodes whenever its inline shape changes -- which collapses
    // any live Range anchored inside them. A decoration set is exactly such a shape change,
    // and remote cursor/selection presence frames repaint decorations on every peer
    // keystroke, so without this a peer merely MOVING THEIR CURSOR through the paragraph you
    // are typing in drops your caret. `refresh` doesn't change the doc, so the anchors
    // re-resolve to the offsets they were taken at, and `restoreCaretIfDisturbed` (above)
    // writes only when the live selection no longer matches them.
    //
    // Contained and reported -- the same rule the applyExternal hooks
    // follow: failing to put a caret back is survivable, provided it is said. A silent
    // `try {} catch {}` here would be the swallowed-repaint bug wearing a `try`.
    //
    // `applyExternalNow` restores UNCONDITIONALLY: it runs only when a real transaction changed
    // the doc, so a restore is the expected case there, not a spurious write.
    //
    // A caret in a table cell is left alone: with the doc unchanged no cell is redrawn and the
    // table is not, so nothing disturbs it, while the root's reading of it, restored, put it
    // after the table.
    refresh: () => loop.runExclusive(() => {
      const snap = holdCaret() === null ? rootBinding.debugSnapshotCaretAsAnchor() : null;
      rootBinding.update();
      refreshCellLayer();
      if (snap !== null) restoreCaretIfDisturbed(rootBinding, snap, loop.getDoc(), false);
      notify();
    }),
    // The `alloc.observe` half of `applyExternal`, with no
    // `apply()`, no render, no notify beside it -- `loop.observeIds` (txn-loop.ts) IS that
    // half, split out. No `runExclusive` wrap: this never touches `doc`, never calls a hook,
    // so it cannot re-enter anything a listener could observe.
    observeIds: (txn) => loop.observeIds(txn),
    // The production `isComposing` query -- see the
    // interface doc comment. Same underlying read as the probe's `compositionState.composing()`,
    // which also exposes `drained()`, which this does not.
    isComposing: () => gate.composing(),
    // Root-delegated: resolves against the ROOT binding's doc-view + offset map. A selection
    // inside a table cell is foreign to the root binding, so this returns null for it (the
    // Minor nested-host limitation -- see the interface doc comment).
    selectionOffsets: () => rootBinding.selectionOffsets(),
    activeSelection: () => {
      const active = activeBinding();
      const range = active.binding.selectionOffsets();
      return range === null ? null : { ...range, path: active.prefix };
    },
    divergence: () => rootBinding.divergence(),
    subscribe: (listener) => subscribe(listener),
    destroy: () => {
      observer.disconnect();
      document.removeEventListener("selectionchange", markNearFocus);
      document.removeEventListener("selectionchange", onDocumentSelectionChange);
      rootEl.removeEventListener("keydown", onSlotArrow);
      rootEl.removeEventListener("mouseup", onDoubleClickUp);
      for (const entry of cellBindings.values()) {
        entry.cleanup?.();
        entry.binding.destroy();
      }
      cellBindings.clear();
      rootBinding.destroy();
      listeners.clear();
    },
  };
  probes.set(handle, {
    escapes: () => escapes,
    selectionHandlers: () => selectionHandlers.size,
    composedMutations: () => composedMutations,
    crossBlockDeclines: () => crossBlockDeclines,
    staleMapDeclines: () => staleMapDeclines,
    bailed: () => bailed,
    fallbacks: () => fallbacks,
    flushedEnters: () => flushedEnters,
    multiRange: () => multiRange,
    states: () => states,
    placeVisits: () => placeVisits,
    touched: () => rootBinding.touched(),
    removed: () => rootBinding.removed(),
    debugResolveDomPoint: (node, offset) => rootBinding.debugResolveDomPoint(node, offset),
    debugSnapshotCaretAsAnchor: () => rootBinding.debugSnapshotCaretAsAnchor(),
    debugRestoreCaretFromAnchor: (snap, doc) => rootBinding.debugRestoreCaretFromAnchor(snap, doc),
    debugWriteSelection: (sel) => rootBinding.debugWriteSelection(sel),
    debugCell: (key) => {
      const entry = cellBindings.get(key);
      return entry ? { touched: entry.binding.touched, removed: entry.binding.removed, host: entry.binding.host } : undefined;
    },
    compositionState: {
      composing: () => gate.composing(),
      drained: () => gate.drainedCount(),
    },
  });
  return handle;
};

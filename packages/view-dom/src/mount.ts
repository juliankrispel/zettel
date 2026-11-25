import { apply, positionCount, positionIdAt, attributesAt, addMark, tx, offsetOf, marker, text, turnInto, indent, spliceAt, pidEquals, docAtPath, IslandAbsentError, anchorAt, resolveAnchor, islandReadingOf, readingOf, recordHint, type Doc, type PositionId, type Op, type Transaction, type Path, type Anchor, type Allocator, type SkipSink, type Reading, type BlockInfo, type HintLink } from "@zettel/model";
import { adjacentCompatibleLists, canContain, mergeListIntoOps, project, projector, type Decoration, type ListFamily, type ProjTree, type ChildNode } from "@zettel/projection";
import { reconcile, type NodeMap } from "./reconcile.js";
import { offsetToDomPoint, domPointToOffset, nearestRenderedOffset, findBlock } from "./selection.js";
import { intentOf, markIntentOf, rangeFullyMarked, uniformLinkValue, planEdit, isComposition, TOGGLE_MARKS, type Intent, type ToggleMark } from "./input.js";
import { targetRangeToModel, type StaticRangeLike } from "./range.js";
import { chooseRange } from "./valve.js";
import { CARD_PART_ATTR, zid, type OffsetMap, type OffsetMapEntry } from "./render.js";
import { blockTextOf, blockModelTextOf } from "./block-text.js";
import { invertBlockText } from "./invert.js";
import { getIslandView } from "./islands/island-registry.js";
import { createCompositionGate, type CompositionGate } from "./composition.js";
import { carveDeleteSpans, type Span } from "./hidden-span.js";
// The DOM-free transaction loop (ADR 017, "Teeth for the deferral"): mount.ts calls INTO
// txn-loop.ts, never the reverse -- see txn-loop.purity.test.ts's grep gate. `CommitOrigin`
// is re-exported here (index.ts's existing surface) so nothing outside this package needs
// to know the type moved.
import { createTxnLoop, type TxnLoop, type CommitOrigin } from "@zettel/editor-core";
export type { CommitOrigin } from "@zettel/editor-core";

// A model-offset span -- lo===hi is a collapsed caret, hi>lo a real
// selection. This is the ONLY place a caret lives: view-side, never on the
// model (Doc-purity, pin 2 -- see the DOC-PURITY test in mount.undo.test.ts).
//
// `backward` names DIRECTION -- which end the user's focus is on -- and is meaningful only when
// hi > lo. ABSENCE MEANS FORWARD, which makes every programmatically-computed Sel correct by
// construction: an edit applies to an interval and has no opinion about which end you started
// from. Only selections that originated in a human gesture ever carry it. See the spec's Pin 1
// for the enumerated list of sites that rebuild a Sel and must preserve this field.
export interface Sel {
  lo: number;
  hi: number;
  backward?: boolean;
}
// A binding's caret-restoration seam: the ONE host + writeSelection an undo
// unit's selection offsets belong to. `selBefore`/`selAfter` on an UndoUnit are
// in the PUSHING binding's slot-local offset space, so on undo/redo the caret
// MUST be restored through the binding that pushed it -- never the ACTING
// binding (the one whose host currently holds the DOM selection), which after a
// cross-host undo is a DIFFERENT host with a DIFFERENT map. See doUndo/doRedo's
// restoreSel below. For a table-less (single-binding) doc, owner === the root
// binding for every unit, so this is byte-identical to the pre-fix behavior.
interface SelWriter {
  host: HTMLElement;
  writeSelection: (sel: Sel) => void;
}
// The view's own mirror of one History undo UNIT (history.ts's topUnit): a
// coalesced burst of edits shares one `group` and hence one entry here,
// carrying exactly the selection data the engine must never see. `owner` tags
// which binding's offset space `selBefore`/`selAfter` live in (see SelWriter).
interface UndoUnit {
  group: string;
  selBefore: Sel;
  selAfter: Sel;
  owner: SelWriter;
}

// `CommitOrigin` -- who "caused" a committed transaction -- now lives in txn-loop.ts
// (re-exported above) alongside the loop it's threaded through.

// The inline marks a toggle gesture turns on and off, at a caret or over a range. `link`
// is deliberately not one of them: it carries a value, so it has its own entry point.
export { TOGGLE_MARKS } from "./input.js";
export type { ToggleMark } from "./input.js";
// The view-side pending set (see `pendingMarks`): which toggles are armed for the next
// typed characters. Keyed by ToggleMark so a new toggle cannot be added to one and
// forgotten in the other.
type PendingMarks = Partial<Record<ToggleMark, true>>;
export type ActiveMarks = PendingMarks & { link?: string; blockType?: string };

// A selection resolved in the offset space of the editing host that owns it. Root prose uses
// an empty path; an island slot (for example a table cell) carries the path needed to resolve
// its local Doc with `docAtPath`. Keep this separate from `selectionOffsets()`: comments and
// presence deliberately speak in outer-document offsets and must continue to decline nested
// selections rather than accidentally filing a cell-local number against the root Doc.
export interface ActiveSelection {
  readonly from: number;
  readonly to: number;
  readonly backward?: boolean;
  readonly path: Path;
}

/** A question block resolved in the offset space of the host that rendered it. */
export interface QuestionTarget {
  readonly markerId: PositionId;
  readonly markerOffset: number;
  readonly path?: Path;
}

// `BlockInfo` is now THE MODEL'S -- `Reading.blockInfo` returns it, and this file used to
// declare a structurally identical twin next to the function that built one by hand. Two
// identical declarations of the same fact is a drift waiting to happen, and the hand-built
// half is what this task deleted. Re-exported under its old name so `mount.ts` keeps the
// surface its importers already have.
export type { BlockInfo } from "@zettel/model";

// The marker question -- "what are THIS marker's effective blockType and parent" -- answered by
// `Reading.blockInfo`. This used to fold mark space by hand: `attributesAt` at the marker's own
// offset, plus `[...doc.store.runs()].find(...)` to fetch the marker RUN underneath -- for an id
// it had just been HANDED, and whose bound its own caller had already computed via `store.blockAt`
// and thrown away. That made every `beforeinput` O(record), and `hasChildBlocks` (which called
// this once per marker) O(record^2). `Reading.blockInfo` answers the same question off the marker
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
// field object, which is exactly the failure this codebase has already paid for once; see
// docs/superpowers/audits/2026-08-06-review-instruments.md, instrument 7).
//
// "diverged": the block WAS checked -- `blockTextOf` read the DOM, `blockModelTextOf` read
// the Doc, and they disagree. Both strings are trustworthy; both are reported.
//
// "unchecked" (fix round 1): the block's recorded OffsetMap no longer describes its live DOM
// structure (`mapIsStaleFor` -- Gboard's mid-composition node split), so `blockTextOf` would
// read the OLD recorded node(s) and come back short/wrong -- not a real DOM/model
// disagreement, a stale bookkeeping artifact. The FIRST version of this oracle silently
// SKIPPED such a block from the result entirely, which made `divergence() === []` ambiguous:
// it could mean "every block agrees" OR "some blocks were never actually checked" -- and the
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

export interface MountHandle {
  getDoc(): Doc;
  escapes(): number;
  composedMutations(): number;
  crossBlockDeclines(): number;
  staleMapDeclines(): number;
  // THE DIVERGENCE ORACLE (Task 6): does the DOM still say what the model says, per block?
  // The four counters above answer "did something happen"; this answers "did we end up
  // right" -- the question the composition inverter actually has to get correct. Empty
  // means EVERY block was checked and every one agreed -- see DivergenceEntry's own comment
  // for why that is now a REQUIRED discriminant rather than an assumption: a stale-map block
  // is reported as "unchecked", never silently dropped, so `[]` stays unambiguous.
  //
  // A QUERYABLE CAPABILITY, not a private assertion: docs/roadmap.zettel's "Foreign hands
  // on the DOM" row (extensions, translation, dictation) inherits this by name and
  // describes itself as classification rather than construction -- which is only true if
  // it can call this. Keep it callable and keep its shape stable.
  //
  // Names the block and its available strings, not a count: the reading that matters is
  // taken on a phone by someone who will not be running a debugger, so a nonzero result has
  // to be self-explanatory when pasted.
  //
  // ROOT-BINDING-ONLY (same limitation as selectionOffsets/applyExternal's caret snapshot):
  // reports the root host's own blocks, not a nested editing host's (a table cell's). A
  // consumer that inherits this oracle for a nested host's blocks does not yet have that
  // scope -- this is disclosed, not silently narrowed.
  divergence(): DivergenceEntry[];
  bailed(): number;
  fallbacks(): number;
  multiRange(): number;
  touched(): number;
  removed(): number;
  undo(): void;
  redo(): void;
  toggleMark(markType: ToggleMark): void;
  link(url: string | null): void;
  toggleList(): void;
  todoList(): void;
  /** Wrap the selected top-level blocks in one native details disclosure. */
  details(): void;
  // Turns the block at the current caret/selection into `type` (e.g.
  // "paragraph" <-> "heading") -- the newsprint surface's heading-keybinding
  // seam. Same shape as toggleList/toggleMark: one compound transaction, one
  // undo unit, a controlled no-op (never a throw) when there's no resolvable
  // block at the caret.
  setBlockType(type: string): void;
  insertText(text: string): void;
  // Commands IN (ADR 017, the mount transaction seam): commit an arbitrary,
  // caller-built op (or ops) through the SAME commit -> history -> render ->
  // selection loop typing/toggleMark/toggleList use -- one compound
  // transaction, one undo unit. Unlike insertText/doMark, dispatch has no
  // planEdit-computed caretAfter (an arbitrary op doesn't come with one), so
  // its selection policy is documented at the call site (see `dispatch`
  // below): preserve the current caret/selection if it's still a valid
  // offset pair in the post-commit doc, else clamp to the doc's live end.
  // This is what retires the spans demo's destroy()+remount(apply(...))
  // hack -- a structural table op (mergeCells/unmergeCells) is now a real,
  // undoable, rendering `dispatch` call instead of a full re-mount.
  dispatch(op: Op | readonly Op[], opts?: { select?: Sel }): void;
  /** Commit a caller-built op against the outer document even while a nested island slot owns focus. */
  dispatchRoot(op: Op | readonly Op[], opts?: { select?: Sel }): void;
  // Transactions OUT (ADR 017, the mount transaction seam): fires once per LOCAL commit
  // -- edit, dispatch, undo, or redo -- with the EXACT `Transaction` just committed to
  // history and its `origin`. This is the collab client's broadcast/persist channel;
  // `origin` lets it skip re-broadcasting a transaction it just received back from
  // itself. Distinct from `subscribe()` (a bare change-ping, no txn): `applyExternal`
  // (Task 4) fires `subscribe` (the UI must repaint) but deliberately does NOT fire
  // `onCommit` -- echoing a remote transaction back onto this channel would loop it back
  // onto the wire. Fired AFTER this commit's render (syncDom), same choke point as
  // `notify` -- see notify()'s own ORDERING NOTE.
  // Re-entrancy (amendment 1): a listener may synchronously call `dispatch` (a bot
  // auto-responder, a lint-on-commit). Such a listener-initiated commit does NOT run
  // nested inside this call -- it is queued and runs AFTER the current commit -> history
  // -> render loop fully unwinds (see the mount-level `runExclusive`/`pendingLoopCalls`
  // below), so onCommit's own call stack never grows unbounded no matter how many
  // listeners keep dispatching.
  onCommit(listener: (txn: Transaction, meta: { origin: CommitOrigin }) => void): () => void;
  // Transactions IN (ADR 017, the mount transaction seam, Task 4): integrate a peer's
  // transaction(s) into the local doc. Applies every txn's ops, IN THE ORDER GIVEN (the
  // caller's causal contract -- tv:0's Lamport ordering lives in the caller, not here), to
  // the ONE authoritative doc, accumulating all of them before a SINGLE re-render at the
  // end (a client catching up on hundreds of queued txns after reconnect must not pay
  // hundreds of renders -- amendment 2). Preserves the local caret/selection across the
  // integration via the anchor snapshot/restore pair above (debugSnapshotCaretAsAnchor/
  // debugRestoreCaretFromAnchor -- amendment 3: a remote edit must not clobber the caret).
  // Fires `subscribe`'s bare change-ping (the UI must repaint) but deliberately NOT
  // `onCommit` (echoing a remote txn back onto that channel would loop it back onto the
  // wire -- see onCommit's own doc comment).
  //
  // Adds NO History entry -- per-user undo (ADR 017's collaborative-undo policy):
  // `Ctrl+Z` undoes the local user's own edits, never a peer's. But bypassing History must
  // NOT bypass the id clock (Pin 1, load-bearing): every op id integrated here is fed to
  // the session allocator's `observe` (packages/model/src/ids.ts), bumping its own
  // same-agent high-water strictly past it. Without this, a LATER local `undo`'s freshly
  // minted counter-op could come back UNDER a same-agent remote op's counter it needs to
  // neutralize, silently losing the tiebreak when the clocks are equal (`stampCompare`: clock,
  // then agent name, then counter) -- "bypass" would silently mean "forget". `observe` is a
  // no-op for a DIFFERENT agent's id (this allocator only ever mints under its own agent; a
  // cross-agent race is decided by the clock and then the agent name, never by counter, so a
  // different agent's counter never needs advancing here).
  applyExternal(txn: Transaction | readonly Transaction[]): void;
  // ADR 023: show an ALREADY-INTEGRATED document. The Store is the only materializer; this
  // surface's job is to display its transitions, not to fold transactions of its own. Adds no
  // History entry, fires `subscribe` but never `onCommit`, and preserves the local caret.
  setDoc(doc: Doc): void;
  // ADR 023 amendment, refinement 1: advance the id clock past every id these transactions
  // carry, WITHOUT applying, rendering, or notifying. Rendering may be deferred to a
  // flush-safe boundary; clock correctness may not be deferred with it.
  //
  // `opts.resolveAgainst` (final whole-branch review, C1): the doc an `op:"island"` change
  // resolves its target island's TYPE against -- pass the materialization that ALREADY holds
  // these transactions (the Store's doc). A caller that DEFERS rendering must pass it: this
  // mount's own doc is stale by construction while a render is owed, and an island it does
  // not contain cannot be resolved, so the change's nested ids would be missed -- permanently,
  // since `setDoc` never re-walks. See txn-loop.ts's `observeIds` for the full argument.
  observeIds(txn: Transaction | readonly Transaction[], opts?: { readonly resolveAgainst?: Doc }): void;
  // ADR 023 amendment (clarified 2026-08-03): the ONE authority on "is a composition open
  // right now" -- reads the SAME composition gate (composition.ts) `applyExternal` already
  // buffers behind, promoted from the TEST/DEBUG-ONLY `compositionState` below to a real,
  // production-facing query. Composition state is readable in many places (this is one of
  // them) and writable in exactly one -- this gate's own compositionstart/compositionend
  // listeners, private to mount.ts. A consumer that needs to know whether it is safe to
  // reconcile the DOM right now (tools/newsprint/web's boundary-render.ts, via
  // Editor.isComposing) reads THIS, never a tracker of its own.
  isComposing(): boolean;
  activeMarks(): ActiveMarks;
  // Presentation refresh outside the transaction path: recomputes projection/decorations and
  // reconciles the DOM without changing Doc, History, allocator, or onCommit stream.
  refresh(): void;
  // The live DOM Selection as a `[from, to)` MODEL-offset range, or null when there is no
  // resolvable selection (ADR 017's deferred production selection->model-offset seam). Runs
  // the SAME resolveRange mapping onInput/dispatch use -- a real editing-API accessor, NOT
  // the TEST/DEBUG-ONLY debugResolveDomPoint below. A collapsed caret resolves to
  // from === to (never null). A selection inside a nested editing host (a table cell) is
  // foreign to the root binding and returns null -- the same Minor nested-host limitation as
  // applyExternal's root-binding-only caret snapshot; cell-interior selections aren't mapped
  // through the seam yet. The seam a consumer building a comment op (buildComment's
  // `[from, to)`) reads instead of re-implementing DOM->offset plumbing.
  selectionOffsets(): { from: number; to: number; backward?: boolean } | null;
  // The live selection in its owning editing host's LOCAL offset space, together with that
  // host's path from the outer document. Unlike selectionOffsets(), this resolves selections
  // inside editable island slots and is the seam for cell-aware formatting and input rules.
  activeSelection(): ActiveSelection | null;
  subscribe(listener: () => void): () => void;
  destroy(): void;
  // TEST/DEBUG ONLY -- not part of the editing API surface. Real Chromium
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
  // TEST/DEBUG ONLY (Task 6) -- not part of the editing API surface. Returns the
  // per-cell reconcile diagnostics for the nested-host binding whose slot-Path key
  // equals `key` (mount's `pathKey`, which for a table cell is `islandZid|rowZid|colZid`
  // -- the same string the table facet emits as its host attribute), or undefined if no
  // such live binding exists. Lets a test assert a cell edit's incremental discipline
  // (touched/removed) and the host element it owns without exposing the mount-owned
  // nested-host binding map itself.
  debugCell?(key: string): { touched(): number; removed(): number; host: HTMLElement } | undefined;
  // TEST/DEBUG ONLY -- not part of the editing API surface. Exercises the
  // module-internal snapshotCaretAsAnchor/restoreCaretFromAnchor pair
  // (mount-transaction-seam design doc, amendment 3) directly, so a test can
  // drive the three-row gate (an edit landing before/inside/after the
  // caret/selection) without needing `applyExternal` (Task 4, which is what
  // actually calls these in production) to exist yet.
  debugSnapshotCaretAsAnchor(): { lo: Anchor; hi: Anchor; backward?: boolean } | null;
  debugRestoreCaretFromAnchor(snap: { lo: Anchor; hi: Anchor; backward?: boolean }, doc: Doc): Sel;
  // TEST/DEBUG ONLY (Task 4, selection-direction). Drives `writeSelection` directly with a
  // caller-built `Sel`, bypassing every rebuilder between a gesture and the write seam.
  // Exists because, at Task 4, `writeSelection` is the only place `backward` is HONOURED, but
  // no production caller yet THREADS a backward-carrying `Sel` this far in -- `dispatch`'s
  // `opts.select` and `debugRestoreCaretFromAnchor`'s anchor round-trip both still rebuild a
  // flag-less `Sel` (Pin 1's enumerated rebuilders, Task 6). Without this seam a test proving
  // "writeSelection preserves direction" would have to route through one of those rebuilders
  // and therefore couldn't pass until they carry the flag too -- conflating two different
  // defects into one test. This isolates the write seam itself.
  debugWriteSelection(sel: Sel): void;
  // TEST/DEBUG ONLY (Task 2) -- not part of the editing API surface. Exposes the
  // composition gate's own state (composition.ts) so mount.composition.test.ts can
  // assert the buffered/drained counts directly, separately from the doc content --
  // same discipline as debugCell/escapes/bailed/fallbacks above.
  compositionState?: { composing(): boolean; drained(): number };
}

// The per-host binding's doc-view + commit seam. `createBinding` (below) owns
// nothing authoritative -- it reads the doc THIS host projects/edits via
// `getDoc()`, projects it via `project()`, and routes every edit through
// `commit()`/`applyHistory()`, which mutate the ONE authoritative doc +
// history owned by `mount`. `pathPrefix` addresses this host's sub-tree in
// the outer doc ([] for the root; a cell path in a later task). This is the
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
  // `origin` (ADR 017 Task 2) is threaded straight through to the mount-level
  // commit queue `onCommit` drains at syncDom() -- see applyTxn.
  commit(txn: Transaction, origin: CommitOrigin): void;
  // Undo/redo a step of the authoritative history (whole-editor scope). Returns
  // false (an exact no-op) when there's nothing to undo/redo -- the same signal
  // History.undo/redo give by handing back the SAME history ref.
  applyHistory(kind: "undo" | "redo"): boolean;
  // The Reading hint chain for THIS binding's doc-view, drained (Task 9). Present on the ROOT
  // binding only, where `getDoc()` IS the loop's own authoritative doc and the loop's links
  // therefore describe it. A nested host's doc-view is `docAtPath(...)` -- a DIFFERENT `Doc`
  // object that no link's `after` endpoint names -- so a cell binding leaves this absent rather
  // than offering a chain that could only ever be rejected. Absent -> no hint, and the read pays
  // one correct recompute exactly as it did before this existed.
  takeHints?(): readonly HintLink[] | undefined;
  // Cross-binding refresh hook (Task 6): called by syncDom AFTER this host's own
  // reconcile + observer-drain, BEFORE notify -- so a commit on ANY host brings
  // every OTHER live host's DOM back in sync with the one outer doc. For the
  // root: reconcile the cell layer (create/update/destroy cell bindings). For a
  // cell: re-sync the root shell + every cell. Only ever calls the plain
  // `update()` (reconcile-only) on other bindings, never their syncDom, so there
  // is no notify/onCommitted cascade. Absent -> no cross-binding work.
  onCommitted?(): void;
}

// `idsInRun`/`islandTypeAt`/`idsInOp` (Pin 1 support, applyExternal's clock-advance) moved
// to txn-loop.ts verbatim -- they are pure `@zettel/model`-only functions with zero DOM
// surface, so they belong with the loop, not the DOM mount.

// WHAT THIS SURFACE MAY BUILD -- plain booleans, and deliberately nothing richer.
//
// A surface whose format cannot KEEP a structure must not be able to BUILD it. That is not a
// statement about lists or quotes; it is the general shape of a defect this repo has already
// paid for once ("it gains the gestures, and the record cannot hold the result"): a gesture the
// surface itself offers manufactures something the write path then refuses, so the refusal fires
// on the author's behalf against the author's own screen.
//
// EVERY FIELD DEFAULTS TO TODAY'S BEHAVIOUR (absent === true). A capability is a way to say LESS
// than the editor does by default, never more -- so every existing caller is untouched by
// construction, and the only surfaces that change are the ones that opt out on purpose.
//
// These are BOOLEANS, not a vocabulary. view-dom knows nothing of any consumer's feature table
// (newsprint's `SurfaceFeatures` is a strictly newer concept, and a package that predates it must
// not learn its name): the consumer derives these booleans from whatever it uses to describe a
// surface, and hands down the answer, not the question.
export interface MountCapabilities {
  // Tab / Shift+Tab. ONE option for the GESTURE PAIR, not one per direction: an outdent on a
  // surface that cannot indent is dead weight -- there is nothing for it to undo.
  //
  // `false` -> the branch DECLINES, without preventDefault. A bare Tab in a contenteditable
  // moves focus out of the editor, and for a surface with no indent that is the correct browser
  // behaviour: absence refuses, it never substitutes.
  readonly indent?: boolean;
  // Whether a pasted block inherits the CARET'S block context (its parent). `false` -> every
  // pasted block boundary mints a flat root-level `paragraph` marker (input.ts's own default),
  // whatever the caret is standing in. This is a SECOND door onto the same nesting: it needs no
  // Tab at all, because a caret inside a blockquote (or a nested list item) is enough for the
  // inherited parent to arrive with the paste.
  readonly inheritBlockContextOnPaste?: boolean;
  // Whether block Markdown may include headings or images, and whether it may carry explicit
  // nested lists. These are separate from the plain-paste context fold above: Markdown can
  // spell these shapes directly without inheriting anything from the caret.
  readonly markdownHeadings?: boolean;
  readonly markdownImages?: boolean;
  readonly nestedMarkdown?: boolean;
  // Whether Enter's split may inherit a BLOCKQUOTE context. `false` -> a split inside a quote
  // mints a flat root `paragraph` instead of a quoted sibling, and a LEAF quote is no longer
  // normalized into `blockquote > paragraph, paragraph` (the shape a flat block sequence cannot
  // hold, and which today's `fromDoc` serializes destructively -- see
  // docs/blockquote-serialization-finding.md).
  //
  // Enter on an EMPTY quoted line still LEAVES the quote under `false`: that arm removes
  // structure rather than building any, so it is not a door. See the fold itself for why gating
  // it was both wrong in principle and lossy in practice.
  //
  // QUOTE, not "block context", and the narrowness is deliberate: the split fold's OTHER branch
  // continues a list item, which merely reproduces the parent the caret already stands in. A
  // surface with flat lists needs that branch, and it can build nothing the surface does not
  // already hold -- so this option leaves it alone, and the name says which half it takes. (The
  // paste door has no such split: every one of ITS branches parents the pasted blocks, including
  // the list one, because a paste arrives from outside the block it lands in.)
  readonly inheritQuoteContextOnSplit?: boolean;
}

// The model-authoritative beforeinput loop. Every controlled input event is
// preventDefault()'d and replayed as a model transaction (planEdit); the DOM
// is then made to match the new doc via reconcile — the browser's own
// (uncontrolled) DOM mutation for that keystroke never happens. A
// MutationObserver on rootEl watches for mutations we did NOT author (i.e.
// the browser slipping a change past preventDefault, or an event we chose
// not to intercept) — see the escape-counting comment below for how our own
// reconcile writes are excluded from that count.
export const mount = (
  rootEl: HTMLElement,
  initialDoc: Doc,
  opts?: {
    agent?: string;
    promptFor?: (current: string | undefined) => string | null;
    // Paint-decoration provider (editor's per-block tokenize memo, Task 4):
    // called with the CURRENT `doc` on every `p.project(doc, ...)` call below
    // (initial mount + each syncDom re-project), so it always sees
    // post-edit state. Omitted -> `p.project(doc)` with no decorations arg,
    // byte-identical to pre-Task-4 behavior (project.ts's own guarantee).
    decorations?: (doc: Doc) => readonly Decoration[];
    // Session Allocator injection (pass-through to createTxnLoop's own `alloc` opt -- see
    // txn-loop.ts). Omitted -> the loop builds its own `createAllocator(agent, 1)`, byte-
    // identical to prior behavior. Supplied -> the loop uses THIS allocator, so a consumer
    // mounting over a seed doc authored by the SAME agent (and/or several sibling mounts)
    // can share one high-water-seeded counter space and avoid colliding with ids already in
    // the seed. The loop never observes the seed, so this is the ONLY way to make the
    // allocator start above the seed's own same-agent counters.
    alloc?: Allocator;
    // Skip-sink pass-through (ADR 021 Task 5b; to createTxnLoop's own `onSkip` opt -- see
    // txn-loop.ts). Omitted -> silent, byte-identical to prior behavior. Supplied -> reports
    // both Task 5's `hook-threw` (a presentation hook that threw) AND, via `applyExternal`'s
    // `apply()` call, a peer transaction's model-level skips (unregistered-island-type/
    // island-absent/unaddressable-offset) -- one sink for everything this surface could not do.
    onSkip?: SkipSink;
    // Which TOP-LEVEL blocks this host renders, by effective blockType. Omitted (the default)
    // -> every block, byte-identical to prior behavior. Supplied -> a block the predicate
    // rejects is dropped from the projected tree before reconcile, so it has no DOM, no
    // OffsetMap entry, and no caret.
    //
    // This is a VIEW filter, never a model one: the block, its runs and its ids stay in the
    // doc untouched, and every offset the editor writes through is unaffected, because a
    // block's model offset is read from its OWN marker id (`offsetOf`, see selection.ts's
    // blockStartOffset) and never accumulated from tree order. Hiding a block therefore cannot
    // shift another block's offsets -- which is the property that makes this safe at all.
    //
    // mount stays type-agnostic: it names no blockType, exactly as it names no islandType.
    // The consumer supplies the rule (the newsprint surface passes `@zettel/marginalia`'s
    // `isBodyBlock`, the one definition of "what counts as body text" that `zettel read`
    // also reads by).
    showBlock?: (blockType: string) => boolean;
    // What this surface may BUILD -- see MountCapabilities above. Omitted (or any field
    // omitted) -> today's behaviour, exactly. The document surface passes nothing and is
    // therefore untouched by this option's existence.
    capabilities?: MountCapabilities;
    // Question-card tap (Task 6, docs/question-cards spec): fires when a reader clicks an
    // option's "Choose this option" button (render.ts's `data-z-option-tap`). mount resolves
    // the click into the QUESTION's and the chosen OPTION's own markers -- the one DOM->model
    // translation only this closure's OffsetMap can do -- and this option's rendered text
    // (`blockTextOf`, the SAME reader `domPointToOffset` uses, never `el.textContent`). mount
    // mints NOTHING itself: the write needs a `Client` and a seat, both host concerns, so this
    // hands the resolved targets to the host and lets it mint through its own one write door
    // (tools/newsprint/web/writes.ts's `Writer.rule`). Omitted -> a tap on the button does
    // nothing beyond the `preventDefault` that stops the browser from placing a caret in it.
    onOptionTap?: (
      question: QuestionTarget,
      option: QuestionTarget,
      optionText: string,
    ) => void;
    onQuestionOther?: (question: QuestionTarget, asker: string, slot: HTMLElement) => void;
  },
): MountHandle => {
  // Core view-dom is island-AGNOSTIC: mount() names no island type and registers none.
  // Island types are registered by an explicit `register<Type>Island()` call the CONSUMER
  // makes (e.g. `@zettel/editor`'s createEditor by default, or a test's setup) BEFORE
  // mount projects/renders -- registration writes the same module-level facet Maps
  // `getIslandView` (below) reads. mount imports NOTHING from any island package.
  // The DOM-free transaction loop (txn-loop.ts): owns the authoritative doc, History, the
  // allocator, commit/undo-redo/onCommit, the re-entrancy queue, and applyExternal's
  // integrate+clock-advance semantics. mount calls INTO it, never the reverse -- see
  // txn-loop.purity.test.ts. `doc`/`history` are no longer mutable locals here; every read
  // goes through `loop.getDoc()`/`loop.getHistory()` so there is exactly one authoritative
  // copy, owned by the loop.
  const loopOpts: { agent: string; alloc?: Allocator; onSkip?: SkipSink } = { agent: opts?.agent ?? "user" };
  if (opts?.alloc !== undefined) loopOpts.alloc = opts.alloc;
  if (opts?.onSkip !== undefined) loopOpts.onSkip = opts.onSkip;
  const loop: TxnLoop = createTxnLoop(initialDoc, loopOpts);
  const alloc = loop.alloc;
  // Re-reads `opts.decorations` against the loop's CURRENT doc -- called fresh at each
  // project() call site below, never memoized here.
  const currentDecorations = (): readonly Decoration[] | undefined => opts?.decorations ? opts.decorations(loop.getDoc()) : undefined;
  // `opts.showBlock` applied to a freshly projected tree (see the option's doc comment). Returns
  // the SAME tree object when nothing is hidden -- both with no predicate at all and with one
  // that keeps every block -- so the incremental projector's whole point (BlockNode reference
  // identity across projections, which reconcile reads) survives untouched. When something IS
  // hidden only the root's `children` array is rebuilt; every surviving BlockNode is passed
  // through by reference.
  //
  // It is also where the HOLES are learned. This filter is the one place that sees both trees at
  // once, so it is the only place that can say what the view is leaving out WITHOUT a second walk
  // of the record. A dropped block still occupies its model positions, and an edit range that
  // crosses one must not splice through it (hidden-span.ts carries the full argument, and the
  // incident that paid for it). `hiddenSpans` is that set, refreshed on every projection and read
  // by onInput below. With no predicate installed it stays empty and costs nothing.
  let hiddenSpans: readonly Span[] = [];
  // The offsets at which a TOP-LEVEL block opens, for the same generation. A hole runs from its
  // own block's marker to the next top-level marker, so a delete piece that begins right after a
  // hole always begins at one of these -- which is exactly the marker `carveDeleteSpans` must
  // preserve. Deriving both from one walk keeps the answer consistent by construction.
  let topLevelStarts: ReadonlySet<number> = new Set();
  // A top-level child's own model offset: its marker's, or -- for a `shadow` container, which
  // corresponds to no run and so has no id of its own (ADR 025) -- its first real descendant's.
  const childOffset = (c: ChildNode, d: Doc): number | null => {
    if (c.kind === "block") return offsetOf(d, c.id);
    for (const child of c.children) {
      const off = offsetOf(d, child.id);
      if (off !== null) return off;
    }
    return null;
  };
  const visibleTree = (t: ProjTree, d: Doc): ProjTree => {
    const show = opts?.showBlock;
    if (show === undefined) return t;
    const kept = t.children.filter((b) => show(b.blockType));
    if (kept.length === t.children.length) {
      hiddenSpans = [];
      topLevelStarts = new Set();
      return t;
    }
    const offsets = t.children.map((c) => childOffset(c, d));
    const starts = new Set<number>();
    for (const off of offsets) if (off !== null) starts.add(off);
    const holes: Span[] = [];
    for (const [i, c] of t.children.entries()) {
      if (show(c.blockType)) continue;
      // `undefined` alongside `null` is `noUncheckedIndexedAccess`, not a second meaning: `offsets`
      // is `t.children.map(...)` so index `i` is always in range. Both are spelled out because a
      // `!== null` alone does not narrow the index type, and this loop shipped in 0.23.0 with
      // `tsc -b` red for exactly that reason.
      const from = offsets[i];
      if (from === null || from === undefined) continue; // a shadow with no live descendant occupies nothing to protect
      // The block's whole footprint, nested children and all: up to wherever the NEXT top-level
      // block begins, or the document's end for the last one.
      let to = positionCount(d);
      for (let j = i + 1; j < offsets.length; j++) {
        const next = offsets[j];
        if (next !== null && next !== undefined) { to = next; break; }
      }
      if (to > from) holes.push({ lo: from, hi: to });
    }
    hiddenSpans = holes;
    topLevelStarts = starts;
    return { kind: "root", children: kept };
  };
  // The Ctrl/Cmd+K gesture's URL source -- defaults to the browser's native
  // window.prompt (prefilled with the current link, if any), injectable so
  // tests never touch a real prompt dialog.
  const promptFor = opts?.promptFor ?? ((current: string | undefined) => window.prompt("Link URL:", current ?? ""));
  // One session projector() per mount() call: it caches per-chunk projection
  // state across every project(doc) call in this loop (initial mount +
  // every onInput edit below), preserving BlockNode reference identity for
  // unchanged blocks -- the incremental signal a later task's reconcile()
  // will consume. Sound because `doc` here is forward-lineage: each apply()
  // builds the next doc directly on the previous one, which is exactly what
  // the projector requires to trust its cache instead of falling back to a
  // full recompute.
  const p = projector();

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

  // Compositions this slice's inverter declined because they dirtied more than one block.
  // Counted rather than logged, so a nonzero reading is a discovered fact with a name -- and
  // the admission evidence for whenever cross-block composition earns its own slice.
  let crossBlockDeclines = 0;

  // Compositions this slice's inverter declined because the OffsetMap's recorded inline
  // nodes no longer describe the block's LIVE DOM structure -- distinct from
  // `crossBlockDeclines` (that's "the composition crossed a block boundary"; this is "the
  // recorded map is stale even for the ONE block we did resolve"). Fix-round-1 finding
  // (Critical): Gboard routinely SPLITS a text node mid-composition -- the recorded node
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
  // `subtree: true`), and cross-block detection (fix round 4) needs a resolver that works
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

  // The distinct block keys (data-z) dirtied SINCE the composing window started -- fix
  // round 4, Critical. `observer.takeRecords()` at compositionend drains and DISCARDS
  // everything queued so far (composedMutations's own comment above), so it only ever sees
  // mutations queued since the LAST microtask checkpoint. A real keyboard's event dispatch
  // is a SEPARATE TASK per DOM mutation (packages/view-dom/e2e/gboard-composition.e2e.ts's
  // own banner), meaning a genuine two-block composition's FIRST block can already have
  // been drained (by the observer callback below, itself, at the microtask checkpoint
  // between the two tasks) by the time compositionend's OWN drain runs at the end -- which
  // then sees only the SECOND block, missing the first entirely. Measured, round-3-style
  // detection stayed blind to this exact shape (fix round 4's own report has the
  // byte-identical stomp signature, reproduced with an added microtask checkpoint).
  //
  // Accumulating HERE, continuously, for the WHOLE composing window (cleared at
  // `gate.start()`, unioned with the final drain's own records at compositionend) fixes
  // that regardless of checkpoint timing: no single drain has to see everything, because
  // this Set already remembers what every PRIOR drain saw.
  let dirtiedDuringComposition = new Set<string>();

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
  // The invariant is not: "these gestures are intercepted". It is ADR 023's: THE DOM IS A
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
      for (const n of Array.from(m.removedNodes)) {
        if (n instanceof HTMLElement) {
          const key = n.getAttribute("data-z");
          if (key !== null) keys.push(key);
        }
      }
    }
    return keys;
  };

  const observer = new MutationObserver((muts) => {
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

  // The composition gate (composition.ts, Task 1): a DOM-free state machine deciding
  // whether an `applyExternal` txn applies immediately or buffers until IME composition
  // ends. Forward-declared here (assigned once, below, right after its applier --
  // applyExternalNow, which needs rootBinding/refreshCellLayer -- exists) so the
  // compositionstart/compositionend listeners wired into createBinding (shared by every
  // hostEl, root and cell alike) can close over it before it's constructed; every actual
  // read happens later, at event-dispatch time, by which point mount() has finished
  // setting it up.
  let gate: CompositionGate;

  // View-side undo/redo selection stacks (pin 2), owned by mount because a
  // session has ONE undo history spanning every editing host. They MIRROR
  // History's undo units 1:1 -- one entry per group -- but live only here, in
  // the view: this is the Doc-purity guard the reviewer checks (see
  // mount.undo.test.ts's DOC-PURITY test). `groupSeq` mints the monotonic
  // group ids those units are keyed by, likewise session-wide so no two
  // bursts (in any host) collide.
  let groupSeq = 0;
  let undoStack: UndoUnit[] = [];
  let redoStack: UndoUnit[] = [];

  // Doc-change subscribers (the toolbar's refresh signal): notified from the
  // single choke point every doc-changing path (onInput edit, doMark,
  // doUndo, doRedo) already runs -- see notify()'s call site at the end of
  // syncDom(). A Set so a listener can only ever be registered once; iterated
  // via a snapshot ([...listeners]) so a listener unsubscribing itself
  // mid-notify doesn't perturb the iteration in progress.
  const listeners = new Set<() => void>();
  const notify = (): void => {
    for (const l of [...listeners]) l();
  };

  // Transactions OUT (ADR 017, Task 2) and the re-entrancy guard (amendment 1) both now
  // live in txn-loop.ts: `loop.onCommit`/`loop.drainCommits` own the listener set + the
  // queue every commit site (`loop.commit`, `loop.undoRedo`) pushes onto instead of firing
  // listeners inline; `loop.runExclusive` is the re-entrancy queue EVERY commit-producing
  // entry point routes through -- both the MountHandle-level API entries at the bottom of
  // this function (dispatch/undo/redo/toggleMark/...) AND every native DOM-event-driven
  // gesture's own commit -> syncDom -> pushUndo tail (onInput's main edit path,
  // tryFormat's/tryLink's `doMark` calls, onKeyDown's/onInput's undo-redo branches,
  // indentItem/outdentItem/mergeWithChildren/mergeIntoPrevious/mergeForward) at each of
  // their own call sites -- since a listener's synchronous `dispatch`/`applyExternal`
  // reaches back in through `onCommit`, which fires from EITHER kind of commit.

  // Exactly-once undo/redo dedupe (pin 4): one Cmd+Z keypress can reach mount
  // via TWO independent signals -- the keydown itself, and a beforeinput
  // historyUndo the browser synthesizes for the same gesture in a real
  // contenteditable. `handled` is set by whichever signal arrives first and
  // cleared on a microtask (queueMicrotask runs after both signals of a
  // single synchronous keypress dispatch, before anything else async), so
  // the second signal still gets preventDefault()'d but does NOT call
  // History.undo/redo a second time. Session-wide (the two signals of one
  // physical gesture are dispatched at the document/root level).
  let handled = false;
  const markHandled = (): void => {
    handled = true;
    queueMicrotask(() => {
      handled = false;
    });
  };

  // Undo/redo needs a dedupe that survives across a TASK boundary, unlike
  // `handled` above (pin 4, Task 7 cross-host carry-in). With a live table, one
  // Cmd+Z's keydown fires on the focused CELL host, but its paired historyUndo
  // beforeinput arrives in a SEPARATE task -- handled by the ROOT binding after
  // the browser's own undo machinery has already nudged the selection out of the
  // cell. The two signals straddle a microtask checkpoint, so a microtask-reset
  // flag clears BETWEEN them and the second signal double-unwinds (verified in
  // ../e2e/table.e2e.ts: a cross-host Cmd+Z reverted TWO hosts).
  //
  // The dedupe is CONSUME-on-pair: the FIRST of a gesture's two signals does the
  // undo/redo and arms `urHandled`; the SECOND (the paired keydown or
  // beforeinput -- a real browser fires BOTH per Cmd+Z) sees it armed and
  // DISARMS it in place, skipping its own undo. Because the arming is cleared by
  // the very next signal, a DISTINCT later keypress is never wrongly swallowed --
  // no matter how fast it follows (the load-bearing property for the e2e's three
  // rapid Cmd+Z's). The setTimeout(0) is only a SAFETY NET for a browser that
  // fires just one of the two signals (menu Edit>Undo -> beforeinput only, or a
  // keydown-only browser), so a never-paired arming can't linger and block the
  // next gesture; it never gates the paired-signal case. Session-wide, same as
  // `handled`, since the signals land on different hosts.
  let urHandled = false;
  const markUrHandled = (): void => {
    urHandled = true;
    setTimeout(() => {
      urHandled = false;
    }, 0);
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

  // The per-host input/selection/sync loop, parameterized by (host element,
  // doc-view ctx). Constructed once for the root here; a later task
  // constructs one per editable table cell with a cell-scoped ctx, reusing
  // this exact loop instead of forking it. Everything AUTHORITATIVE (doc,
  // history, allocator, undo/redo stacks, the MutationObserver, the
  // dedupe/counter state above) stays owned by `mount` and is reached through
  // `ctx` or closed over; everything PER-HOST (this host's offset/node maps,
  // its burst + pending-format state, its selection read/write) lives here.
  const createBinding = (hostEl: HTMLElement, ctx: BindingCtx) => {
    // Two-generation NodeMap discipline (see reconcile.ts's NodeMap doc comment): `nodeMap` here
    // is always exactly THIS generation's map. Each reconcile call below is handed the current
    // `nodeMap` as `prev` and its return immediately REPLACES this binding -- the old generation's
    // reference is dropped right here, never retained alongside the new one.
    let gen = (() => {
      const doc = ctx.getDoc();
      return reconcile(hostEl, ctx.project(doc), undefined, doc);
    })();
    let map: OffsetMap = gen.offsetMap;
    let nodeMap: NodeMap = gen.nodeMap;
    let lastTouched = gen.touched;
    let lastRemoved = gen.removed;

    // Does this host actually PAINT the given model offset? `offsetToDomPoint` answers by
    // consulting the live OffsetMap and throws when no rendered block covers the offset --
    // which, since `showBlock` (see mount's opts) may leave a block out of the tree entirely,
    // is now a reachable answer rather than an internal invariant. Used by the delete
    // SYNTHESIS below, the one place that invents a model span instead of reading one from
    // the DOM. Read-only and allocation-free apart from the returned point.
    const renders = (d: Doc, offset: number): boolean => {
      try {
        offsetToDomPoint(d, map, offset);
        return true;
      } catch {
        return false;
      }
    };

    // THE ONE DOOR EVERY SPLICING EDIT GOES THROUGH (hidden-span.ts). An edit range read from
    // the DOM is contiguous in MODEL space, and under `showBlock` that space contains regions
    // this view does not paint -- so a selection whose two ends are both perfectly visible can
    // still cover a comment region nobody can see. Left unguarded, the splice tombstones it;
    // measured on a real record, that turned five live conversations into "[retracted by
    // julian]" over an ordinary prose delete.
    //
    // Returns `undefined` -- meaning "take the path you always took, unchanged" -- whenever
    // nothing is hidden or nothing hidden lies inside this range, which is every edit on the
    // document surface and almost every edit on the conversation one. Only a range that
    // genuinely crosses a hole is carved, so the guard cannot quietly alter ordinary editing.
    const carveFor = (lo: number, hi: number): readonly Span[] | undefined => {
      // ROOT BINDING ONLY, and this is a correctness gate rather than an optimisation.
      // `hiddenSpans` is measured in the ROOT doc's offset space, because `visibleTree` -- the
      // only thing that fills it -- runs solely in the root binding's `project` (a nested host
      // projects its own SLOT doc through the pure `project`, where the consumer's body-text
      // rule has no meaning). Handing root offsets to a cell binding's slot-space range would
      // carve at numerically-equal offsets that refer to entirely different runs: a
      // wrong-referent bug of exactly the kind an id-shaped API exists to prevent. A slot has no
      // hidden top-level blocks of its own, so the honest answer for a nested host is "no holes".
      if (ctx.pathPrefix.length > 0) return undefined;
      if (hiddenSpans.length === 0) return undefined;
      const pieces = carveDeleteSpans(lo, hi, hiddenSpans, (off) => topLevelStarts.has(off));
      const untouched = pieces.length === 1 && pieces[0]!.lo === lo && pieces[0]!.hi === hi;
      return untouched ? undefined : pieces;
    };

    // --- Coalescing burst state (§C.1): a coalesced typing burst is contiguous
    // to THIS host, so this state is per-binding. The undo/redo STACKS it feeds
    // are mount-owned (session-wide) -- this is only the "does the next edit
    // continue the current group" bookkeeping.
    let lastGroup: string | null = null;
    let lastCaretAfter = -1; // no previous edit yet -- never equals a real lo
    let lastBlock: string | null = null;

    // Pending format (M3.2b): a collapsed Ctrl+B/I (or the programmatic
    // toggleMark) with nothing selected has historically been a no-op
    // (markIntentOf returns null for lo===hi) -- there's no range to mark.
    // Instead of bailing, it stores the intended mark here, transiently,
    // view-side ONLY: `pendingMarks` is NEVER written to the Doc (Doc-purity,
    // same guarantee as Sel/UndoUnit above) -- the next typed run consumes it
    // via a real addMark. `null` = no pending toggle in effect; a record = the
    // mark set the next typed char would receive. `pendingCaret` mirrors the
    // offset the last setPendingToggle ran at -- consulted by activeMarks()
    // below to tell "no pending toggle has ever happened here" (fall through to
    // the Doc's real marks-at-caret) apart from "a pending toggle just emptied
    // out AT this exact caret" (report the empty set, not the caret's real
    // marks -- otherwise toggling bold OFF from inside a bold run would
    // misreport {bold:true} right back).
    let pendingMarks: PendingMarks | null = null;
    let pendingCaret = -1;
    // The caret offset a pending toggle EXPECTS the next selectionchange to
    // land at -- either where setPendingToggle armed it, or (once a typed
    // insert has consumed it) the caret position that insert just advanced to.
    // onSelectionChange (below) compares the live caret against this to tell
    // "the burst's own typing moved the caret forward" (keep pending) apart
    // from "something else moved the caret" (arrow key, click, etc. -- clear
    // pending). See clearPending()'s doc comment for why pendingCaret and
    // pendingExpectedCaret are ALWAYS reset together.
    let pendingExpectedCaret = -1;

    // The ONLY way pending is ever cleared: nulls pendingMarks AND resets both
    // caret trackers together, then notifies. This pairing is load-bearing --
    // activeMarks()'s collapsed-caret branch gates its pending read on
    // `pendingCaret === r.lo`, so a clear that nulled pendingMarks but left a
    // stale pendingCaret pointing at the CURRENT caret would make activeMarks()
    // wrongly return `{}` there (falling through to the Doc read is skipped)
    // instead of the caret's real Doc marks. Every call site that ends the
    // pending intent (a non-typing selectionchange, a non-insert edit, an
    // undo/redo) must go through this helper rather than assigning
    // `pendingMarks = null` directly.
    const clearPending = (): void => {
      pendingMarks = null;
      pendingCaret = -1;
      pendingExpectedCaret = -1;
      notify();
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

    // The live selection's anchor node, or null when there's no selection. The
    // node a routing decision (below) is made against -- NOT the event target,
    // which in a real browser is the ce=true editing host but in jsdom tests is
    // wherever `dispatchEvent` was called, so the selection is the reliable
    // "where is this edit happening" signal both share.
    const selAnchor = (): Node | null => {
      const s = window.getSelection();
      return s && s.rangeCount > 0 ? s.getRangeAt(0).startContainer : null;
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
      const node = range.startContainer.childNodes[range.startOffset];
      return node instanceof HTMLElement && node.hasAttribute("data-z-island") ? node : null;
    };

    const renderedIsland = (id: PositionId): HTMLElement | null => {
      const key = `${id.agent}:${id.counter}`;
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

    // ROUTING (Task 6, carry-in 3): a cell `<td>` host is ce=true INSIDE the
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
    // itself: the host set is populated only from the island facet's enumerated
    // hosts. A null node (no selection) is never foreign, so selection-free signals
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
    const isCardPartEvent = (target: EventTarget | null): boolean =>
      target instanceof Element && target.closest(`[${CARD_PART_ATTR}]`) !== null;

    // The current selection as a model [lo,hi), or null if there's no resolvable
    // selection. Shared by the programmatic API and the keydown link path. Collapsed
    // selections resolve to lo === hi (NOT null) so activeMarks can report at-caret marks.
    // Resolves against THIS binding's doc-view (ctx.getDoc()) + its OffsetMap.
    const resolveRange = (): Sel | null => {
      const doc = ctx.getDoc();
      const { range } = chooseRange([], readSelectionRange());
      if (range === null) return null;
      try {
        const { lo, hi } = targetRangeToModel(range, doc, map);
        // exactOptionalPropertyTypes: omit the key rather than writing `backward: false`.
        return selectionBackward() ? { lo, hi, backward: true } : { lo, hi };
      } catch {
        return null;
      }
    };

    // PRODUCTION "current selection as model offsets" accessor (ADR 017's deferred
    // selection->model-offset seam -- the gap that kept comment CREATION disabled in the
    // seam-demo page). Unlike debugResolveDomPoint (TEST/DEBUG ONLY, a single-point
    // accessor for exercising the container-addressed descent), this is a real editing-API
    // entry: it reads the LIVE Selection and maps it to a `[from, to)` model range via the
    // SAME resolveRange path onInput/dispatch use. `from`/`to` are offsets in THIS binding's
    // doc-view; a collapsed caret resolves to from === to (never null) so a caller can tell
    // "caret here" from "no selection". Returns null when there is no resolvable selection,
    // OR when the selection lives in a DIFFERENT host than this binding (isForeign): a
    // selection inside a table cell is foreign to the ROOT binding, so `handle`'s
    // root-delegated selectionOffsets() returns null for it rather than a bogus root offset
    // -- the SAME nested-host limitation the verdict files as Minor for applyExternal's
    // root-binding-only caret snapshot (a cell selection isn't mapped through the seam yet).
    const selectionOffsets = (): { from: number; to: number; backward?: boolean } | null => {
      if (isForeign(selAnchor())) return null;
      const r = resolveRange();
      if (r === null) return null;
      return r.backward === true ? { from: r.lo, to: r.hi, backward: true } : { from: r.lo, to: r.hi };
    };

    // ── THE PROBE CHAIN (Task 9) ────────────────────────────────────────────
    //
    // The multi-item batches below (setBlockType, setSelectedListItems,
    // indentItem, outdentItem) build an evolving PROBE doc: `probe =
    // apply(probe, tx(...))` once per selected root, so each root's own lookups
    // see the previous roots' moves. Every one of those probes is a NEW store,
    // and `readingOf` memoizes on the store object -- so before this, a Tab over
    // N selected items paid N-1 full `recomputeIndex` walks of the record, one
    // per probe generation, for a batch whose per-item change is a single mark.
    //
    // The loop already HAD every transaction, in order. `advanceProbe` is the
    // only place a probe advances now, and it records what it applied through
    // `recordHint` -- the one construction site (packages/model/src/reading.ts)
    // -- so the next `readingFor` FOLDS those txns onto the previous
    // generation's memoized index instead of rebuilding it.
    //
    // Nothing else in this file changed: the surgery is `apply` -> `advanceProbe`
    // at the four probe sites, and `readingOf` -> `readingFor` at the three read
    // sites.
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
    // apart the way they would if each of the four call sites did its own push.
    //
    // Stamped with the loop's `nextClock()`, NOT `highClock(probe) + 1`: the whole batch commits
    // as ONE transaction at the loop's clock, so every probe step must resolve registers at that
    // same clock or a later root's lookups see a different document than the commit produces.
    const advanceProbe = (probe: Doc, ops: readonly Op[]): Doc => {
      const txn = tx({ origin: "probe", agent: alloc.agent, clock: loop.nextClock() }, ...ops);
      const next = apply(probe, txn);
      pendingHints.push(recordHint(probe, txn, next));
      return next;
    };

    // Effective blockType/parent for a KNOWN marker id -- shared by `blockInfo`
    // (below, which first has to FIND the marker) and toggleList's
    // preceding-block lookup (which already has the marker id in hand).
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
    // index rather than by scanning the record.
    //
    // `doc` defaults to THIS binding's live doc-view; the multi-item indent/
    // outdent batch (indentOne/outdentOne below) passes an evolving PROBE doc
    // instead, so every lookup this function makes must go through the SAME
    // `doc` param -- never re-derive via ctx.getDoc() internally. `readingFor`
    // is a memo LOOKUP keyed on that doc's own store, so a probe doc reads
    // itself and nothing else; its entry dies with the probe -- and, since Task
    // 9, that lookup arrives carrying the probe chain that produced the doc, so
    // a miss is a FOLD of the batch's own txns rather than a record walk.
    const infoForMarker = (markerId: PositionId, doc: Doc = ctx.getDoc()): BlockInfo | null =>
      blockInfoForMarker(readingFor(doc), markerId);

    // The block owning `caretOffset`: its marker id/offset, effective blockType,
    // and effective parent -- the nearest PRECEDING marker (doc.store.blockAt's
    // strictly-preceding contract), read via infoForMarker above. Returns null
    // when the caret has no preceding block marker at all (nothing precedes it
    // in the doc).
    /**
     * The live block a rendered element's `data-z` names, or null when the model no longer holds
     * it. `zid` is `${agent}:${counter}` (render.ts) and the seat grammar forbids ':' inside an
     * agent, so the last colon is the only separator there can be.
     */
    const markerOfZid = (key: string): BlockInfo | null => {
      const at = key.lastIndexOf(":");
      if (at <= 0) return null;
      const counter = Number(key.slice(at + 1));
      if (!Number.isSafeInteger(counter) || counter < 0) return null;
      return infoForMarker({ agent: key.slice(0, at), counter });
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
    // it's non-empty. Used by onInput's split routing to decide list-item
    // Enter's continue-vs-exit behavior.
    //
    // ── WHY THIS DOES NOT GO THROUGH `Reading.blockSpan` ────────────────────
    //
    // `blockSpan(markerId).text === ""` is a DIFFERENT predicate, and the
    // difference is not academic: `BlockSpan` carries the block's TEXT, and an
    // island or inline-object occupies an offset while contributing no text
    // (reading.ts's `spanFrom`, same rule as segment.ts). So a list item whose
    // only content is a figure has `text === ""` -- "empty" -- while this
    // predicate says it has content. The two answers route Enter to opposite
    // branches, and the one `text === ""` picks is `emptyExit`, which RETIRES
    // the item's marker: an Enter after an image would delete the block holding
    // it. The old semantics are the contract; `blockSpan` is the wrong query
    // for it, and `BlockSpan` has no field that would make it the right one
    // (there is no position count on it -- see the v1 finding in this task's
    // report).
    //
    // What DID change is the door: `runsFrom(markerId)` (the bounded iterator
    // Reading itself is built on) starts at this marker's own run, so the walk
    // stops at the first live run after it instead of materialising the whole
    // record to find where to start. Same answer, O(1) live runs examined.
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

    // THE HEADLINE. This walked every run in the record and called
    // `infoForMarker` per live marker -- and `infoForMarker` in turn
    // materialised the whole record again to find the run for the id it had
    // just been handed. O(record^2), once per Enter. `Reading.hasChildren` is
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

    // True iff `caret` stands on the EMPTY LAST LINE of its block: the position
    // immediately before it is a literal "\n", and nothing but the block's own end
    // follows. That is the one Enter inside a fence that means "let me out" rather
    // than "give me another line" — the fence equivalent of an empty list-item's
    // Enter exiting the list (isBlockEmpty, above, answers that one).
    //
    // Read off the caret's OWN block rather than by walking the record to
    // offset `caret`: `blockSpanAt` arrives at the block in O(log n) and its
    // `text`/`contentStart` say everything the old walk was accumulating.
    // "Nothing but the block's own end follows" is spelled `within ===
    // text.length`, and "the char before it is a newline" is then
    // `text.endsWith("\n")`.
    //
    // THAT SPELLING IS NOT THE PAIR THE OLD `atCaretIsMarker` TRI-STATE
    // ENCODED, and an earlier version of this comment said it was. `within`
    // counts POSITIONS from `contentStart`; `text.length` counts CHARACTERS,
    // and an island or inline-object occupies a position while contributing no
    // character (`reading.ts`'s `spanFrom`) -- the exact divergence
    // `isBlockEmpty` above documents as its own reason for NOT going through
    // `blockSpan`. So in a block holding one, `within === text.length` is
    // reached BEFORE the block's end, and the two are equivalent only for
    // blocks whose content is text throughout.
    //
    // LATENT, NOT LIVE: this predicate is consulted only inside a code fence
    // (the "let me out" Enter), and a fence holds no islands or inline objects,
    // so no reachable gesture observes the difference today. It is written down
    // rather than left as a coincidence because the equivalence is what a
    // future reader would rely on when extending this past fences -- and the
    // honest closure is a POSITION count on `BlockSpan` (`contentEnd`), which
    // is filed as this milestone's own v1 finding, not a walk reintroduced
    // here.
    const onEmptyLastLine = (caret: number): boolean => {
      if (caret <= 0) return false;
      const span = readingFor(ctx.getDoc()).blockSpanAt(caret);
      if (span === null) return false;
      const within = caret - span.contentStart;
      return within > 0 && within === span.text.length && span.text.endsWith("\n");
    };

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
    // The guard below is `pendingCaret === -1`, deliberately NOT `pendingMarks
    // === null`: setPendingToggle's emptied-in-place case (toggling a mark OFF
    // from inside a run that already has it -- see activeMarks()'s doc comment)
    // ALSO sets pendingMarks to null while intentionally leaving pendingCaret
    // (and pendingExpectedCaret) pointing at that caret -- that's what lets
    // activeMarks() report `{}` there instead of the run's real Doc marks. If
    // this guard used `pendingMarks === null`, a caret move away from that spot
    // would short-circuit and never reach clearPending(), leaving pendingCaret
    // stale -- exactly the bug the pendingCaret-reset invariant exists to
    // prevent: a LATER, unrelated caret returning to that same offset would
    // then wrongly hit `pendingCaret === r.lo` in activeMarks() and report `{}`
    // over what may by then be a genuinely-marked run. `pendingCaret` (set only
    // by setPendingToggle, reset only by clearPending) is the correct "is
    // anything armed at all" signal in every case, independent of whether
    // pendingMarks itself currently holds a record or null.
    let normalizingTaskBoundary = false;
    const onSelectionChange = (): void => {
      // selectionchange is document-level: every binding's listener fires for a
      // caret move anywhere. Only the binding that OWNS the current selection
      // should act on it (route to its own pending-format bookkeeping); a caret
      // that moved into another host is not this binding's concern.
      if (isForeign(selAnchor())) return;
      // A task checkbox is synthetic DOM before the item's text. Chromium can
      // expose `(li, 0)` as an extra keyboard stop; turn it into text-start.
      const s = window.getSelection();
      const anchor = s?.anchorNode;
      if (
        !normalizingTaskBoundary &&
        s?.isCollapsed === true &&
        anchor instanceof HTMLElement &&
        anchor.tagName === "LI" &&
        s.anchorOffset === 0 &&
        Array.from(anchor.children).some(
          (child) => child.tagName === "INPUT" && child.getAttribute("data-z-task-checkbox") === "true",
        )
        // ...AND THE MAP KNOWS THIS ITEM. `domPointToOffset` throws for a node the map has not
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
      if (pendingCaret === -1) return;
      if (currentCaret() !== pendingExpectedCaret) clearPending();
    };

    const writeCaret = (offset: number): void => {
      const doc = ctx.getDoc();
      const p = offsetToDomPoint(doc, map, offset);
      const s = window.getSelection();
      if (!s) return;
      const r = document.createRange();
      r.setStart(p.node, p.offset);
      r.collapse(true);
      s.removeAllRanges();
      s.addRange(r);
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
      // forward, which is defect A. setBaseAndExtent names anchor and focus separately, and
      // replaces the selection outright (no removeAllRanges needed).
      if (sel.backward === true) s.setBaseAndExtent(b.node, b.offset, a.node, a.offset);
      else s.setBaseAndExtent(a.node, a.offset, b.node, b.offset);
    };

    // Anchor-based caret snapshot across an edit (mount-transaction-seam design
    // doc, "Grounding to confirm in the plan (amendment 3)"): Sel is
    // OFFSET-based, so a raw numeric snapshot would land on the wrong character
    // once an edit inserts/deletes text before it. `snapshotCaretAsAnchor`
    // names the live caret/selection via `anchorAt` (packages/model) instead --
    // an anchor re-resolves to the SAME LOGICAL CHARACTER after any edit, no
    // transform math required. This is the primitive `applyExternal` (Task 4)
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
      if (r === null) return null;
      const d = ctx.getDoc();
      const lo = anchorAt(d, r.lo, "before");
      const hi = r.hi === r.lo ? lo : anchorAt(d, r.hi, "after");
      // Direction rides the snapshot. Without this the flag dies HERE -- before the anchors
      // exist -- and no amount of care in writeSelection can recover it (Pin 1, Pin 2).
      return r.backward === true ? { lo, hi, backward: true } : { lo, hi };
    };

    // Re-resolves a snapshot taken by `snapshotCaretAsAnchor` against `doc` (the
    // POST-edit doc -- never re-derived via ctx.getDoc() internally, so a caller
    // mid-transition between old/new doc controls exactly which version this
    // resolves against) and writes the result as the live selection. Returns
    // the resolved Sel so a caller (or a test) can inspect it without a second
    // DOM selection round-trip.
    //
    // Under `showBlock` (see mount's opts) the resolved offsets can land in a region the
    // view deliberately does not render, and then offsetToDomPoint would throw -- taking
    // the whole applyExternal call with it, including the `notify()` that fires AFTER it
    // (mount.ts's applyExternalNow -> txn-loop's applyExternal), so a cosmetic concern
    // (where the caret sits) would silently kill a correctness one (the surface repaints
    // when a peer's write lands). The newsprint conversation surface reaches this on its
    // most ordinary shape: a caret at the end of the body text IS the doc end, `anchorAt`
    // snapshots it as the `doc-end` ref, and the peer's write appends a comment thread --
    // a block `showBlock: isBodyBlock` hides -- so `doc-end` re-resolves INTO the hidden
    // region. `nearestRenderedOffset` gives that offset its correct answer instead: the
    // nearest offset this view can address, which for the doc-end case is the end of the
    // last visible block -- exactly where the caret already was on screen. Nothing is
    // dropped and nothing is guessed; the caret simply does not follow the model into a
    // region that has no DOM.
    //
    // With NO filter installed every model offset is renderable by construction, so the
    // raw resolve is used verbatim and offsetToDomPoint keeps its strictness: an
    // unaddressable offset there is a genuine defect and must still be loud.
    const restoreCaretFromAnchor = (
      snap: { lo: Anchor; hi: Anchor; backward?: boolean },
      doc: Doc,
    ): Sel => {
      const resolved = { lo: resolveAnchor(doc, snap.lo), hi: resolveAnchor(doc, snap.hi) };
      const sel: Sel = snap.backward === true ? { ...resolved, backward: true } : resolved;
      if (opts?.showBlock === undefined) {
        writeSelection(sel);
        return sel;
      }
      const lo = nearestRenderedOffset(doc, map, sel.lo);
      const hi = nearestRenderedOffset(doc, map, sel.hi);
      // This host renders no block at all (an empty projection): there is no position a
      // caret could occupy, so leave the live Selection untouched and report the offsets
      // the anchors named -- the alternative, writing a caret, has nowhere to write it.
      if (lo === null || hi === null) return sel;
      // Pin 1's table names this line: the showBlock clamp REBUILDS the Sel, and a rebuild
      // that forgets `backward` is exactly how an optional field dies silently.
      const clamped: Sel = snap.backward === true ? { lo, hi, backward: true } : { lo, hi };
      writeSelection(clamped);
      return clamped;
    };

    // THIS binding's caret-restoration identity, stamped onto every UndoUnit it
    // pushes so a later cross-host undo/redo restores the caret through the
    // binding that OWNS the unit's offsets (see UndoUnit.owner / restoreSel).
    const selfWriter: SelWriter = { host: hostEl, writeSelection };

    // Push an undo unit tagged with this binding as owner, evicting the oldest
    // to stay bounded with History (history.ts's tail-only evict). Every push
    // site funnels through here so no unit can ever be pushed untagged.
    const pushUndo = (u: { group: string; selBefore: Sel; selAfter: Sel }): void => {
      undoStack.push({ ...u, owner: selfWriter });
      if (undoStack.length > loop.getHistory().maxDepth) undoStack.shift();
    };

    // Restore a unit's selection through its OWNING binding, not necessarily
    // this (the acting) one. When the owner is a DIFFERENT host (only reachable
    // with a live table), focus it first so the restored DOM Selection lands in
    // -- and keeps typing focus on -- that ce=true host, then the NEXT undo's
    // keydown naturally routes to the owning binding. The cross-host focus shift
    // this causes mid-gesture is exactly why undo/redo dedupe on `urHandled`
    // (macrotask reset) rather than `handled`: the shift straddles a task
    // boundary and would otherwise let the paired historyUndo beforeinput
    // double-unwind (see markUrHandled). For a single-binding (flat) doc
    // owner.host === hostEl always, so no focus() fires and owner.writeSelection
    // IS this binding's writeSelection -- byte-identical to the pre-fix call.
    const restoreSel = (owner: SelWriter, sel: Sel): void => {
      if (owner.host !== hostEl && typeof owner.host.focus === "function") owner.host.focus();
      owner.writeSelection(sel);
    };

    // Shared by onInput's edit path and doUndo/doRedo: re-project THIS host's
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
      const doc = ctx.getDoc();
      gen = reconcile(hostEl, ctx.project(doc), nodeMap, doc); // `nodeMap` here is still the PREVIOUS generation
      map = gen.offsetMap;
      nodeMap = gen.nodeMap; // replace, not merge -- the old generation's map is now unreachable
      lastTouched = gen.touched;
      lastRemoved = gen.removed;
      // Drains records our own reconcile call just produced so the
      // MutationObserver callback never sees (and never counts) them as escapes.
      observer.takeRecords();
    };

    const syncDom = (): void => {
      reconcileHost();
      // Cross-binding refresh (Task 6): a commit on THIS host may have changed
      // the outer doc in a way OTHER live hosts must reflect (a cell edit changes
      // the outer doc's island slot; the root shell + sibling cells re-sync).
      // Runs AFTER this host's own reconcile so the editing host is already
      // current, and BEFORE notify so subscribers observe a fully-synced view.
      ctx.onCommitted?.();
      // Every doc-changing path (onInput edit, doMark, doUndo, doRedo) runs
      // syncDom exactly once per edit -- this is the single choke point where
      // subscribers (a toolbar's refresh signal) get notified, always AFTER
      // doc/map/nodeMap are already the post-edit generation.
      //
      // ORDERING NOTE: notify() fires here, at the END of syncDom -- which the
      // mutating paths call BEFORE their trailing writeSelection/writeCaret. So a
      // `subscribe` listener observes the post-edit DOC (getDoc() is authoritative)
      // but the DOM Selection is NOT YET restored to the caret/range the edit
      // implies (reconcile may have just collapsed it). `subscribe` is therefore a
      // DOC-CHANGE signal only; UI that depends on the SELECTION (e.g. activeMarks()
      // over the caret) must ALSO listen to the DOM `selectionchange` event, which
      // fires after the selection is restored -- exactly what the playground toolbar
      // does. (Enforced-nothing: listeners must not synchronously mutate the doc, or
      // they re-enter syncDom -> notify unbounded; a refresh that only reads is safe.)
      notify();
      // Transactions OUT (ADR 017 Task 2): drain whatever this commit (or, for the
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
    // a correctness bug (topUnit's kind check would still isolate it), but this
    // keeps the burst state honest.
    const resetBurst = (): void => {
      lastGroup = null;
      lastCaretAfter = -1;
      lastBlock = null;
    };

    const doUndo = (): void => {
      // Undo ends any pending format intent -- it isn't "typing right after the
      // toggle" (the burst this pending mark belongs to is exactly what's about
      // to be unwound). Guarded on pendingCaret (not pendingMarks) so an
      // emptied-in-place toggle (pendingMarks null, pendingCaret still armed --
      // see onSelectionChange's comment) is also fully cleared here.
      if (pendingCaret !== -1) clearPending();
      if (!ctx.applyHistory("undo")) return; // nothing to undo -- exact no-op
      syncDom();
      const entry = undoStack.pop();
      resetBurst();
      if (entry) {
        redoStack.push(entry);
        restoreSel(entry.owner, entry.selBefore);
      }
    };

    const doRedo = (): void => {
      // Same reasoning as doUndo above: redo ends the pending intent too.
      if (pendingCaret !== -1) clearPending();
      if (!ctx.applyHistory("redo")) return; // nothing to redo
      syncDom();
      const entry = redoStack.pop();
      resetBurst();
      if (entry) {
        undoStack.push(entry);
        restoreSel(entry.owner, entry.selAfter);
      }
    };

    // Applies a mark Intent (already resolved by markIntentOf -- lo<hi, action
    // decided) as its OWN undo unit: a fresh, never-reused undoGroup (never
    // `lastGroup`, never joined to a typing burst's group), and `resetBurst()`
    // afterward so a LATER keystroke can't mistakenly "continue" into this
    // gesture's group either (lastGroup/lastCaretAfter/lastBlock would
    // otherwise still point at whatever typing burst preceded the format
    // toggle). Selection is restored as the RANGE the mark was applied to
    // (plan.selAfter), never collapsed -- mirrors doUndo/doRedo's shared
    // apply-then-syncDom-then-writeSelection shape, just with its own group and
    // no coalescing.
    const doMark = (intent: Extract<Intent, { kind: "mark" }>): void => {
      const doc = ctx.getDoc();
      // Pin 1: captured HERE, before anything below mutates the doc/DOM -- the same instant
      // intent.lo/intent.hi were derived from in three of doMark's four callers (tryFormat/
      // toggleMark/link resolve synchronously with no gap). `intent` itself carries no
      // direction (Intent is a MODEL edit shape, lo<hi only), so this is the ONLY place
      // selBefore's `backward` can come from.
      //
      // Takes ONLY the flag from `resolveRange()`, not the whole range (review round 2,
      // Important 4) -- an earlier version of this line used `resolveRange() ?? { lo:
      // intent.lo, hi: intent.hi }` wholesale, which changes WHAT undo restores, not merely
      // whether it is backward, and that is unsafe for two of the four callers:
      //  - tryFormat derives lo/hi via `chooseRange(targetRanges, selRange)`; on the
      //    "target" arm those come from the browser's own `getTargetRanges()`, which is not
      //    guaranteed to be byte-identical to what `resolveRange()` (live-Selection-only,
      //    `chooseRange([], readSelectionRange())`) reads at doMark's own top.
      //  - tryLink calls `promptFor`, which defaults to a BLOCKING `window.prompt` -- between
      //    the range resolve and this call there is a real gap (a modal dialog, an injectable
      //    callback), so the live selection at doMark's top is not provably the one `intent`
      //    was built from.
      // Same principle `commitInsertAt` already follows ("re-resolving would silently
      // substitute the wrong offset") -- only `intent.lo`/`intent.hi` are trustworthy as the
      // OFFSETS; `resolveRange()` here is trustworthy only as the DIRECTION source, since a
      // collapsed-vs-backward flag is far less sensitive to exactly which live-selection read
      // produced it than an absolute offset pair is.
      const selBefore: Sel = resolveRange()?.backward === true
        ? { lo: intent.lo, hi: intent.hi, backward: true }
        : { lo: intent.lo, hi: intent.hi };
      // Spec §B/§D: applying a mark to a real, non-collapsed range explicitly
      // ends any pending toggle, regardless of where it's armed. doMark is
      // reached ONLY from the two non-collapsed apply paths -- tryFormat's
      // lo<hi branch and toggleMark's non-collapsed branch (both call
      // markIntentOf first, which returns null for lo===hi) -- never from the
      // pending-CONSUME path in onInput below, which builds its addMark/tx
      // ops directly and never calls doMark. So this clear can never
      // self-cancel the very toggle it's meant to consume; it only ever fires
      // for a genuine range apply, which is exactly when a real browser's own
      // selectionchange (fired when the range was selected, before the
      // gesture) would already have cleared it -- this makes that guarantee
      // explicit rather than incidental to selectionchange timing.
      if (pendingCaret !== -1) clearPending();
      const group = `group-${groupSeq++}`;
      const plan = planEdit(doc, alloc, intent, group, undefined, loop.nextClock());
      if (!plan) return; // shouldn't happen (markIntentOf already checked lo<hi), defensive no-op
      ctx.commit(plan.txn, "edit");
      syncDom();
      const selAfter = plan.selAfter ?? { lo: plan.caretAfter, hi: plan.caretAfter };
      writeSelection(selAfter);

      pushUndo({ group, selBefore, selAfter });
      redoStack = [];
      resetBurst(); // a format op breaks any typing burst, both before and after it
    };

    // Shared commit tail for a CALLER-PREPARED Op[] as ONE transaction, ONE undo unit --
    // never continues a typing burst, never coalesces with whatever came before. The ONE
    // commit primitive both `commitInsertAt` (below) and `onCompositionEnd` use (fix round 1
    // merged what were briefly two separate tails: `commitInsertAt` used to build its op via
    // `planEdit` and run its own copy of this exact commit/syncDom/writeSelection/pushUndo/
    // resetBurst sequence -- see git history on this file for the pre-merge shape).
    //
    // `selBefore` is OPTIONAL: a caller who already knows which selection this edit targeted
    // (`commitInsertAt`'s caller has the live resolved range in hand) passes it explicitly, so
    // `backward` rides along by construction -- same Pin-1 discipline `doMark` follows.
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
    // The DERIVATION (fix round 1, Important 2 -- the earlier clamp-only version was SAFE but
    // not CORRECT): `caretAfter` is already in the AFTER-commit doc's offset space (once the
    // diff that produced `ops` is applied, the DOM caret's in-block offset IS a model offset --
    // no hunk arithmetic needed). Subtracting the commit's own net position delta
    // (`positionCount(after) - positionCount(before)`) walks that same caret back into the
    // BEFORE-commit doc's offset space, which is exactly where the user's caret sat when
    // composition started IF the edit region sat entirely at-or-before the final caret (true
    // for ordinary typing/composition, where the edit tracks the caret). Measured: a mid-block
    // composition ("Say helo world" -> "Say hello world", net +1 position) previously left
    // undo's restored caret off by exactly that delta (in-block 9 instead of 8, silently, on
    // EVERY mid-block composition -- the end-of-block fixtures in this file's test suite never
    // exercised it because the delta happens to vanish there). Still clamped into
    // `[0, positionCount(before)]` as a FLOOR/CEILING, not as the answer -- the clamp is what
    // keeps a degenerate case safe (never throws), the subtraction is what makes the common
    // case correct.
    const commitOps = (ops: readonly Op[], caretAfter: number, selBefore?: Sel): boolean => {
      if (ops.length === 0) return false;
      const beforeDoc = ctx.getDoc();
      const group = `group-${groupSeq++}`;
      const meta = { origin: "user" as const, agent: alloc.agent, undoGroup: group };
      const txn = tx(meta, ...ops);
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
      const plan = planEdit(doc, alloc, intent, undefined, carveFor(range.lo, range.hi), loop.nextClock()); // no group: commitOps mints its own
      if (!plan) return false;
      return commitOps(plan.txn.ops, plan.caretAfter, range);
    };

    // A focused ce=false island does not reliably produce beforeinput after a Delete or
    // Backspace keydown. Commit its already-resolved atomic selection directly while keeping
    // ordinary text selections on the browser's authoritative beforeinput path.
    // Pin 1: takes the full `Sel` (its one caller already holds the `resolveRange()` result
    // synchronously, see onKeyDown's Backspace/Delete branch below) rather than loose
    // `lo`/`hi`, so a backward-selected atomic island's direction survives into `selBefore`.
    const commitAtomicDelete = (range: Sel): boolean => {
      const doc = ctx.getDoc();
      const group = `group-${groupSeq++}`;
      const plan = planEdit(doc, alloc, { kind: "delete", lo: range.lo, hi: range.hi }, group, carveFor(range.lo, range.hi), loop.nextClock());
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
      const meta = { origin: "user", agent: alloc.agent, undoGroup: group };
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

    // The no-selection fallback, split by what the caller is about to do with it (ADR 021).
    //
    // A CARET may be clamped: it is ephemeral UI state that self-corrects on the next keystroke,
    // and `nearestRenderedOffset` lands it on the pixel it already occupied. CONTENT may not: an
    // insert becomes a permanent, attributed fact in an append-only record, where a misplaced
    // sentence cannot be edited away — only annotated. The covenant is that what I said is what
    // the record holds, and that includes WHERE. So a view filter plus no resolvable selection is
    // a refusal on the content path, with a message naming the condition and the remedy, rather
    // than an `offset N maps to no block` thrown from inside offsetToDomPoint.
    //
    // With no filter installed every model offset is renderable by construction, so the original
    // doc-end fallback stands unchanged — gated, so this cannot silently become a regression.
    const contentFallback = (d: Doc): { lo: number; hi: number } => {
      if (opts?.showBlock !== undefined)
        throw new Error(
          "insertText: no resolvable selection, and this view renders a filtered subset of the document (showBlock) — set a selection before inserting",
        );
      const end = positionCount(d);
      return { lo: end, hi: end };
    };

    // The caret counterpart: clamp to the nearest offset this view can actually address. Falls
    // back to the raw end only when the map holds no blocks at all (an empty projection), where
    // there is no addressable offset to clamp to and nothing will be written anyway.
    const caretFallback = (d: Doc): { lo: number; hi: number } => {
      const end = positionCount(d);
      const near = nearestRenderedOffset(d, map, end) ?? end;
      return { lo: near, hi: near };
    };

    // Programmatic model-authoritative insert (the DX façade's `type` delegates
    // here). Mirrors doMark's plan/apply/commit/syncDom/writeSelection/undo tail.
    // Inserts at the current selection; with NO resolvable selection (e.g. right
    // after mount, before any user caret) it falls back to the doc's LIVE end so
    // `editor.type()` works immediately. One undo unit.
    const insertText = (str: string): void => {
      const doc = ctx.getDoc();
      if (str.length === 0) return;
      const r = resolveRange() ?? contentFallback(doc);
      commitInsertAt(r, str);
    };

    // Commands IN (ADR 017): commit a caller-built op (or ops) through the exact
    // same commit/syncDom/writeSelection/pushUndo/resetBurst tail as doMark and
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
    //     this is the common case for a structural island op (mergeCells/
    //     unmergeCells and friends occupy exactly one root position each,
    //     unaffected by their own internal structural changes, so a caret
    //     anywhere else in the doc is untouched by construction);
    //   - otherwise (the op shrank the doc below the old caret, e.g. a delete
    //     dispatched past it) clamp both endpoints to the new live end, so the
    //     caret lands at a valid, nearby offset rather than a stale one.
    // A no-op dispatch (empty ops array) commits nothing and pushes no undo
    // unit -- mirrors insertText's `str.length === 0` early return.
    const dispatch = (op: Op | readonly Op[], opts?: { select?: Sel }): void => {
      const ops: Op[] = Array.isArray(op) ? [...op] : [op];
      if (ops.length === 0) return;
      const doc = ctx.getDoc();
      // A genuinely empty nested slot is projected with an implicit paragraph purely so it
      // has a visible host. Its synthetic marker is intentionally absent from the Doc, so
      // neither selection resolution nor caretFallback can address it. A seed dispatch is
      // the one valid operation in that state; its pre-selection is the empty range [0,0).
      const before = positionCount(doc) === 0 ? { lo: 0, hi: 0 } : resolveRange() ?? caretFallback(doc);
      const group = `group-${groupSeq++}`;
      const meta = { origin: "user", agent: alloc.agent, undoGroup: group };
      const txn = tx(meta, ...ops);
      ctx.commit(txn, "dispatch");
      syncDom();
      const count = positionCount(ctx.getDoc());
      const clamp = (n: number): number => Math.max(0, Math.min(n, count));
      // `opts.select` is the caller SAYING where the caret belongs, in post-commit
      // offsets. The preserve-or-clamp fallback below is a guess, and once an op
      // changes how many positions precede the caret that guess is only right by
      // luck: the stale offset stays "valid" whenever there is more document after
      // this block, so the caret silently lands in the NEXT one. Measured against a
      // real record 2026-08-01 — a `> ` conversion left the caret one position past
      // where the author was typing, a ```fence five. A caller composing a
      // structural op knows where the caret belongs; nothing in here can.
      // Pin 1's headline site: a conditional where only ONE arm was lossy is the hardest
      // shape to see. `opts.select` and the clamp fallback both reconstruct from scalars;
      // spread the source Sel instead so `backward` rides along in every arm, not just the
      // "preserve `before` verbatim" one that already happened to pass it through.
      const selAfter: Sel = opts?.select
        ? { ...opts.select, lo: clamp(opts.select.lo), hi: clamp(opts.select.hi) }
        : (before.lo <= count && before.hi <= count) ? before : { ...before, lo: clamp(before.lo), hi: clamp(before.hi) };
      writeSelection(selAfter);
      pushUndo({ group, selBefore: before, selAfter });
      redoStack = [];
      resetBurst();
    };

    const toggleTaskCheckbox = (box: HTMLInputElement): void => {
      const blockEl = box.closest("[data-z]");
      if (!(blockEl instanceof HTMLElement) || !hostEl.contains(blockEl)) return;
      const entry = map.blocks.get(blockEl);
      if (entry === undefined) return;
      const doc = ctx.getDoc();
      const off = offsetOf(doc, entry.markerId);
      if (off === null) return;
      const current = attributesAt(doc, off)["checked"];
      if (typeof current !== "boolean") return;
      const before = resolveRange() ?? caretFallback(doc);
      dispatch(addMark(doc, off, off + 1, "checked", alloc.alloc(1)[0]!, !current), { select: before });
    };

    // Question-card tap (Task 6): resolves a click on an option's "Choose this option" button
    // (render.ts's `data-z-option-tap`) into the QUESTION's and the chosen OPTION's own markers,
    // then hands them to `opts.onOptionTap` -- the host mints through its own write door, this
    // closure only ever reads.
    //
    // Deliberately NOT `toggleTaskCheckbox`'s `offsetOf(...) === null` guard, above: it is safe
    // THERE only because the very next line bails unless `attributesAt(...)["checked"]` is a
    // boolean -- an accidental second liveness check riding along with a real one. The tap has
    // no such backstop, and `buildQuestionRuling` (@zettel/marginalia's comments.ts) already
    // owns the one correct liveness test (`isDeleted`), re-resolving each target's offset itself
    // and refusing to mint anything before either target is touched if either block was removed.
    // A caller-side `offsetOf(...) === null` guard here would silently no-op instead of
    // surfacing that refusal -- see that builder's own doc comment ("the CALLER's markerOffset
    // is trusted only as far as isDeleted, then discarded"). The `?? 0` below is exactly that
    // discarding: the offset this closure computes is dead weight to the builder, which
    // re-derives its own from `markerId` the moment it re-proves liveness; kept only because the
    // `RulingTarget` shape names both fields.
    const handleOptionTap = (btn: HTMLElement): void => {
      if (opts?.onOptionTap === undefined) return;
      const optionEl = btn.closest("[data-z]");
      if (!(optionEl instanceof HTMLElement) || !hostEl.contains(optionEl)) return;
      const optionEntry = map.blocks.get(optionEl);
      if (optionEntry === undefined) return;
      const questionEl = optionEl.closest("[data-z-question]");
      if (!(questionEl instanceof HTMLElement) || !hostEl.contains(questionEl)) return;
      const questionEntry = map.blocks.get(questionEl);
      if (questionEntry === undefined) return;

      const doc = ctx.getDoc();
      const before = resolveRange() ?? caretFallback(doc);

      opts.onOptionTap(
        { markerId: questionEntry.markerId, markerOffset: offsetOf(doc, questionEntry.markerId) ?? 0,
          ...(ctx.pathPrefix.length > 0 ? { path: ctx.pathPrefix } : {}) },
        { markerId: optionEntry.markerId, markerOffset: offsetOf(doc, optionEntry.markerId) ?? 0,
          ...(ctx.pathPrefix.length > 0 ? { path: ctx.pathPrefix } : {}) },
        blockTextOf(optionEntry),
      );

      // The caret home, restored by NAME (`before`, captured above this write ever ran) rather
      // than reconstructed from whatever the DOM reports afterward: a real `<button>` steals
      // focus off the contenteditable host on 'mousedown', before this handler ever runs --
      // which would leave the host's own post-write anchor-based restore
      // (`MountHandle.setDoc`'s `debugSnapshotCaretAsAnchor`) with nothing live to snapshot.
      // (Fix round 1 of Task 7's review: this branch used to call `e.preventDefault()` here too,
      // on the theory that it kept the browser from placing a caret in the button. It does not
      // -- `render.ts`'s tap button is `type="button"`, which has no activation behavior for
      // `preventDefault` to cancel; the checkbox branch's own call, just above this one, is NOT
      // the same case, because an `<input type=checkbox>`'s activation behavior IS the toggle.
      // Deleted rather than kept with a corrected comment, since honest text here would just
      // say "cancels nothing.") Safe to restore verbatim: every op `buildQuestionRuling`
      // mints is either a MARK change (touches no position) or an APPEND at the doc's live end
      // (buildComment's thread island), so nothing precedes `before` that this write could have
      // moved.
      //
      // Fix round 1 minor: `count`/`clamp` below are measured against `ctx.getDoc()` -- the
      // PRE-write doc. This is not the same seam `dispatch`'s own comment (mount.ts:1751-1758)
      // warns about ("only right by luck" once an op changes how many positions precede the
      // caret): that comment is about a LOCAL, synchronous commit, where `ctx.getDoc()` at the
      // point of the clamp already reflects the op. Here the write is EXTERNAL (through
      // `Client`/`Writer`, never `dispatch`), and its own re-render is QUEUED behind this
      // click's still-open `loop.runExclusive` frame (Finding 3, fix round 1) -- so `count` is
      // always this block's PRE-write `positionCount`, and since nothing before `before` ever
      // moves (the paragraph above), `before.lo/hi` are always `<= count` already. The clamp is
      // therefore a genuine no-op today, kept only because a caller that ever changed what kind
      // of ops route through this same tail should not silently lose it -- not because it does
      // anything against a post-write doc no line here can see yet.
      const count = positionCount(ctx.getDoc());
      const clamp = (n: number): number => Math.max(0, Math.min(n, count));
      writeSelection(before.lo <= count && before.hi <= count ? before : { ...before, lo: clamp(before.lo), hi: clamp(before.hi) });
    };

    const handleQuestionOther = (btn: HTMLElement): void => {
      if (opts?.onQuestionOther === undefined) return;
      const questionEl = btn.closest<HTMLElement>("[data-z-question]");
      if (questionEl === null || !hostEl.contains(questionEl)) return;
      const slot = [...questionEl.children].find((child): child is HTMLElement =>
        child instanceof HTMLElement && child.getAttribute("data-z-question-other-slot") === "true");
      if (slot === undefined) return;
      const entry = map.blocks.get(questionEl);
      if (entry === undefined) return;
      const doc = ctx.getDoc();
      opts.onQuestionOther({
        markerId: entry.markerId,
        markerOffset: offsetOf(doc, entry.markerId) ?? 0,
        ...(ctx.pathPrefix.length > 0 ? { path: ctx.pathPrefix } : {}),
      }, entry.markerId.agent, slot);
    };

    // The caret's current toggle marks, projected from attributesAt (which
    // returns the FULL Attrs record, including e.g. link) down to just the
    // pending-eligible mark types -- the seed setPendingToggle starts from when
    // there's no pending set active yet (init-from-caret, see the design spec).
    const marksAtCaret = (o: number): PendingMarks => {
      const doc = ctx.getDoc();
      const a = attributesAt(doc, o);
      const out: PendingMarks = {};
      for (const mark of TOGGLE_MARKS) if (a[mark] === true) out[mark] = true;
      return out;
    };

    // Toggles `markType` in the pending set (seeding from the current pending
    // set if one's already active, else from the caret's real marks --
    // init-from-caret) and stores the result. Shared by tryFormat's (keyboard)
    // and toggleMark's (programmatic) collapsed-selection routing below, so a
    // toolbar click and a keyboard gesture over a collapsed caret behave
    // identically. Deliberately does NOT touch the Doc, History, or
    // undo/redo/notify.
    const setPendingToggle = (markType: ToggleMark, caret: number): void => {
      const base = pendingMarks ?? marksAtCaret(caret);
      const next: PendingMarks = { ...base };
      if (next[markType]) delete next[markType];
      else next[markType] = true;
      pendingMarks = Object.keys(next).length > 0 ? next : null;
      pendingCaret = caret;
      // Arm the expected caret at this same offset: a selectionchange that
      // fires here (the DOM Selection hasn't actually moved -- this gesture
      // doesn't call writeCaret) still sees currentCaret() === caret and keeps
      // pending rather than clearing it.
      pendingExpectedCaret = caret;
      notify(); // refresh activeMarks-driven UI (the toolbar)
    };

    // Resolves the model span a format-toggle gesture applies to, tries
    // markIntentOf against it, and -- if there's something to toggle -- routes
    // through the SAME `handled` guard doUndo/doRedo use, so a keydown and a
    // beforeinput for the SAME gesture apply the mark exactly once. Returns
    // whether the gesture was recognized as an actionable format toggle (a
    // real range with something to add/remove) -- the caller preventDefault()s
    // iff this returns true, regardless of whether THIS call was the one that
    // actually invoked doMark (the other signal may have already won the
    // guard); an unrecognized/collapsed gesture is a genuine bail, same
    // contract as intentOf's null case.
    const tryFormat = (markType: ToggleMark, targetRanges: readonly StaticRangeLike[]): boolean => {
      const doc = ctx.getDoc();
      const selRange = readSelectionRange();
      const { range, source } = chooseRange(targetRanges, selRange);
      if (source === "fallback") fallbacks++;
      else if (source === "multi-first") multiRange++;
      if (range === null) return false;
      let lo: number;
      let hi: number;
      try {
        ({ lo, hi } = targetRangeToModel(range, doc, map));
      } catch {
        return false;
      }
      if (lo === hi) {
        // Collapsed selection: store/update the pending mark instead of
        // bailing (markIntentOf would return null here) -- "handled" (the
        // caller preventDefault()s) even though no doc mutation happens. Routed
        // through the SAME exactly-once `handled` guard as the non-collapsed
        // branch below: on a real browser, one Ctrl+B/I gesture fires BOTH a
        // keydown (-> onKeyDown -> tryFormat) and a formatBold/formatItalic
        // beforeinput (-> onInput -> tryFormat) for the SAME gesture. Without
        // this guard, setPendingToggle would run twice -- toggling the pending
        // mark on then immediately back off -- a silent net no-op. The first
        // signal arms the guard and applies the toggle; the second is
        // suppressed but still returns true so its beforeinput is also
        // preventDefault()'d.
        if (!handled) {
          markHandled();
          setPendingToggle(markType, lo);
        }
        return true;
      }
      const intent = markIntentOf(doc, markType, lo, hi);
      if (!intent) return false; // defensive: markIntentOf only returns null for lo===hi, already routed to pending above
      if (!handled) {
        markHandled();
        // Re-entrancy guard (ADR 017 amendment 1): a NATIVE Cmd+B/I reaches
        // `doMark` directly (never through the already-wrapped `toggleMark`
        // MountHandle entry), so this call site is the guard's own seam --
        // wrapping `doMark` itself would double-wrap the API path instead.
        loop.runExclusive(() => doMark(intent));
      }
      return true;
    };

    // Ctrl/Cmd+K: prompt to add/edit/remove a link over the selected range.
    // Keydown-only gesture (no beforeinput counterpart to dedupe against, so
    // this doesn't need chooseRange's targetRanges arm -- the live Selection,
    // via readSelectionRange, is the only span source, same as tryFormat's
    // keydown path). Collapsed selection or no resolvable range -> false, a
    // genuine bail the caller counts; a real range is always "handled" (even a
    // cancel), matching tryFormat's handled-guard contract.
    const tryLink = (): boolean => {
      const doc = ctx.getDoc();
      const r = resolveRange();
      if (r === null) return false;
      const { lo, hi } = r;
      if (hi <= lo) return false; // collapsed -> bail (counted by caller)
      if (handled) return true; // other signal already handled it
      markHandled();
      const current = uniformLinkValue(doc, lo, hi);
      const url = promptFor(current);
      if (url === null) return true; // cancel -> no-op (still "handled")
      const intent: Extract<Intent, { kind: "mark" }> = url.length === 0
        ? { kind: "mark", markType: "link", action: "remove", lo, hi }
        : { kind: "mark", markType: "link", action: "add", lo, hi, value: url };
      // Re-entrancy guard (ADR 017 amendment 1): same reasoning as tryFormat's
      // doMark call above -- Ctrl+K is a native gesture, never routed through
      // the already-wrapped `link` MountHandle entry.
      loop.runExclusive(() => doMark(intent)); // reuse doMark: own group, resetBurst, restore range
      return true;
    };

    // The programmatic mark API (a toolbar's command/query surface): all four
    // methods resolve the CURRENT selection via resolveRange and reuse doMark
    // for the actual commit, so a toolbar click and the equivalent keyboard
    // gesture produce identical transactions.
    const toggleMark = (markType: ToggleMark): void => {
      const doc = ctx.getDoc();
      const r = resolveRange();
      if (r === null) return;
      if (r.hi <= r.lo) {
        // Collapsed selection: same pending-mark routing as tryFormat's
        // keyboard path -- a toolbar Bold click with no selection behaves
        // identically to Ctrl+B.
        setPendingToggle(markType, r.lo);
        return;
      }
      const intent = markIntentOf(doc, markType, r.lo, r.hi); // null if nothing to toggle -> no-op
      if (intent) doMark(intent);
    };

    const link = (url: string | null): void => {
      const r = resolveRange();
      if (r === null || r.hi <= r.lo) return; // no selection / collapsed -> no-op
      const intent: Extract<Intent, { kind: "mark" }> = (url === null || url.length === 0)
        ? { kind: "mark", markType: "link", action: "remove", lo: r.lo, hi: r.hi }
        : { kind: "mark", markType: "link", action: "add", lo: r.lo, hi: r.hi, value: url };
      doMark(intent);
    };

    // Turns the current block into a bullet list, joins it onto a PRECEDING
    // list-item's list, or toggles a list-item back to a top-level paragraph --
    // composed entirely from existing ops (turnInto/indent, plus spliceAt for a
    // brand-new list marker), committed as ONE compound transaction and its own
    // undo unit (fresh group, resetBurst -- same shape as doMark). Anchors for
    // the turnInto/indent MarkChange ops below are built against the PRE-splice
    // `doc` (by anchorAt, called inside turnInto/indent/addMark), but they
    // resolve by PositionId (see anchor.ts), not by offset -- `bi.markerId`
    // itself is never touched by the splice (a splice only ever inserts NEW
    // positions or tombstones existing ones), so those anchors still resolve
    // correctly once `apply` has run the splice first. Tried and verified
    // empirically (see mount.list.test.ts's new-list/join-preceding gates): the
    // single-tx form is sound, no need for an apply-splice-then-mark split.
    // True iff NO OTHER live list-item is parented (effectively) to `listId` --
    // i.e. removing `excludeId` would leave `listId` childless. Counted by
    // EFFECTIVE type/parent (mark ?? field, via infoForMarker) -- NOT the run's
    // own `markerType` field. toggleList's toggle-ON path builds a list-item
    // via turnInto/indent, which are pure MARK ops: the underlying run keeps
    // `markerType: "paragraph"`, and "list-item" exists only as a blockType
    // MARK. Gating on `r.markerType` here would silently exclude every sibling
    // actually produced by toggleList() itself (new-list or join-preceding)
    // from this count, making a list with live mark-parented children look
    // childless and get spliced out from under them (post-review FINDING; see
    // the task report -- regression tests in mount.list.test.ts reproduce this
    // via the real gesture, not a field-parented fixture). Excludes
    // `excludeId` by id and skips tombstones.
    // The list marker (effective type "list" or "ordered-list") whose effective parent is
    // `itemId`, or null if `itemId` has no matching sub-list of its own yet.
    const subListChildOf = (itemId: PositionId, listType: "list" | "ordered-list", doc: Doc = ctx.getDoc()): PositionId | null => {
      for (const r of doc.store.runs()) {
        if (r.kind !== "marker" || r.deleted === true) continue;
        const info = infoForMarker(r.id, doc);
        if (info !== null && info.type === listType && info.parent !== "root" && pidEquals(info.parent, itemId)) return r.id;
      }
      return null;
    };

    // The leaving item's DIRECT child blocks: live markers whose EFFECTIVE parent
    // (infoForMarker, mark ?? field) pid-equals `itemId`, in document order,
    // skipping tombstones. A list-item may own a sub-list and/or (per CONTAINMENT
    // list-item->[paragraph,list]) a child paragraph. Backspace reparents these
    // onto the merge host before deleting the item's marker, so they follow the
    // merged text instead of orphaning (resolveParent would promote an orphan to
    // root, de-nesting a grandchild). `.length > 0` is the old hasChildBlock test.
    const childBlocksOf = (itemId: PositionId): PositionId[] => {
      const doc = ctx.getDoc();
      const out: { id: PositionId; off: number }[] = [];
      for (const rr of doc.store.runs()) {
        if (rr.kind !== "marker" || rr.deleted === true) continue;
        const info = infoForMarker(rr.id);
        if (info === null || info.parent === "root" || !pidEquals(info.parent, itemId)) continue;
        out.push({ id: rr.id, off: info.off });
      }
      out.sort((a, b) => a.off - b.off);
      return out.map((x) => x.id);
    };

    // The block a merged item's text joins: the live marker with the GREATEST
    // offset strictly less than `beforeOff` (the nearest preceding marker). After
    // the leaving item's marker is deleted, its text runs' nearest preceding
    // marker becomes this host -- so it is both the text's merge target AND where
    // the children must re-home to stay with the text. null only if nothing
    // precedes (impossible in the merge case, which requires a preceding sibling).
    const mergeHost = (beforeOff: number): PositionId | null => {
      const doc = ctx.getDoc();
      let best: PositionId | null = null;
      let bestOff = -1;
      for (const rr of doc.store.runs()) {
        if (rr.kind !== "marker" || rr.deleted === true) continue;
        const off = offsetOf(doc, rr.id);
        if (off === null || off >= beforeOff) continue;
        if (off > bestOff) { bestOff = off; best = rr.id; }
      }
      return best;
    };

    // The next block after the caret: the live marker with the SMALLEST offset
    // >= caretOff (via offsetOf, skipping tombstones), read through infoForMarker
    // (EFFECTIVE type/parent). At the END of a block this is the marker that
    // follows its content (off === caretOff); mid-text it's farther (off >
    // caretOff); at doc end it's null. Used by forward Delete to find the block
    // to pull up.
    const nextMarkerAt = (caretOff: number): { markerId: PositionId; off: number; type: string; parent: PositionId | "root" } | null => {
      const doc = ctx.getDoc();
      let bestId: PositionId | null = null;
      let bestOff = Infinity;
      for (const rr of doc.store.runs()) {
        if (rr.kind !== "marker" || rr.deleted === true) continue;
        const off = offsetOf(doc, rr.id);
        if (off === null || off < caretOff) continue;
        if (off < bestOff) { bestOff = off; bestId = rr.id; }
      }
      return bestId === null ? null : infoForMarker(bestId);
    };

    // When a list-item leaves its list `L`: relocate the SAME-list siblings
    // AFTER it into a NEW root `list` marker inserted just before the first of
    // them, so document order = render order (buildForestFromCorrectedParents
    // orders by marker position); and if `L` has NO items BEFORE the leaving
    // one, remove `L` (now childless). Returns the extra ops to append to the
    // un-list tx + the caret shift they contribute. All ops are id-anchored, so
    // building them against the pre-tx `doc` is correct.
    // `doc` (last param, defaulted like infoForMarker above) is the doc these
    // ops get BUILT against -- the probe doc mid-batch, or ctx.getDoc() for a
    // lone call.
    const unlistSplitOps = (leavingId: PositionId, listId: PositionId, leavingOff: number, newListParent?: PositionId, doc: Doc = ctx.getDoc()): { ops: Op[]; caretShift: number } => {
      const trailing: { id: PositionId; off: number }[] = [];
      let hasPre = false;
      for (const rr of doc.store.runs()) {
        if (rr.kind !== "marker" || rr.deleted === true) continue;
        if (pidEquals(rr.id, leavingId)) continue;
        const info = infoForMarker(rr.id, doc);
        if (info === null || info.type !== "list-item" || info.parent === "root" || !pidEquals(info.parent, listId)) continue;
        const off = offsetOf(doc, rr.id)!;
        if (off > leavingOff) trailing.push({ id: rr.id, off });
        else hasPre = true;
      }
      const ops: Op[] = [];
      if (trailing.length > 0) {
        trailing.sort((a, b) => a.off - b.off); // document order (runs() is already ordered; belt-and-suspenders)
        const newListId = alloc.alloc(1)[0]!;
        // new list, inserted just before the first trailing sibling -- i.e. after the leaving item's
        // content, so it renders below the paragraph. This is AFTER the caret, so it contributes NO
        // caret shift. `newListParent` defaults to root (unset parent field): the top-level outdent /
        // toggleList-off case. Callers reparenting the leaving item itself (e.g. outdentItem's sub-list
        // branch) pass `newListParent` = the leaving item's OWN id, so trailing siblings become ITS
        // children instead of stranding at root.
        // The continuation keeps the list's own kind: splitting a numbered list must not turn its
        // second half into bullets.
        const kind = infoForMarker(listId, doc)?.type === "ordered-list" ? "ordered-list" : "list";
        ops.push(spliceAt(doc, trailing[0]!.off, 0, [newListParent ? marker(newListId, kind, {}, newListParent) : marker(newListId, kind)]));
        for (const t of trailing) ops.push(indent(doc, t.id, newListId, alloc.alloc(1)[0]!));
      }
      let caretShift = 0;
      if (!hasPre) {
        // `L` keeps only pre-items; there are none -> childless -> remove it. `L`'s marker sits BEFORE
        // the leaving item's content, so removing it shifts the caret -1.
        ops.push(spliceAt(doc, offsetOf(doc, listId)!, 1, [], undefined, undefined, alloc.alloc(1)[0]!));
        caretShift = -1;
      }
      return { ops, caretShift };
    };

    // True iff list `listId` has a live list-item child whose marker sits BEFORE
    // `beforeOff` in document order -- i.e. the item at `beforeOff` is NOT the
    // first item in its list. Effective type/parent (infoForMarker, mark ??
    // field), skipping tombstones -- the same discipline as unlistSplitOps'
    // pre-items scan. Drives Backspace's outdent-vs-merge decision: NO preceding
    // sibling -> first item -> outdent; else -> merge. NOTE: not "is the block
    // immediately before me my sibling" -- a cousin's deep child can sit
    // immediately before me in document order while I am still the first item in
    // MY list.
    const hasPrecedingSibling = (listId: PositionId, beforeOff: number): boolean => {
      for (const rr of ctx.getDoc().store.runs()) {
        if (rr.kind !== "marker" || rr.deleted === true) continue;
        const info = infoForMarker(rr.id);
        if (info === null || info.type !== "list-item" || info.parent === "root" || !pidEquals(info.parent, listId)) continue;
        if (info.off < beforeOff) return true;
      }
      return false;
    };

    // The nearest PRECEDING list-item whose EFFECTIVE parent is `parentListId`
    // -- the true previous sibling in the same list. NOT the block immediately
    // before us (bi.off-1): a sub-list a cousin/earlier-sibling owns can sit
    // immediately before us in document order while our real sibling is
    // further back (mirrors hasPrecedingSibling's own note above). null = no
    // such sibling (we're the first item in our list). Used by indentItem
    // below in place of the buggy `blockAt(bi.off - 1)` lookup.
    const previousSiblingItem = (parentListId: PositionId, beforeOff: number, doc: Doc = ctx.getDoc()): PositionId | null => {
      let best: { id: PositionId; off: number } | null = null;
      for (const rr of doc.store.runs()) {
        if (rr.kind !== "marker" || rr.deleted === true) continue;
        const info = infoForMarker(rr.id, doc);
        if (info === null || info.type !== "list-item" || info.parent === "root" || !pidEquals(info.parent, parentListId)) continue;
        if (info.off < beforeOff && (best === null || info.off > best.off)) best = { id: rr.id, off: info.off };
      }
      return best ? best.id : null;
    };

    const toggleList = (): void => {
      const doc = ctx.getDoc();
      const r = resolveRange();
      if (r === null) return;
      const bi = blockInfo(r.lo);
      if (bi === null) return;
      const group = `group-${groupSeq++}`;
      const meta = { origin: "user", agent: alloc.agent, undoGroup: group };
      let ops: Op[];
      let caretShift = 0;
      if (bi.type === "list-item") {
        // toggle OFF: leave the list -> a root paragraph. Any SAME-list
        // siblings that come AFTER this item (in document order) get relocated
        // into a NEW list marker inserted just before them, so document order
        // still matches render order (buildForestFromCorrectedParents orders
        // siblings by marker position) -- otherwise the whole remaining list
        // would render first, teleporting this item's paragraph below it (the
        // reported bug; see unlistSplitOps above). If this item had no
        // preceding same-list siblings, the original `list` marker is now
        // childless and is ALSO spliced out in this SAME compound tx -- a
        // childless `list` is NOT elided by the projection (segment.ts emits
        // every marker regardless of children, render.ts renders `list` -> <ul>
        // + a <br> filler), so leaving it behind strands a visible, empty
        // <ul><br></ul> on screen (post-review FINDING; see the task report).
        const listId = bi.parent; // a list-item's parent is always the list's marker id (never "root")
        ops = [turnInto(doc, bi.markerId, "paragraph", alloc.alloc(1)[0]!), indent(doc, bi.markerId, "root", alloc.alloc(1)[0]!)];
        if (listId !== "root") {
          const un = unlistSplitOps(bi.markerId, listId, bi.off);
          ops.push(...un.ops);
          caretShift = un.caretShift;
        }
      } else {
        // toggle ON: join a compatible preceding bullet list, else insert a new list marker.
        // Any compatible list immediately after this paragraph is folded into the same target
        // in this transaction, so removing the prose gap cannot strand adjacent <ul>s.
        const neighbors = adjacentCompatibleLists(doc, bi.markerId, "bullet");
        let listId: PositionId;
        if (neighbors.previous !== null) {
          listId = neighbors.previous;
          ops = [turnInto(doc, bi.markerId, "list-item", alloc.alloc(1)[0]!), indent(doc, bi.markerId, listId, alloc.alloc(1)[0]!)];
        } else {
          listId = alloc.alloc(1)[0]!;
          // insert a `list` container marker just before this block's marker; the marks below
          // reference bi.markerId by ID (stable across the splice), so order is fine.
          ops = [spliceAt(doc, bi.off, 0, [marker(listId, "list")]), turnInto(doc, bi.markerId, "list-item", alloc.alloc(1)[0]!), indent(doc, bi.markerId, listId, alloc.alloc(1)[0]!)];
          caretShift = 1; // the inserted list marker shifts every later position +1
        }
        for (const following of neighbors.following) ops.push(...mergeListIntoOps(doc, following, listId, alloc));
      }
      const txn = tx(meta, ...ops);
      ctx.commit(txn, "edit");
      syncDom();
      // Pin 1 (review round 2, Important 1): this is a pure TRANSLATION of `r` -- same width,
      // same which-end-is-anchor, just shifted by the structural caretShift -- so `backward`
      // must ride along into the LIVE write, not just into the undo unit. Spreading `r` first
      // means the override only ever touches `lo`/`hi`. Proven live-broken before this fix:
      // mount a doc, `setBaseAndExtent(t,6,t,2)` (backward [2,6)), call toggleList() -> the live
      // selection came back forward (anchorOffset < focusOffset), even though undo/redo already
      // round-tripped `backward` correctly through `pushUndo`'s `selBefore: r`.
      const selAfter: Sel = { ...r, lo: r.lo + caretShift, hi: r.hi + caretShift };
      writeSelection(selAfter);
      pushUndo({ group, selBefore: r, selAfter });
      redoStack = [];
      resetBurst();
    };

    // Turns the block at the current caret/selection into `type` (e.g.
    // "paragraph" <-> "heading") -- the newsprint surface's heading-keybinding
    // seam (Task 22). Same compound-single-tx shape as toggleList above (one
    // `turnInto` MARK op, one group, one undo unit): resolveRange -> blockInfo
    // -> tx -> ctx.commit -> syncDom -> writeSelection -> pushUndo -> clear
    // redoStack -> resetBurst. No-op (bailed++) when there's no resolvable
    // selection or no block owns it -- the same "controlled no-op, not a
    // throw" discipline every other MountHandle entry point uses. Unlike
    // toggleList, this never touches list containment (indent/unlist) -- the
    // caller decides both directions (heading -> paragraph is just another
    // `type` value, not a distinct code path here); the caret/selection is
    // preserved verbatim (turnInto never changes positionCount, so no shift).
    const setBlockType = (type: string): void => {
      const r = resolveRange();
      if (r === null) { bailed++; return; }
      const roots = selectedBlocks(r.lo, r.hi);
      if (roots.length === 0) { bailed++; return; }
      if (type === "list-item") {
        setSelectedListItems(r);
        return;
      }
      let probe = ctx.getDoc();
      const allOps: Op[] = [];
      let caretShift = 0;
      for (const id of roots) {
        const info = infoForMarker(id, probe);
        if (info === null || info.type === type) continue;
        const ops: Op[] = [turnInto(probe, id, type, alloc.alloc(1)[0]!)];
        if (info.type === "list-item") {
          ops.push(indent(probe, id, "root", alloc.alloc(1)[0]!));
          if (info.parent !== "root") {
            const un = unlistSplitOps(id, info.parent, info.off, undefined, probe);
            ops.push(...un.ops);
            if (roots.length === 1) caretShift = un.caretShift;
          }
        }
        allOps.push(...ops);
        probe = advanceProbe(probe, ops);
      }
      if (allOps.length === 0) return; // already this type -- no-op, no empty tx
      const group = `group-${groupSeq++}`;
      const meta = { origin: "user", agent: alloc.agent, undoGroup: group };
      const txn = tx(meta, ...allOps);
      ctx.commit(txn, "edit");
      syncDom();
      let selAfter: Sel;
      if (roots.length === 1 && r.lo === r.hi) {
        // This branch is collapsed-only (`r.lo === r.hi`), so `r` never carries `backward`
        // here today -- spread anyway (Important 1, review round 2): uniform treatment across
        // all five list-structure commands, not a per-branch reachability argument, and it
        // costs nothing since the spread is a no-op when the field is absent.
        selAfter = { ...r, lo: r.lo + caretShift, hi: r.hi + caretShift };
      } else {
        // Promoted from deferred (review round 3): this EXPANDS to a fresh span (content-start
        // of the first root to content-end of the last), not a translation of `r` -- but it is
        // still the same user gesture, re-anchored after a structural batch, so `backward`
        // still belongs to it. Spreading `r` first (same idiom as the single-root branch above)
        // means the override only ever touches `lo`/`hi`; the `firstOff === null` fallback is a
        // caret (`r.lo` for both ends), correctly left without it.
        const firstOff = offsetOf(ctx.getDoc(), roots[0]!);
        selAfter = firstOff === null ? { lo: r.lo, hi: r.lo } : { ...r, lo: firstOff + 1, hi: contentEndOf(roots[roots.length - 1]!) };
      }
      writeSelection(selAfter);
      // Pin 1: `r` already carries `backward` (from resolveRange()); pass it through.
      pushUndo({ group, selBefore: r, selAfter });
      redoStack = [];
      resetBurst();
    };

    // Ops to indent list-item `markerId` ONE level, built against `doc` -- a
    // probe doc mid-batch (indentItem below), or ctx.getDoc() for a lone call.
    // PURE: never commits, just returns the ops (+ the caret shift they'd
    // contribute if this were the only item moving). This is exactly the old
    // indentItem's single-item body, parameterized on markerId/doc instead of
    // closing over resolveRange()/blockInfo() directly -- nests the item into
    // a SUB-LIST under its previous SIBLING (same effective parent list),
    // either JOINING that sibling's existing sub-list or inserting a brand-new
    // one (a `list-item` can't hold a `list-item` directly -- CONTAINMENT:
    // list-item -> [paragraph, list]). null = can't indent: no previous
    // sibling (this item is first in its list), or `markerId` isn't a live
    // list-item at all.
    const indentOne = (markerId: PositionId, doc: Doc): { ops: Op[]; caretShift: number } | null => {
      const info = infoForMarker(markerId, doc);
      if (info === null || info.type !== "list-item") return null;
      // `info.parent` is never "root" here: a list-item's parent is always a
      // real list marker (see outdentOne's own note below).
      const prev = previousSiblingItem(info.parent as PositionId, info.off, doc);
      if (prev === null) return null;
      const parentList = info.parent === "root" ? null : infoForMarker(info.parent as PositionId, doc);
      const listType = parentList?.type === "ordered-list" ? "ordered-list" : "list";
      const existingSubList = subListChildOf(prev, listType, doc);
      if (existingSubList !== null) {
        return { ops: [indent(doc, markerId, existingSubList, alloc.alloc(1)[0]!)], caretShift: 0 }; // join prev's sub-list
      }
      const subListId = alloc.alloc(1)[0]!;
      const ops = [spliceAt(doc, info.off, 0, [marker(subListId, listType, {}, prev)]), indent(doc, markerId, subListId, alloc.alloc(1)[0]!)];
      return { ops, caretShift: 1 }; // inserted sub-list marker shifts later positions +1
    };

    // Ops to outdent list-item `markerId` ONE level, doc/id-parameterized
    // mirror of indentOne above -- exactly the old outdentItem's single-item
    // body. Two cases, told apart by the item's LIST's OWN parent (LP, via
    // infoForMarker on L = the item's list marker):
    //   - LP is a list-item (L is a SUB-list): reparent the item to LP's own
    //     parent list (the grandparent), making it a SIBLING of LP -- pure
    //     `indent`, no turnInto (it's still a list-item, just one level up).
    //   - LP is "root" (L is a TOP-level list): same shape as toggleList's
    //     toggle-OFF path -- item -> root paragraph (turnInto + indent("root")).
    // Either way, any SAME-list siblings that come AFTER the item (in document
    // order) are relocated via unlistSplitOps so document order still matches
    // render order -- otherwise they'd strand behind and render ABOVE the
    // outdented item (BUG B). The two cases differ only in WHERE those
    // trailing siblings land: the sub-list case passes the outdented item's
    // own id as `newListParent` (they become ITS children); the top-level case
    // uses the default (a new root list, same as toggleList's OFF path). And
    // if removing this item leaves `L` childless, unlistSplitOps' own `!hasPre`
    // check splices the now-empty `L` marker out in the SAME compound tx so no
    // orphaned empty <ul> is left on screen. null = `markerId` isn't a live
    // list-item (defensive -- every reachable list-item has a real list
    // parent, per infoForMarker's own invariant, so outdenting itself never
    // otherwise fails).
    const outdentOne = (markerId: PositionId, doc: Doc): { ops: Op[]; caretShift: number } | null => {
      const info = infoForMarker(markerId, doc);
      if (info === null || info.type !== "list-item" || info.parent === "root") return null;
      const L = info.parent as PositionId; // the item's list marker id
      const lInfo = infoForMarker(L, doc);
      const LP = lInfo ? lInfo.parent : "root"; // the list's own parent: a list-item (sub-list) or root
      let ops: Op[]; let caretShift = 0;
      if (LP !== "root") {
        // sub-list case: LP is a list-item; reparent item to LP's parent list (the grandparent list),
        // becoming a sibling of LP. Same-sublist siblings that come AFTER the item (in document order)
        // must follow it as ITS OWN children -- mirrors the top-level branch below via unlistSplitOps,
        // passing the outdented item's own id as `newListParent` instead of the default (root). Without
        // this, trailing siblings strand under LP and render ABOVE the outdented item (BUG B). The
        // now-empty `L` (if the item was its only pre-child) is removed by unlistSplitOps' own
        // `!hasPre` cleanup -- no separate childless-check needed.
        const lpInfo = infoForMarker(LP, doc);
        const grandparentList: PositionId | "root" = lpInfo ? lpInfo.parent : "root";
        ops = [indent(doc, markerId, grandparentList, alloc.alloc(1)[0]!)];
        const un = unlistSplitOps(markerId, L, info.off, markerId, doc);
        ops.push(...un.ops);
        caretShift = un.caretShift;
      } else {
        // top-level: item -> root paragraph (same as toggleList off), splitting
        // any SAME-list siblings that come AFTER it into a new list marker so
        // document order still matches render order -- see unlistSplitOps.
        ops = [turnInto(doc, markerId, "paragraph", alloc.alloc(1)[0]!), indent(doc, markerId, "root", alloc.alloc(1)[0]!)];
        const un = unlistSplitOps(markerId, L, info.off, undefined, doc);
        ops.push(...un.ops);
        caretShift = un.caretShift;
      }
      return { ops, caretShift };
    };

    // The selected list-item markers in [lo,hi], reduced to their ROOTS. Two
    // parts:
    //  1. COLLECT: blockAt(lo)'s own block (blockAt's strictly-preceding
    //     lookup -- exactly what the pre-batch single-item path used via
    //     blockInfo(r.lo), so a collapsed caret mid-item still resolves to
    //     THAT item even though the marker's own offset sits before `lo`),
    //     plus every list-item marker positioned in (lo, hi) -- STRICTLY
    //     inside the selection's exclusive content span (a later item the
    //     selection's end has reached INTO). A marker sitting exactly at
    //     off === hi is the NEXT sibling, none of whose content is selected,
    //     so it is excluded, not collected.
    //  2. REDUCE to roots: drop any collected item whose effective
    //     parent-chain passes through ANOTHER collected item -- its
    //     descendants follow automatically (indentOne/outdentOne move a
    //     subtree as a unit via a single mark change on the subtree's own
    //     root), so re-processing them separately would double-move them.
    // Returned in document order.
    const selectedRootItems = (lo: number, hi: number): PositionId[] => {
      const doc = ctx.getDoc();
      const items: { id: PositionId; off: number }[] = [];
      const seen = new Set<string>();
      const key = (id: PositionId): string => `${id.agent}:${id.counter}`;
      const addIfListItem = (markerId: PositionId | null): void => {
        if (markerId === null || seen.has(key(markerId))) return;
        const info = infoForMarker(markerId, doc);
        if (info === null || info.type !== "list-item") return;
        seen.add(key(markerId));
        items.push({ id: markerId, off: info.off });
      };
      addIfListItem(doc.store.blockAt(lo));
      for (const rr of doc.store.runs()) {
        if (rr.kind !== "marker" || rr.deleted === true) continue;
        const off = offsetOf(doc, rr.id);
        // `hi` is the EXCLUSIVE content boundary: a marker sitting exactly at
        // off === hi is the NEXT sibling, none of whose content is selected
        // (e.g. selecting only item b's full text in [a,b,c] yields hi === c's
        // marker offset) -- so it must be excluded here, not just off > hi.
        if (off === null || off <= lo || off >= hi) continue;
        addIfListItem(rr.id);
      }
      items.sort((a, b) => a.off - b.off);
      const idSet = new Set(items.map((it) => key(it.id)));
      // True iff some ANCESTOR list-item of `id` (its list's effective
      // parent, that list's effective parent, ...) is itself in `idSet`.
      const hasSelectedAncestor = (id: PositionId): boolean => {
        let cur = infoForMarker(id, doc);
        for (;;) {
          if (cur === null || cur.parent === "root") return false;
          const listInfo = infoForMarker(cur.parent, doc); // the containing `list` marker
          if (listInfo === null || listInfo.parent === "root") return false;
          const ancestorItem = listInfo.parent as PositionId; // the list's own effective parent: a list-item
          if (idSet.has(key(ancestorItem))) return true;
          cur = infoForMarker(ancestorItem, doc);
        }
      };
      return items.filter((it) => !hasSelectedAncestor(it.id)).map((it) => it.id);
    };

    const selectedBlocks = (lo: number, hi: number): PositionId[] => {
      const doc = ctx.getDoc();
      const items: { id: PositionId; off: number }[] = [];
      const seen = new Set<string>();
      const key = (id: PositionId): string => `${id.agent}:${id.counter}`;
      const add = (markerId: PositionId | null): void => {
        if (markerId === null || seen.has(key(markerId))) return;
        const info = infoForMarker(markerId, doc);
        if (info === null || info.type === "list" || info.type === "ordered-list") return;
        seen.add(key(markerId));
        items.push({ id: markerId, off: info.off });
      };
      add(doc.store.blockAt(lo));
      for (const rr of doc.store.runs()) {
        if (rr.kind !== "marker" || rr.deleted === true) continue;
        const off = offsetOf(doc, rr.id);
        if (off === null || off <= lo || off >= hi) continue;
        add(rr.id);
      }
      items.sort((a, b) => a.off - b.off);
      const idSet = new Set(items.map((it) => key(it.id)));
      const hasSelectedAncestor = (id: PositionId): boolean => {
        let cur = infoForMarker(id, doc);
        for (;;) {
          if (cur === null || cur.parent === "root") return false;
          if (idSet.has(key(cur.parent))) return true;
          cur = infoForMarker(cur.parent, doc);
        }
      };
      return items.filter((it) => !hasSelectedAncestor(it.id)).map((it) => it.id);
    };

    const details = (): void => {
      const r = resolveRange();
      if (r === null || r.lo === r.hi) { bailed++; return; }
      const doc = ctx.getDoc();
      const selected = selectedBlocks(r.lo, r.hi).map((id) => infoForMarker(id, doc));
      if (selected.some((info) => info === null)) { bailed++; return; }
      const blocks = selected as BlockInfo[];
      const firstParent = blocks[0]?.parent;
      if (firstParent === undefined) { bailed++; return; }
      let parent: PositionId | "root" = firstParent;
      const childUnder = (block: BlockInfo, candidate: PositionId | "root"): BlockInfo | null => {
        let child = block;
        while (candidate === "root"
          ? child.parent !== "root"
          : child.parent === "root" || !pidEquals(child.parent, candidate)) {
          if (child.parent === "root") return null;
          const next = infoForMarker(child.parent, doc);
          if (next === null) return null;
          child = next;
        }
        return child;
      };
      let roots = blocks.map((block) => childUnder(block, parent));
      while (roots.some((root) => root === null)) {
        if (parent === "root") { bailed++; return; }
        const parentInfo = infoForMarker(parent, doc);
        if (parentInfo === null) { bailed++; return; }
        parent = parentInfo.parent;
        roots = blocks.map((block) => childUnder(block, parent));
      }
      const parentType = parent === "root" ? "root" : infoForMarker(parent, doc)?.type;
      const unique = [...new Map((roots as BlockInfo[]).map((root) => [`${root.markerId.agent}:${root.markerId.counter}`, root])).values()];
      if (parentType === undefined || !canContain(parentType, "details") || unique.some((info) => !canContain("details", info.type))) {
        bailed++;
        return;
      }
      const ordered = unique.sort((a, b) => a.off - b.off);
      const summary = "Details";
      const detailsId = alloc.alloc(1)[0]!;
      const summaryId = alloc.alloc(summary.length)[0]!;
      const at = ordered[0]!.off;
      dispatch([
        spliceAt(doc, at, 0, [marker(detailsId, "details", {}, parent === "root" ? undefined : parent), text(summaryId, summary)]),
        ...ordered.map((root) => indent(doc, root.markerId, detailsId, alloc.alloc(1)[0]!)),
      ], { select: { lo: at + 1, hi: at + 1 + summary.length } });
    };

    // The offset just past `markerId`'s OWN inline content (its content-end):
    // the next live marker's own offset (a block's content is exactly the run
    // of positions between its marker and the next one, whatever that next
    // marker is -- a child block or the next sibling; see selection.ts's
    // OffsetMap construction), or positionCount(doc) at the very end of the
    // document. Used only for restoring a multi-item selection's `hi`
    // endpoint after a batch (below) -- NOT on any single-item path.
    const contentEndOf = (markerId: PositionId): number => {
      const doc = ctx.getDoc();
      const off = offsetOf(doc, markerId);
      if (off === null) return positionCount(doc);
      const next = nextMarkerAt(off + 1);
      return next ? next.off : positionCount(doc);
    };

    // Pin 1 (second drop channel): typed `Sel`, not the structural `{ lo, hi }` its only two
    // callers (setBlockType, todoList) used to pass -- both pass their own `resolveRange()`
    // result straight through, so `r` already carries `backward` at runtime; the old
    // structural type just hid it from anyone reading this signature.
    const setSelectedListItems = (r: Sel, checked?: boolean): void => {
      const roots = selectedBlocks(r.lo, r.hi);
      if (roots.length === 0) { bailed++; return; }
      let probe = ctx.getDoc();
      const allOps: Op[] = [];
      let caretShift = 0;
      const family: ListFamily = checked === undefined ? "bullet" : "task";
      for (const id of roots) {
        const info = infoForMarker(id, probe);
        if (info === null) continue;
        const ops: Op[] = [];
        if (info.type !== "list-item") {
          const neighbors = adjacentCompatibleLists(probe, id, family);
          let listId = neighbors.previous;
          if (listId !== null) {
            ops.push(turnInto(probe, id, "list-item", alloc.alloc(1)[0]!));
            ops.push(indent(probe, id, listId, alloc.alloc(1)[0]!));
          }
          if (ops.length === 0) {
            listId = alloc.alloc(1)[0]!;
            ops.push(spliceAt(probe, info.off, 0, [marker(listId, "list")]));
            ops.push(turnInto(probe, id, "list-item", alloc.alloc(1)[0]!));
            ops.push(indent(probe, id, listId, alloc.alloc(1)[0]!));
            if (roots.length === 1) caretShift = 1;
          }
          for (const following of neighbors.following) ops.push(...mergeListIntoOps(probe, following, listId!, alloc));
        }
        if (checked !== undefined) {
          const currentInfo = infoForMarker(id, probe);
          if (currentInfo !== null && typeof attributesAt(probe, currentInfo.off)["checked"] !== "boolean") {
            ops.push(addMark(probe, currentInfo.off, currentInfo.off + 1, "checked", alloc.alloc(1)[0]!, checked));
          }
        }
        if (ops.length === 0) continue;
        allOps.push(...ops);
        probe = advanceProbe(probe, ops);
      }
      if (allOps.length === 0) return;
      const group = `group-${groupSeq++}`;
      const meta = { origin: "user", agent: alloc.agent, undoGroup: group };
      const txn = tx(meta, ...allOps);
      ctx.commit(txn, "edit");
      syncDom();
      let selAfter: Sel;
      if (roots.length === 1 && r.lo === r.hi) {
        // Collapsed-only branch (`r.lo === r.hi`); see setBlockType's identical comment above.
        selAfter = { ...r, lo: r.lo + caretShift, hi: r.hi + caretShift };
      } else {
        // Promoted from deferred (review round 3): this EXPANDS to a fresh span (content-start
        // of the first root to content-end of the last), not a translation of `r` -- but it is
        // still the same user gesture, re-anchored after a structural batch, so `backward`
        // still belongs to it. Spreading `r` first (same idiom as the single-root branch above)
        // means the override only ever touches `lo`/`hi`; the `firstOff === null` fallback is a
        // caret (`r.lo` for both ends), correctly left without it.
        const firstOff = offsetOf(ctx.getDoc(), roots[0]!);
        selAfter = firstOff === null ? { lo: r.lo, hi: r.lo } : { ...r, lo: firstOff + 1, hi: contentEndOf(roots[roots.length - 1]!) };
      }
      writeSelection(selAfter);
      // Pin 1: `r` already carries `backward` (from resolveRange()); pass it through.
      pushUndo({ group, selBefore: r, selAfter });
      redoStack = [];
      resetBurst();
    };

    const todoList = (): void => {
      const r = resolveRange();
      if (r === null) { bailed++; return; }
      setSelectedListItems(r, false);
    };

    // Tab: indents the SELECTED list-item(s) one level each -- a lone caret is
    // the degenerate 1-root case of the same batch, byte-identical to the old
    // single-item path (same ops, same caret math). `roots` (selectedRootItems
    // above) are processed in DOCUMENT order against an evolving PROBE doc, so
    // e.g. indenting item 2 under item 1 is visible to item 3's own lookup
    // (item 3 may then join item 1's now-existing sub-list, or nest under item
    // 2 if item 2 became its true previous sibling) -- exactly what indenting
    // each item one at a time, in order, would produce. A root that can't move
    // (e.g. the very first item in a selection spanning an entire list) is
    // SKIPPED, not fatal -- only bail (bailed++) if NONE of the roots moved.
    // Committed as ONE compound tx / ONE undo unit regardless of root count.
    const indentItem = (): void => {
      const r = resolveRange();
      if (r === null) return;
      const roots = selectedRootItems(r.lo, r.hi);
      if (roots.length === 0) { bailed++; return; }
      let probe = ctx.getDoc();
      const allOps: Op[] = [];
      let lastCaretShift = 0;
      let moved = 0;
      for (const id of roots) {
        const res = indentOne(id, probe);
        if (res === null) continue;
        allOps.push(...res.ops);
        probe = advanceProbe(probe, res.ops);
        lastCaretShift = res.caretShift;
        moved++;
      }
      if (moved === 0) { bailed++; return; }
      const group = `group-${groupSeq++}`;
      const meta = { origin: "user", agent: alloc.agent, undoGroup: group };
      const txn = tx(meta, ...allOps);
      ctx.commit(txn, "edit"); syncDom();
      let selAfter: Sel;
      if (roots.length === 1) {
        // degenerate 1-root batch: byte-identical to the pre-batch single-item
        // path (r.lo/r.hi shifted by the ONE item's own caretShift). UNLIKE
        // setBlockType/setSelectedListItems's sibling branch, this one is NOT
        // collapsed-guarded -- a real non-collapsed single-item selection (e.g.
        // Tab over one fully-selected list item) reaches it, so `r`'s `backward`
        // is live here (Important 1, review round 2: proven flipping forward
        // pre-fix, the same way toggleList's unconditional write did).
        selAfter = { ...r, lo: r.lo + lastCaretShift, hi: r.hi + lastCaretShift };
      } else {
        // multi-root: span the same root items post-batch -- content-start of
        // the first root to content-end of the last (both ids resolved fresh
        // via offsetOf/contentEndOf now that the batch has committed; ops are
        // id-anchored so the roots' own marker ids are still live). Falls back
        // to a caret at r.lo if a root id somehow no longer resolves.
        // Promoted from deferred (review round 3): this EXPANDS to a fresh span (content-start
        // of the first root to content-end of the last), not a translation of `r` -- but it is
        // still the same user gesture, re-anchored after a structural batch, so `backward`
        // still belongs to it. Spreading `r` first (same idiom as the single-root branch above)
        // means the override only ever touches `lo`/`hi`; the `firstOff === null` fallback is a
        // caret (`r.lo` for both ends), correctly left without it.
        const firstOff = offsetOf(ctx.getDoc(), roots[0]!);
        selAfter = firstOff === null ? { lo: r.lo, hi: r.lo } : { ...r, lo: firstOff + 1, hi: contentEndOf(roots[roots.length - 1]!) };
      }
      writeSelection(selAfter);
      // Pin 1: `r` already carries `backward` (from resolveRange()); pass it through.
      pushUndo({ group, selBefore: r, selAfter });
      redoStack = []; resetBurst();
    };

    // Shift+Tab: outdents the SELECTED list-item(s) one level each -- the
    // batched inverse of indentItem above, same shape but roots process in
    // REVERSE document order (outdenting the LAST selected item first keeps
    // every earlier root's own offsets/ids stable for its own lookup, and
    // mirrors how unlistSplitOps already reasons about trailing siblings
    // per-item). Selection restoration still spans the roots in DOCUMENT
    // order (first to last), independent of processing order.
    const outdentItem = (): void => {
      const r = resolveRange();
      if (r === null) return;
      const roots = selectedRootItems(r.lo, r.hi);
      if (roots.length === 0) { bailed++; return; }
      let probe = ctx.getDoc();
      const allOps: Op[] = [];
      let lastCaretShift = 0;
      let moved = 0;
      for (let i = roots.length - 1; i >= 0; i--) {
        const res = outdentOne(roots[i]!, probe);
        if (res === null) continue;
        allOps.push(...res.ops);
        probe = advanceProbe(probe, res.ops);
        lastCaretShift = res.caretShift;
        moved++;
      }
      if (moved === 0) { bailed++; return; }
      const group = `group-${groupSeq++}`;
      const meta = { origin: "user", agent: alloc.agent, undoGroup: group };
      const txn = tx(meta, ...allOps);
      ctx.commit(txn, "edit"); syncDom();
      let selAfter: Sel;
      if (roots.length === 1) {
        // Not collapsed-guarded, same as indentItem's identical branch above -- a real
        // non-collapsed single-item selection reaches this translation (Important 1).
        selAfter = { ...r, lo: r.lo + lastCaretShift, hi: r.hi + lastCaretShift };
      } else {
        // Promoted from deferred (review round 3): this EXPANDS to a fresh span (content-start
        // of the first root to content-end of the last), not a translation of `r` -- but it is
        // still the same user gesture, re-anchored after a structural batch, so `backward`
        // still belongs to it. Spreading `r` first (same idiom as the single-root branch above)
        // means the override only ever touches `lo`/`hi`; the `firstOff === null` fallback is a
        // caret (`r.lo` for both ends), correctly left without it.
        const firstOff = offsetOf(ctx.getDoc(), roots[0]!);
        selAfter = firstOff === null ? { lo: r.lo, hi: r.lo } : { ...r, lo: firstOff + 1, hi: contentEndOf(roots[roots.length - 1]!) };
      }
      writeSelection(selAfter);
      // Pin 1: `r` already carries `backward` (from resolveRange()); pass it through.
      pushUndo({ group, selBefore: r, selAfter });
      redoStack = []; resetBurst();
    };

    // Backspace at a block's content-start: merge it into the block visually above by deleting
    // its OWN marker (a 1-wide splice). The
    // block's text runs stay in the sequence; their nearest preceding marker
    // becomes the previous block -> the merge. Caret lands at the join
    // (bi.off = r.lo - 1, the previous block's content end). One undo unit;
    // mirrors outdentItem's commit/caret/undoStack/resetBurst tail. Callers only use this for a
    // childless block with a valid visual predecessor.
    const mergeIntoPrevious = (bi: { markerId: PositionId; off: number }, r: { lo: number; hi: number }): void => {
      const doc = ctx.getDoc();
      const group = `group-${groupSeq++}`;
      const meta = { origin: "user", agent: alloc.agent, undoGroup: group };
      const txn = tx(meta, spliceAt(doc, bi.off, 1, [], undefined, undefined, alloc.alloc(1)[0]!));
      ctx.commit(txn, "edit"); syncDom();
      const after = { lo: r.lo - 1, hi: r.lo - 1 };
      writeSelection(after);
      pushUndo({ group, selBefore: { lo: r.lo, hi: r.hi }, selAfter: after });
      redoStack = []; resetBurst();
    };

    // Backspace-merge of a later list-item that OWNS child blocks: reparent each
    // child (a sub-list and/or a child paragraph) onto the merge host `host`,
    // THEN delete the leaving item's marker -- so the children follow the merged
    // text under the host and nothing orphans/de-nests. One tx, one undo unit.
    // The indent ops are mark changes (they occupy NO positions), so the only
    // offset shift is the 1-wide marker delete: caret lands at the join
    // (r.lo - 1 = bi.off), identical to the flat mergeIntoPrevious. `host` is
    // always a list-item in the gesture-reachable universe (see the onKeyDown
    // guard), which can contain both a list and a paragraph -> no de-nest.
    const mergeWithChildren = (bi: { markerId: PositionId; off: number }, r: { lo: number; hi: number }, kids: PositionId[], host: PositionId): void => {
      const doc = ctx.getDoc();
      const group = `group-${groupSeq++}`;
      const meta = { origin: "user", agent: alloc.agent, undoGroup: group };
      const ops: Op[] = kids.map((k) => indent(doc, k, host, alloc.alloc(1)[0]!));
      ops.push(spliceAt(doc, bi.off, 1, [], undefined, undefined, alloc.alloc(1)[0]!));
      const txn = tx(meta, ...ops);
      ctx.commit(txn, "edit"); syncDom();
      const after = { lo: r.lo - 1, hi: r.lo - 1 };
      writeSelection(after);
      pushUndo({ group, selBefore: { lo: r.lo, hi: r.hi }, selAfter: after });
      redoStack = []; resetBurst();
    };

    // Forward Delete at the END of list-item `x`: pull the next block `y` up into
    // `x` by reparenting `y`'s children onto `x` (always the host -- after `y`'s
    // marker is deleted, `y`'s text's nearest preceding marker is `x`, since
    // nothing lies between `x`'s text and `y`) and deleting `y`'s marker. `x` is
    // a list-item -> contains list+paragraph, so reparenting is always valid (no
    // host-type gate). The caret is UNCHANGED (caretShift 0): `y`'s marker sits
    // at r.lo, AFTER the caret, so deleting it doesn't move the caret -- it stays
    // at the join. One tx, one undo unit; mirrors mergeWithChildren's tail.
    const mergeForward = (x: { markerId: PositionId }, y: { markerId: PositionId; off: number }, r: { lo: number; hi: number }): void => {
      const doc = ctx.getDoc();
      const group = `group-${groupSeq++}`;
      const meta = { origin: "user", agent: alloc.agent, undoGroup: group };
      const kids = childBlocksOf(y.markerId);
      const ops: Op[] = kids.map((k) => indent(doc, k, x.markerId, alloc.alloc(1)[0]!));
      ops.push(spliceAt(doc, y.off, 1, [], undefined, undefined, alloc.alloc(1)[0]!));
      const txn = tx(meta, ...ops);
      ctx.commit(txn, "edit"); syncDom();
      const after = { lo: r.lo, hi: r.lo };
      writeSelection(after);
      pushUndo({ group, selBefore: { lo: r.lo, hi: r.hi }, selAfter: after });
      redoStack = []; resetBurst();
    };

    const activeMarks = (): ActiveMarks => {
      const doc = ctx.getDoc();
      const out: ActiveMarks = {};
      const r = resolveRange();
      if (r === null) return Object.freeze(out);
      // blockType is orthogonal to bold/italic/link and to the pending-toggle
      // machinery below (a bold/italic pending toggle never touches blockType),
      // so it's read straight from the caret's block via blockInfo, at the
      // selection start (r.lo), and folded into EVERY return below including
      // the pending-override branch.
      //
      // FINDING (deviates from the brief's literal `if (bi) out.blockType =
      // bi.type` -- see the task report): bi is non-null for virtually every
      // caret in a real doc (blockAt finds the leading marker), so an
      // unconditional assign would add `blockType: "paragraph"` to the OUTPUT
      // of every plain-paragraph activeMarks() call -- breaking every
      // pre-existing exact-`toEqual` test in mount.api.test.ts/mount.marks.test.ts/
      // mount.pending.test.ts (e.g. `toEqual({ bold: true })`), none of which
      // this task may touch. The brief's own spec for this field is explicitly
      // "paragraph" (or undefined -> paragraph)" for the paragraph case, so
      // omitting it there is conformant: only a NON-default blockType (e.g.
      // "list-item") is reported; a caller reads a missing key as "paragraph",
      // exactly as the brief's own OFF-toggle test phrases it.
      const bi = blockInfo(r.lo);
      if (bi && bi.type !== "paragraph") out.blockType = bi.type;
      if (r.hi <= r.lo) {
        // collapsed: a pending toggle (if one is in effect AT this exact
        // caret) overrides the Doc's real marks-at-caret -- this is what makes
        // toggling bold OFF from inside a bold run report {} rather than
        // echoing the caret's still-bold Doc attribute right back (pendingMarks
        // itself collapses to null once emptied, so pendingCaret -- set
        // unconditionally by setPendingToggle -- is what distinguishes "a
        // pending toggle just emptied out here" from "no pending toggle has
        // happened at all", which must still fall through to the Doc read).
        if (pendingCaret === r.lo) {
          return Object.freeze(out.blockType !== undefined ? { ...pendingMarks, blockType: out.blockType } : { ...pendingMarks });
        }
        // no pending toggle at this caret: marks AT the caret, straight from the Doc
        const a = attributesAt(doc, r.lo);
        for (const mark of TOGGLE_MARKS) if (a[mark] === true) out[mark] = true;
        if (typeof a["link"] === "string") out.link = a["link"];
        return Object.freeze(out);
      }
      for (const mark of TOGGLE_MARKS) if (rangeFullyMarked(doc, r.lo, r.hi, mark)) out[mark] = true;
      const lv = uniformLinkValue(doc, r.lo, r.hi);
      if (lv !== undefined) out.link = lv;
      return Object.freeze(out);
    };

    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
        plainEnterPending = true;
        setTimeout(() => { plainEnterPending = false; }, 0);
      }
      if (isCardPartEvent(e.target)) return;
      // ROUTING: a keydown while the caret is in another binding's host bubbles
      // to rootEl too (structural Tab/Backspace/Delete, Cmd+Z, Cmd+B/I/K). Bail
      // unless the selection is ours -- the owning binding handles it.
      if (isForeign(selAnchor())) return;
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
      if (key === "arrowleft" && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
        const r = resolveRange();
        if (r !== null && r.lo === r.hi) {
          const bi = blockInfo(r.lo);
          if (bi?.type === "list-item" && r.lo === bi.off + 1) {
            const previous = nearestRenderedOffset(ctx.getDoc(), map, r.lo - 1);
            if (previous !== null && previous !== r.lo) {
              e.preventDefault();
              writeCaret(previous);
              return;
            }
          }
        }
      }
      if (key === "tab" && !e.metaKey && !e.ctrlKey && !e.altKey) {
        // Only a PLAIN Tab/Shift+Tab is captured here -- Ctrl/Cmd/Alt+Tab are
        // OS/browser gestures (tab-switching, app-switching) that must fall
        // through untouched (past this branch, to the mod-gated branches below
        // or the `if (!mod) return` bail -- neither of which recognizes "tab"
        // either, so it ends up a genuine no-op, un-preventDefaulted). Prior to
        // this guard the branch fired on ANY Tab regardless of modifiers,
        // preventDefault()ing (and indenting/outdenting under) a Ctrl+Tab too
        // (post-Task-1-review finding).
        //
        // DOOR 1 of 3 (see MountCapabilities). A surface whose vocabulary has no nesting must
        // not be able to BUILD nesting -- and absence is real at the layer that OWNS the
        // gesture, not asserted in a consumer's feature table this package cannot see.
        // Tab and Shift+Tab fall together: one option, one gesture pair.
        //
        // Deliberately BEFORE the preventDefault below, and returning without one. The "ALWAYS
        // preventDefault" note applies to the branch that OWNS this gesture; a branch that has
        // DECLINED it owns nothing and must promise nothing. A bare Tab moving focus out of the
        // editor is the correct browser behaviour for a surface with no indent.
        if (opts?.capabilities?.indent === false) return;
        e.preventDefault(); // ALWAYS -- a bare Tab in a contenteditable would move focus out of the editor
        // Re-entrancy guard (ADR 017 amendment 1): indentItem/outdentItem are
        // native-keyboard-only (no MountHandle entry wraps them), so the guard
        // has to live at this call site.
        if (e.shiftKey) loop.runExclusive(outdentItem);
        else loop.runExclusive(indentItem);
        return;
      }
      if (key === "backspace" && !e.metaKey && !e.ctrlKey && !e.altKey) {
        // Structural Backspace handles an empty leaf after an island, a root block immediately
        // after Details, and list-item outdent/merge. Every other Backspace falls through to
        // beforeinput/browser handling unchanged.
        const r = resolveRange();
        if (r === null || r.lo !== r.hi) return; // a real range -> normal delete path
        const bi = blockInfo(r.lo);
        if (bi === null || r.lo !== bi.off + 1) return; // not at content-start -> ordinary char delete

        // WEBKIT REMOVES THE LEADING EMPTY BLOCK ON BACKSPACE WITHOUT FIRING `beforeinput`, and
        // it does so for EVERY block type but one. The model then keeps its block while the DOM
        // has none, so typing lands in unmapped DOM: input rules never fire, nothing is committed,
        // and the surface behaves exactly as the owner described it -- "like the editor was
        // unmounted and now I'm just editing an uncontrolled contenteditable".
        //
        // Measured 2026-09-13/14, Backspace at the start of the lone remaining element:
        //
        //             lone empty p   lone empty h2   lone empty blockquote   lone empty pre   lone li
        //   chromium   beforeinput    beforeinput     beforeinput             beforeinput      beforeinput
        //   webkit     NONE           NONE            NONE                    NONE             beforeinput
        //
        // THIS USED TO SAY `bi.type === "paragraph"`, which closed the reported shape instead of
        // the class -- and the shape a reader actually reaches is the HEADING, because every
        // Colophon record begins with a headline typed as "# ...". Clear that headline and the
        // last block left is an empty <h1>; the guard stood by and WebKit ate it. Third report in
        // two days, each one this same cell.
        //
        // LIST ITEMS ARE EXCLUDED, and not as an oversight: a first-position list item's Backspace
        // is a real structural act (outdent, below), and WebKit reports that one faithfully -- it
        // is the single cell in the table that fires. Catching it here would break outdent to
        // prevent a defect it does not have.
        //
        // Refusing costs nothing anywhere else: a first block has nothing before it to merge into,
        // so `planEdit` already returns null and Chromium already refuses this gesture through the
        // `!plan` exit. This makes WebKit agree with Chromium rather than inventing a behaviour.
        if (!e.isComposing && !gate.composing() && bi.off === 0 && bi.type !== "list-item"
          && isBlockEmpty(bi) && !hasChildBlocks(bi.markerId)) {
          e.preventDefault();
          markHandled();
          return;
        }

        if (bi.type !== "list-item" && isBlockEmpty(bi) && !hasChildBlocks(bi.markerId)) {
          const precedingIslandId = islandImmediatelyBefore(bi);
          if (precedingIslandId !== null) {
            e.preventDefault();
            markHandled();
            loop.runExclusive(() => commitEmptyBlockBeforeIsland(bi, r, precedingIslandId));
            return;
          }
        }

        if (bi.type !== "list-item") {
          const host = mergeHost(bi.off);
          const hostInfo = host === null ? null : infoForMarker(host);
          if (bi.parent !== "root" || hasChildBlocks(bi.markerId) || hostInfo === null || hostInfo.parent === "root" || infoForMarker(hostInfo.parent)?.type !== "details") return;
          e.preventDefault();
          markHandled();
          loop.runExclusive(() => mergeIntoPrevious(bi, r));
          return;
        }
        // This IS a structural Backspace.
        e.preventDefault();
        markHandled(); // defensive: suppress a residual native deleteContentBackward beforeinput (the Ctrl+K precedent)
        const L = bi.parent as PositionId; // a list-item's parent is always a real list marker, never "root"
        if (!hasPrecedingSibling(L, bi.off)) {
          loop.runExclusive(outdentItem); // first item in its list -> lift one level (== Shift+Tab)
          return;
        }
        const kids = childBlocksOf(bi.markerId);
        if (kids.length > 0) {
          const host = mergeHost(bi.off);
          if (host === null || infoForMarker(host)?.type !== "list-item") {
            bailed++; // pathological (not gesture-reachable): the merge host can't contain the children -> controlled no-op
            return;
          }
          // Re-entrancy guard (ADR 017 amendment 1): native-keyboard-only, see
          // the Tab branch's comment above.
          loop.runExclusive(() => mergeWithChildren(bi, r, kids, host));
          return;
        }
        loop.runExclusive(() => mergeIntoPrevious(bi, r)); // flat item: unchanged (delete own marker)
        return;
      }
      if (key === "delete" && !e.metaKey && !e.ctrlKey && !e.altKey) {
        // Structural forward Delete at a list-item's content END: pull the next
        // block up into it (the merge mirror of Backspace). Fires ONLY for a
        // COLLAPSED caret at the END of a list-item whose next marker is a CONTENT
        // block. Cases that are NOT this gesture (mid-item, a range, a non-list
        // block, doc end) fall through WITHOUT preventDefault so onInput handles an
        // ordinary forward delete. Ctrl/Cmd/Alt+Delete (word/line) is not captured.
        const r = resolveRange();
        if (r === null || r.lo !== r.hi) return; // range -> normal delete path
        const x = blockInfo(r.lo);
        if (x === null || x.type !== "list-item") return; // non-list -> unchanged
        const y = nextMarkerAt(r.lo);
        if (y === null || y.off !== r.lo) return; // caret not at end (text after it) or doc end -> ordinary forward delete
        // Merge only when the next block holds its OWN text -- a LEAF: list-item /
        // paragraph / heading. If it's a CONTAINER (list or blockquote -- holds
        // blocks, not text, per CONTAINMENT) the next visible line is nested
        // BEHIND it: merging would strand text (list) or silently demolish the
        // wrapper (blockquote). Deferred as a CONTROLLED no-op (preventDefault +
        // markHandled + bailed++, NOT a fall-through -- onInput's generic delete
        // would target the container marker and corrupt). A whitelist (not just
        // `=== "list"`) so blockquote and any future container defer safely.
        const mergeableNext = y.type === "list-item" || y.type === "paragraph" || y.type === "heading";
        if (!mergeableNext) {
          e.preventDefault();
          markHandled();
          bailed++;
          return;
        }
        e.preventDefault();
        markHandled(); // defensive: suppress a residual native deleteContentForward beforeinput (the Ctrl+K precedent)
        // Re-entrancy guard (ADR 017 amendment 1): native-keyboard-only, see
        // the Tab branch's comment above.
        loop.runExclusive(() => mergeForward(x, y, r));
        return;
      }
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;
      if (key === "z") {
        e.preventDefault();
        if (urHandled) { urHandled = false; return; } // paired signal of this gesture -- consume + disarm
        markUrHandled();
        // Re-entrancy guard (ADR 017 amendment 1): a NATIVE Cmd+Z/Cmd+Shift+Z
        // reaches doUndo/doRedo directly (never through the already-wrapped
        // `undo`/`redo` MountHandle entries), so this call site is the guard's
        // own seam -- wrapping doUndo/doRedo themselves would double-wrap the
        // API path instead.
        if (e.shiftKey) loop.runExclusive(doRedo);
        else loop.runExclusive(doUndo);
        return;
      }
      const plainMarkKey: Partial<Record<string, ToggleMark>> = {
        b: "bold", i: "italic", u: "underline",
      };
      const markType = !e.altKey && !e.shiftKey
        ? plainMarkKey[key]
        : !e.altKey && e.shiftKey && key === "x" ? "strikethrough" : undefined;
      if (markType !== undefined) {
        // KeyboardEvent has no getTargetRanges() -- the live Selection is the
        // only span source available on this signal (the accompanying
        // beforeinput, if the browser fires one for this gesture, supplies the
        // authoritative getTargetRanges() span on its own dispatch instead).
        if (tryFormat(markType, [])) e.preventDefault();
        return;
      }
      if (key === "k") {
        // Always preventDefault: on macOS Ctrl+K is the native "kill to end of line"
        // (deleteHardLineForward) -- suppress it whether or not we end up linking.
        e.preventDefault();
        if (!tryLink()) {
          // Collapsed/no-range: a genuine bail (a link needs a range in this slice). Still
          // markHandled() so onInput's guard suppresses the RESIDUAL native kill-line
          // beforeinput that can leak past this keydown's preventDefault -- otherwise a
          // collapsed Ctrl+K would delete a character forward on macOS.
          markHandled();
          bailed++;
        }
        return;
      }
    };

    // CHROMIUM DROPS THE HTML FROM A PASTE'S beforeinput. Its `paste` event carries both
    // flavours, but the `insertFromPaste` beforeinput that follows it carries only text/plain
    // -- measured 2026-09-18 on a copy made inside this editor: paste types=[text/plain,
    // text/html], beforeinput types=[text/plain]. Reading beforeinput alone turned every
    // in-editor copy into a plain-text paste there: formatting, nesting and todo state lost.
    // WebKit carries both on beforeinput. The `paste` event always fires first, so its HTML
    // is held for exactly the beforeinput it announces and dropped on the next task.
    let pendingPasteHtml: string | undefined;
    // Set by a plain (unshifted, uncomposed) Enter keydown, for the beforeinput it produces.
    let plainEnterPending = false;
    const onPasteEvent = (e: ClipboardEvent): void => {
      const html = e.clipboardData?.getData("text/html");
      pendingPasteHtml = html || undefined;
      if (pendingPasteHtml !== undefined) setTimeout(() => { pendingPasteHtml = undefined; }, 0);
    };
    const takePasteHtml = (): string | undefined => {
      const html = pendingPasteHtml;
      pendingPasteHtml = undefined;
      return html;
    };

    const onInput = (e: InputEvent): void => {
      if (isCardPartEvent(e.target)) return;
      // ROUTING (carry-in 3): a beforeinput fired at a cell host bubbles to
      // rootEl, so the root binding's listener also fires. Bail unless the
      // selection is inside THIS binding's host -- the owning binding acts (and
      // preventDefault()s) alone. Bailing here does NOT preventDefault: the
      // owning binding already did (or will), and a foreign event is not this
      // binding's edit to control or count.
      if (isForeign(selAnchor())) return;
      if (e.inputType === "historyUndo" || e.inputType === "historyRedo") {
        // Routed straight to History -- NEVER through the range reader/valve
        // below (pin 4): an undo/redo has no model span of its own to compute,
        // and reading one from a stale/synthetic target range would be wrong.
        e.preventDefault();
        if (urHandled) {
          urHandled = false; // paired signal of this gesture -- consume + disarm
        } else {
          markUrHandled();
          // Re-entrancy guard (ADR 017 amendment 1): same reasoning as
          // onKeyDown's Cmd+Z branch above -- this is the native beforeinput
          // counterpart, also unwrapped by any MountHandle entry.
          if (e.inputType === "historyUndo") loop.runExclusive(doUndo);
          else loop.runExclusive(doRedo);
        }
        return;
      }
      const inputMark: Partial<Record<string, ToggleMark>> = {
        formatBold: "bold",
        formatItalic: "italic",
        formatUnderline: "underline",
        formatStrikeThrough: "strikethrough",
      };
      const markType = inputMark[e.inputType];
      if (markType !== undefined) {
        // The mark route (Task 4): resolved via the SAME valve (getTargetRanges
        // + getSelection fallback) the typing edit path below uses, but
        // deliberately NOT run through that path's coalescing/burst-group
        // logic -- a format toggle is never part of a typing burst, and
        // doMark above always mints its own fresh undoGroup.
        const targetRanges: readonly StaticRangeLike[] =
          typeof e.getTargetRanges === "function" ? e.getTargetRanges() : [];
        if (tryFormat(markType, targetRanges)) {
          e.preventDefault();
        } else {
          bailed++; // collapsed selection, or no resolvable range -- no-op, browser default stays uncontrolled
        }
        return;
      }
      // A mod-key keydown gesture we already handled (Ctrl+K link, Ctrl+B/I format) can be
      // accompanied by a residual NATIVE beforeinput for the same physical gesture -- most
      // notably macOS's Ctrl+K "kill to end of line" (deleteHardLineForward). The format branch
      // above already consults `handled` for its own inputTypes; the undo/redo (Ctrl+Z / z) path
      // consults `urHandled` and returns EARLIER, before this gate. Any OTHER inputType arriving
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
      const doc = ctx.getDoc();
      // THE VALVE (valve.ts's chooseRange): getTargetRanges() is the primary
      // source -- it's the browser's own account of what DOM span this edit
      // will affect, authoritative for non-collapsed selections, word-deletes,
      // line-deletes, anything. jsdom's InputEvent has no getTargetRanges
      // method at all (hence the typeof guard, not just an empty-array return
      // value), so jsdom-driven tests always fall through to the getSelection
      // fallback below -- that's expected, not a gap: the real getTargetRanges
      // plumbing is proven against a real browser in the e2e suite.
      const targetRanges: readonly StaticRangeLike[] =
        typeof e.getTargetRanges === "function" ? e.getTargetRanges() : [];
      const selRange = readSelectionRange();
      const { range, source } = chooseRange(targetRanges, selRange);
      if (source === "fallback") fallbacks++;
      else if (source === "multi-first") multiRange++;
      if (range === null) return; // no target range and no live selection -> no-op, not an escape
      let lo: number;
      let hi: number;
      try {
        ({ lo, hi } = targetRangeToModel(range, doc, map));
      } catch {
        return; // container-addressed range (M3.1 territory) -> degrade to no-op, not a throw
      }

      // FALLBACK-ARM DEGRADATION (pin 5): when the valve had to fall back to
      // getSelection() (no getTargetRanges() span), a collapsed selection maps
      // to lo === hi. planEdit's delete case treats hi-lo === 0 as "nothing
      // selected, no-op" (by design -- see input.ts), which would silently swallow
      // every Backspace/Delete on a browser (or jsdom) that reports no target
      // ranges -- mount had already preventDefault()'d the event (intent itself
      // is non-null), so nothing would happen at all. To honor at least a
      // single-char delete in this degraded case, synthesize a directional
      // 1-char span around the collapsed offset -- exactly the character
      // M3.0/M3.1a's caret+direction model used to delete -- guarded at the doc
      // boundary so a boundary Backspace/Delete still degrades to a genuine
      // no-op (not a lost keystroke) instead of going out of range. This ONLY
      // applies on the fallback arm: when getTargetRanges() gives a real range
      // (source "target"), it's used as-is -- the browser's own span, including
      // non-collapsed selections and word/line deletes, is authoritative and
      // must not be second-guessed here.
      if (source === "fallback" && lo === hi) {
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
        // ...but NEVER onto a position this host does not render. The synthesized span is pure
        // model arithmetic (±1 in offset space), and it is the one place in the input path that
        // assumes "adjacent in the model" means "adjacent on screen". `showBlock` breaks that
        // assumption by design: the comment region sits immediately after the last body block in
        // offset space while having no DOM at all, so a Delete at the end of the visible document
        // would synthesize a span reaching straight into it — merging the region's marker away and
        // spilling its thread island into the writer's own paragraph, [OBJ] box and all, with
        // nothing on screen to explain what was hit. A real browser cannot do this (its own
        // getTargetRanges() span is derived from the DOM, where that position does not exist,
        // which is the "target" arm above and is gated in tools/newsprint/e2e/surface.e2e.ts);
        // this arm, which invents the span instead of reading it, could.
        //
        // The rule is the honest one and needs no knowledge of WHY a block is missing: a
        // synthesized endpoint must be addressable in this host's own OffsetMap. Every ordinary
        // cross-block merge stays untouched -- a visible neighbour's boundary offset IS
        // addressable (it lies at the end of the preceding block's span) -- and an unaddressable
        // one degrades to the same genuine no-op the doc boundary already degrades to.
        if (lo !== hi && !(renders(doc, lo) && renders(doc, hi))) { lo = caret; hi = caret; }
      }

      // Where this event's clipboard payload actually lives. For a paste the browser
      // puts plain text and rich HTML on `dataTransfer` and leaves `.data` null (Input Events Level 2);
      // for everything else `.data` is it. Reading it HERE keeps intentOf a pure
      // table (see its comment). `dataTransfer` is only readable during dispatch,
      // which is exactly where we are -- and the optional chaining is not
      // defensive dressing: jsdom's InputEvent has no such field at all, and a
      // clipboard carrying no requested flavour yields "".
      const payload = e.inputType === "insertFromPaste" || e.inputType === "insertFromPasteAsQuotation"
        ? e.dataTransfer?.getData("text/plain") ?? null
        : e.data;
      const htmlPayload = e.inputType === "insertFromPaste" || e.inputType === "insertFromPasteAsQuotation"
        ? (e.dataTransfer?.getData("text/html") || takePasteHtml()) ?? undefined
        : undefined;

      // The caret's EFFECTIVE block type — what Enter means depends on it (a fence
      // takes a line where a paragraph takes a split). `blockInfo` reads the marker
      // the caret sits under; with no resolvable block there is nothing fence-like to
      // be inside, so "paragraph" is the honest answer rather than a guess.
      const caretBlockType = blockInfo(lo)?.type ?? "paragraph";
      // A PLAIN Enter is a paragraph break whatever inputType the engine chose for it. Chromium
      // reports Enter in an empty todo item -- caret beside the item's non-editable checkbox -- as
      // `insertLineBreak` (measured 2026-09-18), which this surface refuses as Shift+Enter; the
      // Enter did nothing and the todo list could not be left. The keydown just before says which
      // key it really was.
      const inputType = e.inputType === "insertLineBreak" && plainEnterPending ? "insertParagraph" : e.inputType;
      plainEnterPending = false;
      let intent = intentOf(inputType, payload, lo, hi, caretBlockType, htmlPayload);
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
        // looks like success, which is the one shape ADR 021 exists to forbid.
        //
        // Note this is reached only by events we could otherwise have handled:
        // composition and non-cancelable events return EARLIER (see the gate
        // above), so IME is untouched and nothing is preventDefault()'d that
        // cannot be.
        e.preventDefault();
        bailed++;
        opts?.onSkip?.({ code: "unsupported-input", detail: `beforeinput inputType "${e.inputType}" is not modelled by this surface; the gesture was cancelled` });
        return;
      }

      const structuredPaste = intent.kind === "paste" ? intent.html ?? intent.markdown : undefined;
      if (intent.kind === "paste" && structuredPaste &&
        ((structuredPaste.headings && opts?.capabilities?.markdownHeadings === false) ||
          (structuredPaste.images && opts?.capabilities?.markdownImages === false) ||
          (structuredPaste.nested && opts?.capabilities?.nestedMarkdown === false))) {
        intent = { kind: "paste", lo, hi, text: intent.text };
      }

      // Context-aware split (Task 2 of the m3.1c-list-input slice): intentOf
      // (above) has no `doc` to consult, so it always hands back the bare
      // `{kind:"split", lo, hi}` shape -- here, where `blockInfo`/`doc` already
      // live, is where the CURRENT block's context (read against `doc` as it
      // stands BEFORE this edit applies -- exactly what "the current block" at
      // the caret means) gets folded in as `sibling`/`emptyExit` before
      // planEdit ever sees it. Every other intent kind passes through
      // untouched. A list-item's parent is always a real marker id, never
      // "root" (see toggleList's identical comment above) -- the `!== "root"`
      // guard is defensive/type-narrowing, not an expected-false branch.
      // The fence's own context fold, the sibling of the list rule below. intentOf
      // has already turned Enter-inside-a-fence into a newline (it is in the matrix,
      // where the whole truth about an inputType belongs); what it cannot see is
      // WHERE in the fence the caret is. On the empty last line the gesture means
      // "leave", and a split over exactly that newline IS the exit: planEdit's split
      // deletes [lo,hi) and puts a paragraph marker in its place, so the empty line
      // becomes the new block's boundary. No new Intent vocabulary is needed for it.
      if (intent.kind === "replace" && intent.text === "\n" && lo === hi && onEmptyLastLine(lo)) {
        const bi = blockInfo(lo);
        if (bi && bi.type === "code") intent = { kind: "split", lo: lo - 1, hi: lo };
      }

      if (intent.kind === "split") {
        const bi = blockInfo(lo);
        // DOOR 3 of 3 (see MountCapabilities), and the only one gated in PART. This fold has
        // three branches and they do not have the same reach:
        //  - `list-item` (below) REPRODUCES the caret's existing parent, so Enter in a flat item
        //    makes another flat item. It cannot deepen and cannot mint a container, so it stays
        //    live on every surface -- a flat list vocabulary NEEDS it.
        //  - the two BLOCKQUOTE branches manufacture a container: a quoted paragraph gets a
        //    quoted sibling, and a LEAF quote is normalized into `blockquote > paragraph,
        //    paragraph` outright. Neither shape survives a flat block sequence.
        // `inheritQuoteContextOnSplit: false` skips exactly those two OUTCOMES -- not the whole
        // branches, and the difference is the `emptyExit` arms.
        //
        // `emptyExit` IS NOT A DOOR. planEdit spells it `turnInto(markerId, "paragraph")` +
        // `indent(markerId, "root")` (input.ts:119-133): it mints no marker, splices nothing, and
        // leaves a FLAT ROOT PARAGRAPH where a quoted line was. It REMOVES structure. Gating it
        // would be gating the one arm that cannot possibly build what a flat format refuses --
        // and it is not free to gate: an empty blockquote left standing is exported by
        // `from-doc.ts`'s blockquote case, which (unlike its `paragraph` case) has no
        // empty-inline drop, so a stray `"> "` line the author never typed is PERSISTED into the
        // markdown. Both arms below therefore stay live whatever this capability says.
        const quoteFold = opts?.capabilities?.inheritQuoteContextOnSplit !== false;
        if (bi && bi.type === "list-item" && bi.parent !== "root" && isBlockEmpty(bi) && lo === hi) {
          // ENTER ON AN EMPTY ITEM IS SHIFT+TAB. It leaves ONE level, in place: a nested item
          // becomes an item of the list above (its later siblings nest under it), and a top-level
          // item becomes a paragraph that splits its list in two (outdentOne). The old path
          // (`emptyExit`) re-parented the item straight to the root and left its later
          // siblings in the list it left -- so the list rendered whole and the new paragraph
          // appeared AFTER all of it, and a nested item skipped every level at once.
          e.preventDefault();
          outdentItem();
          return;
        }
        if (bi && bi.type === "list-item" && bi.parent !== "root") {
          intent = isBlockEmpty(bi)
            ? { ...intent, emptyExit: { markerId: bi.markerId } }
            : {
                ...intent,
                sibling: {
                  type: "list-item",
                  parent: bi.parent,
                  // A todo item's Enter makes another todo item, always unchecked.
                  ...(typeof attributesAt(ctx.getDoc(), bi.off)["checked"] === "boolean" ? { checked: false } : {}),
                },
                adopt: childBlocksOf(bi.markerId),
              };
        } else if (bi && ["paragraph", "heading", "heading-2", "heading-3"].includes(bi.type) && bi.parent !== "root" && infoForMarker(bi.parent)?.type === "blockquote") {
          if (isBlockEmpty(bi)) intent = { ...intent, emptyExit: { markerId: bi.markerId } };
          else if (quoteFold) intent = { ...intent, sibling: { type: "paragraph", parent: bi.parent } };
        } else if (bi && bi.type === "blockquote") {
          // The three arms keep their ORIGINAL precedence -- has-children before is-empty --
          // because a CONTAINER quote is `isBlockEmpty` too (its marker is immediately followed
          // by its first child's marker), so testing emptiness first would turn a quoted Enter
          // into an exit on the document surface. Only the gating is new.
          const hasKids = hasChildBlocks(bi.markerId);
          if (!hasKids && isBlockEmpty(bi)) intent = { ...intent, emptyExit: { markerId: bi.markerId } };
          else if (quoteFold) {
            intent = hasKids
              ? { ...intent, sibling: { type: "paragraph", parent: bi.markerId } }
              : { ...intent, container: { markerId: bi.markerId, contentStart: bi.off + 1, childType: "paragraph" } };
          }
        } else if (bi && bi.type !== "details" && bi.parent !== "root" && infoForMarker(bi.parent)?.type === "details") {
          intent = { ...intent, sibling: { type: "paragraph", parent: bi.parent } };
        }
      }

      // The same context fold for paste's own block boundaries (see the Intent
      // comment in input.ts). A newline in pasted text must do what Enter does at
      // that spot, so it reads the SAME `blockInfo(lo)` against the SAME pre-edit
      // doc and hands planEdit the same `sibling` shape -- pasting three lines
      // into a list item yields three list items, not an item followed by two
      // paragraphs wedged inside the <ul>.
      //
      // There is deliberately no `emptyExit` counterpart: that gesture means "an
      // Enter on an EMPTY item leaves the list", and a paste is not empty -- it
      // has text to place, and the item it lands in stops being empty.
      //
      // DOOR 2 of 3 (see MountCapabilities). Every branch below hands planEdit a `sibling` with
      // a PARENT, so this fold -- not Tab -- is how a paste manufactures parented structure.
      // Paragraphs follow the existing containment vocabulary instead of naming each container
      // here; lists and leaf blockquotes retain their specialised branches. `inheritBlockContextOnPaste:
      // false` skips the whole fold, leaving input.ts's own default: a flat root `paragraph`
      // marker per line. It is a SEPARATE option from `indent` because it is a separate door:
      // closing one has never closed the other.
      if (intent.kind === "paste" && opts?.capabilities?.inheritBlockContextOnPaste !== false) {
        const bi = blockInfo(lo);
        if (bi && bi.type === "blockquote") {
          intent = { ...intent, sibling: { type: "paragraph", parent: bi.markerId } };
        } else if (bi && bi.type === "list-item" && bi.parent !== "root") {
          // `into`: the item a block paste's first block joins (input.ts's ListLanding).
          const box = typeof attributesAt(ctx.getDoc(), bi.off)["checked"] === "boolean" ? { checked: false } : {};
          intent = { ...intent, sibling: { type: "list-item", parent: bi.parent, ...box }, into: bi.markerId };
        } else if (bi && bi.parent !== "root" && canContain(infoForMarker(bi.parent)?.type ?? "", "paragraph")) {
          intent = { ...intent, sibling: { type: "paragraph", parent: bi.parent } };
        }
      }

      if (intent.kind === "paste" && (intent.html ?? intent.markdown)?.block) {
        const bi = blockInfo(lo);
        const quote = bi?.type === "blockquote" && opts?.capabilities?.inheritBlockContextOnPaste !== false;
        if (bi && quote) {
          intent = { ...intent, container: { markerId: bi.markerId, contentStart: bi.off + 1, childType: "paragraph" } };
        }
        const endBlock = blockInfo(hi);
        if (endBlock && hi < contentEndOf(endBlock.markerId)) {
          const endQuote = endBlock.type === "blockquote";
          const parent = endQuote ? endBlock.markerId : endBlock.parent;
          intent = { ...intent, tail: { type: endQuote ? "paragraph" : endBlock.type, ...(parent === "root" ? {} : { parent }) } };
        }
        if (bi && !quote && lo === hi && isBlockEmpty(bi) && childBlocksOf(bi.markerId).length === 0) {
          intent = intent.html
            ? { ...intent, html: { ...intent.html, replaceEmptyAt: bi.off } }
            : { ...intent, markdown: { ...intent.markdown!, replaceEmptyAt: bi.off } };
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
      // Cross-binding guard (final-review blocker): `lastGroup`/`lastBlock`/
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
      // The DOM-reported span THIS edit affects, pre-edit -- exactly what undo must restore.
      // Pin 1 (a site the original enumeration missed entirely): this is the NATIVE
      // beforeinput path -- every real keystroke, not just the programmatic insertText/
      // dispatch APIs -- so a dropped `backward` here is the single highest-traffic instance
      // of the whole defect class.
      //
      // Review round 2 (Minor 6): the reason stated here previously -- that `selectionBackward()`
      // reads "the exact" selection `lo`/`hi` were resolved from -- overclaims. It is not true on
      // two of this function's own paths: `lo`/`hi` can come from the browser's own
      // `getTargetRanges()` (the "target" arm above), which is a different object than the live
      // Selection `selectionBackward()` reads and is not byte-identical by API contract, only
      // conventionally so for an ordinary edit; and on the fallback-degradation arm (`source ===
      // "fallback" && lo === hi`, ABOVE -- see FALLBACK-ARM DEGRADATION, pin 5) `lo`/`hi` were
      // ALREADY synthesized +-1 BEFORE this line runs (review round 3: the previous wording of
      // this paragraph had the ordering backwards -- "below"/"AFTER this line runs" -- the
      // synthesis is earlier in this same function, this `selBefore` line is later), so by the
      // time they reach `planEdit` they no longer describe the same span `selectionBackward()`
      // looked at when THIS line reads it.
      //
      // The real reason this is safe: `selectionBackward()` returns `true` ONLY when the live
      // Selection is genuinely non-collapsed. The one arm whose `lo`/`hi` end up describing a
      // DIFFERENT span than the live selection (the fallback-degradation synthesis) only ever
      // fires when that live selection is COLLAPSED -- so `selectionBackward()` returns `false`
      // for it regardless of when its own read happens to land relative to that earlier
      // synthesis. A bogus flag on a synthesized span is structurally unreachable, not merely
      // untested.
      const selBefore: Sel = selectionBackward() ? { lo, hi, backward: true } : { lo, hi };

      const plan = planEdit(doc, alloc, intent, group, carveFor(lo, hi), loop.nextClock());
      if (!plan) {
        // NO PLAN -- and the gesture is REFUSED, whatever it was. The old comment here read
        // "genuine no-op ... browser default stays uncontrolled, nothing was promised", and that
        // was half true in a way that cost data (reported 2026-08-06; diagnosed by Julian's
        // observation that "the contenteditable is no longer managed in this failure mode").
        //
        // A declined INSERT is not a no-op: the browser writes raw text into the contenteditable,
        // the author sees it, no transaction records it, and saving files nothing. Measured on
        // the live surface: DOM `- dwqdqwZZmarker`, record unchanged, txn count unchanged -- ZERO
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
        // ADR 023 is the rule: the editor derives from the Store, so the DOM is a PROJECTION and
        // never an author. Refusing a genuine boundary no-op costs nothing -- the browser default
        // would have done nothing there too.
        e.preventDefault();
        return;
      }
      e.preventDefault();
      // Re-entrancy guard (ADR 017 amendment 1): this NATIVE gesture's whole
      // commit -> syncDom (render + drainCommits) -> writeCaret -> pushUndo tail
      // runs inside `loop.runExclusive`, exactly like every API-initiated
      // MountHandle entry point below (dispatch/undo/redo/toggleMark/...) --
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

      // Pending-format consumption (M3.2b, Task 2): a pure insert (this edit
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
        const meta = { origin: "user", agent: alloc.agent, undoGroup: group };
        const postInsert = ctx.getDoc();
        const ops = [];
        for (const mark of TOGGLE_MARKS) {
          if (pendingMarks[mark]) ops.push(addMark(postInsert, lo, plan.caretAfter, mark, alloc.alloc(1)[0]!, true));
        }
        if (ops.length > 0) {
          const mtx = tx(meta, ...ops); // tx is varargs (meta, ...ops: Op[]) -- spread, each addMark call returns ONE op
          ctx.commit(mtx, "edit");
        }
        // Pending persists across the rest of this burst: advance BOTH caret
        // trackers to where THIS insert left it, BEFORE writeCaret runs below
        // -- see the ORDERING note on onSelectionChange for why this must
        // happen first. pendingCaret must move in lockstep with
        // pendingExpectedCaret here, not just the latter: activeMarks()'s
        // collapsed-caret branch gates its pending read on `pendingCaret ===
        // r.lo`, and attributesAt's half-open [s,e) mark ranges mean the Doc
        // read at the NEW caret (sitting right after the just-typed, just-
        // marked run) would report the FOLLOWING, not-yet-typed character's
        // marks instead -- wrongly empty for plain text right after a bold
        // run. Leaving pendingCaret at the ARMING offset while only advancing
        // pendingExpectedCaret would fail that gate on every insert past the
        // first and misreport activeMarks() mid-burst even though pending is
        // still very much in effect.
        const advancedCaret = Math.max(0, Math.min(plan.caretAfter, positionCount(ctx.getDoc())));
        pendingCaret = advancedCaret;
        pendingExpectedCaret = advancedCaret;
      } else if (pendingCaret !== -1) {
        // Guarded on pendingCaret (not pendingMarks) so an emptied-in-place
        // toggle (pendingMarks already null, pendingCaret still armed -- see
        // onSelectionChange's comment above) is ALSO cleared here rather than
        // left stale: this edit -- insert or not -- is not "the burst this
        // pending intent belongs to" continuing, so the intent is over either
        // way.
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
      writeCaret(clamped);

      // View-side selection snapshot (pin 2): mirror History's undo unit here,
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

      lastGroup = group;
      lastCaretAfter = clamped;
      lastBlock = blockKeyOf(offsetToDomPoint(ctx.getDoc(), map, clamped).node);
      });
    };

    const onClick = (e: MouseEvent): void => {
      const target = e.target;
      const targetElement = target instanceof Element ? target : target instanceof Node ? target.parentElement : null;
      const summary = targetElement?.closest("summary") ?? null;
      if (summary?.parentElement instanceof HTMLDetailsElement && map.blocks.has(summary.parentElement)) {
        e.preventDefault();
        return;
      }
      if (target instanceof HTMLInputElement && target.getAttribute("data-z-task-checkbox") === "true") {
        e.preventDefault();
        if (isForeign(target)) return;
        loop.runExclusive(() => toggleTaskCheckbox(target));
        return;
      }
      if (target instanceof HTMLElement && target.getAttribute("data-z-option-tap") === "true") {
        if (isForeign(target)) return;
        loop.runExclusive(() => handleOptionTap(target));
        return;
      }
      if (target instanceof HTMLElement && target.getAttribute("data-z-question-other") === "true") {
        if (isForeign(target)) return;
        loop.runExclusive(() => handleQuestionOther(target));
        return;
      }
    };

    // Walks `el`'s DOM subtree collecting the LIVE leaf nodes at the exact granularity
    // render.ts's captureInline records into entry.inlines: a Text node is a leaf; a
    // registered island shell (`data-z-island`) is a leaf too, NEVER descended into (its
    // rendered interior belongs to the island, not this block's own text -- same rule
    // block-text.ts's blockTextOf follows); a registered NESTED BLOCK element stops the walk
    // (its content belongs to a different entry); anything else (a mark wrapper like
    // <strong>/<em>/<a>) is transparent and gets descended into. This is deliberately a walk
    // over the LIVE DOM, not a read of `entry.inlines` -- it exists to be compared AGAINST
    // `entry.inlines`, see mapIsStaleFor below.
    const liveInlineLeaves = (el: HTMLElement): Node[] => {
      const out: Node[] = [];
      const walk = (node: Node): void => {
        if (node !== el && node instanceof HTMLElement && map.blocks.has(node)) return; // nested child block
        if (node instanceof HTMLElement && node.hasAttribute("data-z-island")) { out.push(node); return; } // opaque leaf
        if (node.nodeType === Node.TEXT_NODE) { out.push(node); return; }
        for (const child of Array.from(node.childNodes)) walk(child);
      };
      walk(el);
      return out;
    };

    // TRUE when `entry`'s recorded inline nodes no longer describe `el`'s LIVE DOM structure.
    // Fix-round-1 finding (Critical): Gboard routinely SPLITS a text node mid-composition --
    // the recorded node shrinks in place and a NEW sibling Text node appears next to it, a
    // mutation the MutationObserver sees (composedMutations) but that never goes through
    // render.ts's reconcile, so `entry.inlines` still names only the ORIGINAL (now-shrunk)
    // node. `blockTextOf(entry)` then reads back SHORT against a model that hasn't changed,
    // the inverter mistakes the gap for a deletion, and commits it -- silent data loss with no
    // counter, no throw (see the "SPLITS the block's recorded text node" gate in
    // mount.composition.test.ts for the reproduction).
    //
    // NOT `blockTextOf(entry) !== el.textContent` (the reviewer's own cheap first suggestion,
    // rejected). Precisely: for a REGISTERED island (one with a view facet -- render.ts:238
    // records its shell element with `len: 1`, "ONE opaque inline position"), that shell's DOM
    // textContent is the concatenation of everything rendered inside it (a table's cells, say),
    // which `blockTextOf`'s single `OBJECT_REPLACEMENT` placeholder never includes -- so the two
    // sides would never agree for any block holding a REGISTERED island, staleness or not, and
    // this predicate would decline every such composition unconditionally. (An UNREGISTERED
    // island -- no view facet -- renders as a literal `"￼"` Text node via render.ts's generic
    // placeholder path, render.ts:246-247, so for THAT case the naive comparison happens to
    // read identically on both sides and would not misfire; Step 4b's crossed gate uses an
    // unregistered island for exactly this reason, so it alone would not have caught this.) The
    // registered-island case is what a REGISTERED-island composition gate below exists to prove
    // this predicate handles correctly, where the naive one would not. This instead walks the
    // SAME shape `entry.inlines` was built from (`liveInlineLeaves`, above) and compares that
    // walk's result, by NODE IDENTITY and ORDER, against what's recorded -- an island shell is
    // ONE leaf on both sides regardless of what facet.render() put inside it.
    //
    // HONEST LIMITS, stated rather than overclaimed: this detects an ADDED or REMOVED leaf
    // node -- exactly Gboard's node-split (shrink + new sibling). It does NOT detect a
    // browser reusing/repurposing an EXISTING recorded node's identity for materially
    // different content without adding or removing any node: render.ts's own construction
    // gives no signal to distinguish that from an ordinary in-place textContent edit (which
    // `blockTextOf` already reads correctly), so that case is not attempted here and is not
    // claimed to be covered.
    //
    // A SECOND, NARROWER gap in the same family (fix round 2): this predicate compares node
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
    // relies on, not something scoped to composition -- and is out of scope for this task.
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

    // THE DIVERGENCE ORACLE (Task 6). See MountHandle.divergence's and DivergenceEntry's own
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
    // THE STALE-MAP INTERACTION (brief item 5; corrected fix round 1). `mapIsStaleFor` exists
    // because the recorded node set can stop describing a block's LIVE DOM structure (Gboard's
    // mid-composition node split -- see mapIsStaleFor's own comment). When that's true,
    // `blockTextOf(entry)` reads the OLD node(s) and can come back short or wrong even though
    // nothing is actually wrong between the model and what the user is looking at -- the map is
    // stale, not necessarily the content. Diffing anyway would conflate two distinct questions
    // ("does the DOM disagree with the model" vs. "is our bookkeeping of the DOM current")
    // under one name.
    //
    // The FIRST version of this function resolved that by SKIPPING a stale block from the
    // result entirely -- which fixed the conflation but broke something else: it made
    // `divergence() === []` ambiguous between "every block agrees" and "some blocks were never
    // checked", exactly during the unbounded window (until the next reconcile -- see
    // onCompositionEnd's STALE-MAP GUARD comment) where a stale block's DOM genuinely CAN hold
    // uncommitted composed text. A silent skip is the same one-instrument-two-questions failure
    // wearing the opposite face. So a stale block is now REPORTED, as `{ kind: "unchecked",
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
    hostEl.addEventListener("beforeinput", onInput as EventListener);
    // capture:true isn't needed -- hostEl IS the target for a Cmd+Z pressed
    // while focus is inside it (keydown bubbles), same as beforeinput above.
    hostEl.addEventListener("keydown", onKeyDown);
    hostEl.addEventListener("click", onClick);
    // IME composition, root AND cell hosts alike: the gate is ONE mount-wide instance
    // (constructed below, after this factory function -- see `gate`'s own forward-decl
    // comment), so composing in any host toggles the SAME buffer/apply-now decision every
    // `applyExternal` call consults, root or nested. Named (not inline) so destroy's
    // removeEventListener below unregisters the SAME reference, same discipline as
    // onInput/onKeyDown.
    // Clears the mount-wide cross-block accumulator (fix round 4) at the START of every
    // composing window -- but ONLY when one isn't already in progress (fix round 5).
    // `createCompositionGate`'s own `start()` is already idempotent (`composing = true`,
    // harmless to set twice); this mirrors that SAME "already composing" predicate for the
    // clear rather than inventing a second notion of it. Some IMEs fire `compositionstart`
    // TWICE inside one composition -- this repo already knows and tests for it
    // (composition.test.ts: "nested start() is idempotent"). An UNGUARDED clear here wiped
    // everything `dirtiedDuringComposition` had accumulated so far the moment that second
    // `compositionstart` arrived, reopening the exact Critical fix round 4 fixed through a
    // narrower door: measured, a duplicate compositionstart landing between two blocks'
    // mutations reproduced the identical silent stomp (crossBlockDeclines() staying 0).
    // `gate.composing()` is read BEFORE `gate.start()` runs (which would itself flip it to
    // true), so a genuinely NEW composition (composing() false) still clears normally.
    const onCompositionStart = (event: CompositionEvent): void => {
      if (isCardPartEvent(event.target)) return;
      if (!gate.composing()) dirtiedDuringComposition.clear();
      gate.start();
    };
    // G-A1/Task 5 (gboard-composition): the composed run must land in the MODEL too, as one
    // transaction/one undo unit, or it only ever exists as an uncommitted DOM mutation the
    // next reconcile would stomp.
    //
    // `event.data` is NOT an input to the edit -- it is the payload the whole scout doctrine
    // says not to trust. The ORIGINAL approach here trusted it as a pure insertion at the
    // caret (`lo = caret - data.length`): correct for desktop IME, which only ever composes
    // fresh text at the caret, but WRONG on Android/Gboard whenever the composition SPANS
    // text the model already holds (a recomposed word, an autocorrect swap, a mid-word
    // backspace) -- `data` is the browser's account of the WHOLE composed word while the
    // model still holds the pre-composition text, so inserting `data` at caret-minus-length
    // duplicates instead of replacing (measured, pre-fix: composing "helo" -> "hello" produced
    // " Say hellohelo", not " Say hello" -- see mount.composition.test.ts's "REPLACES existing
    // text" gate).
    //
    // Inverting the NET effect instead covers replacement, autocorrect, and mid-composition
    // backspace alike with the SAME read-back: diff the composing block's DOM text (via the
    // hardened caret/text reader, never a second walker) against the model's block text, and
    // commit whatever hunks that diff produces as ONE transaction. Order matters (ADR-
    // relevant): this commit runs BEFORE gate.end() drains any buffered external txns, so a
    // queued remote insert whose offset falls PAST the composition point lands relative to the
    // POST-composition doc, not the pre-composition one.
    // Every `onCompositionEnd` exit routes through here (fix round 5), NOT just `gate.end()`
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
      gate.end();
    };
    const onCompositionEnd = (event: CompositionEvent): void => {
      if (isCardPartEvent(event.target)) return;
      // SYNCHRONOUS DRAIN, BEFORE THE COMMIT. reconcileHost() calls observer.takeRecords()
      // unconditionally (it drains and DISCARDS everything queued, not only its own records),
      // so any composition mutation still pending when our commit reconciles would be wiped
      // rather than counted. Draining here first is what makes the split correct WITHOUT
      // surgery on the drain itself -- that seam is what every existing counter test is
      // written against. gate.composing() is still true at this point (gate.end() runs below),
      // so every record this drains is composing-window traffic, not an escape.
      //
      // Captured into a local (fix round 3), not just summed inline: the SAME drained
      // records are ALSO the cross-block detection input below. observer.takeRecords()
      // drains AND DISCARDS its queue -- calling it a second time down there would see
      // nothing. One drain, two uses, so inspecting the records for cross-block evidence
      // can never change what `composedMutations` counts.
      const records = observer.takeRecords();
      composedMutations += records.length;

      // CROSS-BLOCK DETECTION (fix round 3, corrected fix round 4). Spec §6: a composition
      // whose mutations span MORE THAN ONE block must decline -- commit nothing -- rather
      // than diff the wrong region. `crossBlockDeclines` used to fire ONLY when resolving
      // the CARET's own block threw (see the narrower, still-kept throw-based decline
      // further below); it never once inspected whether the composing window's mutations
      // actually touched more than one block.
      //
      // Fix round 3 tried: resolve THIS drain's own records to blocks and check for >1.
      // Fix round 4 finding (Critical): that is blind once a microtask checkpoint runs
      // between two blocks' mutations -- exactly what a real keyboard produces (separate
      // tasks per DOM mutation, not one synchronous batch) -- because the observer callback
      // ITSELF drains-and-discards each batch as it arrives (composedMutations's own
      // comment above), so by the time THIS drain runs, an earlier block's mutation may
      // already be gone from the queue, drained by a PRIOR callback invocation. Union with
      // `dirtiedDuringComposition` (declared above `observer`, accumulated continuously by
      // the SAME callback for the WHOLE composing window, cleared only at `gate.start()`)
      // fixes that: no single drain has to see everything.
      //
      // A genuine cross-block composition (a merge, a spanning autocorrect, or any engine
      // quirk that edits two blocks before compositionend) used to resolve the caret's
      // block fine, commit THAT block's diff, and let `syncDom` silently stomp the OTHER
      // block's DOM edit back to whatever the model still said -- uncounted, unlogged,
      // invisible (measured pre-fix-round-3: crossBlockDeclines() stayed 0; measured again
      // pre-fix-round-4 WITH a microtask checkpoint inserted: byte-identical stomp, same
      // reading of 0 -- see task-5-report.md's "Fix round 4"). `mapIsStaleFor` does NOT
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
        crossBlockDeclines++;
        endComposition();
        return;
      }

      const sel = readSelectionRange();
      // No `e`/`e.data` parameter at all (fix round 1) -- "e.data is not an input to the
      // edit" is now structural (nothing to read it from), not merely a convention nobody
      // reaches for by accident. `bailed++` here (restored, fix round 1): "no resolvable
      // selection at compositionend" is exactly as much an unobserved decline as every other
      // `bailed++` site in this file -- it should not read as a silently-handled zero.
      if (sel === null) { bailed++; endComposition(); return; }

      // Resolve the composing block via `findBlock` (selection.ts) -- the SAME DOM-node ->
      // block-element walk `domPointToOffset`/`targetRangeToModel` already use internally, not
      // a second, parallel walker. `findBlock` THROWS for a node that owns no block (rather
      // than returning null): caught here and routed to the SAME conservative decline
      // `entry === null` would have been in a nullable-return design.
      //
      // NOT subsumed by the cross-block detection above (fix round 3): that inspects the
      // MUTATION RECORDS' targets, this resolves the CARET's own position -- a genuinely
      // different question. The caret can resolve fine even when 2+ blocks were dirtied
      // (caught above, before this ever runs) or fail to resolve even when only ONE block's
      // mutation records exist (e.g. the caret itself ends up on a detached/foreign node).
      // Counted under the SAME `crossBlockDeclines` name deliberately: both conditions are
      // instances of "cannot safely diff a single well-defined block region", the thing this
      // counter exists to gate, even though the mutation-record detection is the one that
      // matches Spec §6's literal wording.
      let resolved: { el: HTMLElement; entry: ReturnType<typeof findBlock>["entry"] } | null = null;
      try {
        resolved = findBlock(map, sel.startContainer);
      } catch {
        resolved = null;
      }
      if (resolved === null) {
        crossBlockDeclines++;
        endComposition();
        return;
      }
      const { el, entry } = resolved;

      // COMPANION GUARD (fix round 4, Important). `dirtiedDuringComposition.size > 1` is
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
      if (dirtiedDuringComposition.size === 1 && !dirtiedDuringComposition.has(el.getAttribute("data-z") ?? "")) {
        crossBlockDeclines++;
        endComposition();
        return;
      }

      // STALE-MAP GUARD (fix round 1, Critical -- data-loss regression). See mapIsStaleFor's
      // own comment for the predicate and its honest limits. Declining leaves the composed
      // text sitting in the DOM until the next reconcile overwrites it with whatever the
      // model still says -- the SAME harmless-decline behaviour the old e.data-trusting path
      // had for this exact input (it also failed to resolve a usable offset here). Committing
      // nothing beats diffing a map that no longer describes the live DOM: that diff reads a
      // real deletion out of a mutation that never happened, and syncDom then erases the
      // composed text from the DOM too, on top of losing it from the model.
      if (mapIsStaleFor(el, entry)) {
        staleMapDeclines++;
        endComposition();
        return;
      }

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
        bailed++;
        endComposition();
        return;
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
        bailed++;
      } else {
        const ops = invertBlockText(ctx.getDoc(), alloc, span.contentStart, modelText, domText);
        if (ops !== null) {
          // ONE transaction for the whole net effect, however many hunks: one undo unit, one
          // authorship stamp. Once the model text equals the DOM text, the DOM caret's offset
          // within the block IS a model offset -- no hunk arithmetic needed at this point.
          loop.runExclusive(() => { commitOps(ops, caretOffset); });
        }
        // ops === null means modelText === domText already -- composition was a net no-op
        // (e.g. cancelled), nothing to commit.
      }

      endComposition();
    };
    hostEl.addEventListener("compositionstart", onCompositionStart);
    hostEl.addEventListener("compositionend", onCompositionEnd);
    // selectionchange is a document-level event (Selection is global, not
    // scoped to hostEl) -- fires for every caret/selection move anywhere,
    // including outside hostEl entirely; onSelectionChange's own
    // pendingCaret===-1 short-circuit makes that harmless (a no-op check)
    // rather than something that needs filtering here.
    document.addEventListener("selectionchange", onSelectionChange);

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
       * lands nowhere a reader can see. The record read back `"#·"` while the person typed a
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
      undo: doUndo,
      redo: doRedo,
      toggleMark,
      link,
      toggleList,
      todoList,
      details,
      setBlockType,
      insertText,
      dispatch,
      // A nested host may need to materialise an implicit empty slot during the
      // very gesture that is trying to focus it. Give mount a single way to put
      // both DOM focus and the model-offset selection onto the live binding
      // after that commit/reconcile cycle has completed.
      focusSelection: (sel: Sel): void => {
        hostEl.focus({ preventScroll: true });
        writeSelection(sel);
      },
      activeMarks,
      selectionOffsets,
      divergence,
      debugResolveDomPoint: (node: Node, offset: number): number => domPointToOffset(ctx.getDoc(), map, node, offset),
      debugSnapshotCaretAsAnchor: snapshotCaretAsAnchor,
      debugRestoreCaretFromAnchor: restoreCaretFromAnchor,
      debugWriteSelection: writeSelection,
      destroy: (): void => {
        hostEl.removeEventListener("beforeinput", onInput as EventListener);
        hostEl.removeEventListener("paste", onPasteEvent);
        hostEl.removeEventListener("keydown", onKeyDown);
        hostEl.removeEventListener("click", onClick);
        hostEl.removeEventListener("compositionstart", onCompositionStart);
        hostEl.removeEventListener("compositionend", onCompositionEnd);
        document.removeEventListener("selectionchange", onSelectionChange);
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
  // the table facet's own host-attribute value, so `debugCell(key)` keeps its existing key
  // contract without mount ever naming that attribute.
  const pathKey = (prefix: Path): string => prefix.map((s) => `${s.islandId.agent}:${s.islandId.counter}|${s.slotId}`).join("/");

  // The ROOT binding: pathPrefix [], doc-view = the outer doc, project via the
  // session projector against the current decorations, commit/applyHistory via
  // the shared seams above. onCommitted refreshes the cell layer so a ROOT edit
  // (or undo/redo) keeps every cell binding in sync with the new outer doc.
  const rootBinding = createBinding(rootEl, {
    getDoc: () => loop.getDoc(),
    // The ROOT tree only: a nested host (a table cell) projects its own slot doc, where the
    // consumer's body-text rule has no meaning -- `makeHostBinding` below deliberately keeps
    // the pure `project`.
    project: (d) => visibleTree(p.project(d, currentDecorations()), d),
    pathPrefix: [],
    commit: applyTxn,
    applyHistory: applyHistoryShared,
    takeHints: () => loop.takeHints(),
    onCommitted: () => refreshCellLayer(),
  });

  // Host-gone (spec §2): the island a nested host addresses can vanish out from under it --
  // `docAtPath` (ADR: the resolution seam, model Task 3) now REFUSES a missing island by
  // throwing `IslandAbsentError`, where it used to silently substitute an empty doc. A
  // WELL-BEHAVED single-level facet (table, figure) is structurally protected from ever
  // hitting this from mount's own render loop: `ensureCells` recomputes its `wanted` set from
  // the SAME doc's `topLevelIslands()` that gates whether a facet's `enumerateHosts` is even
  // invoked, so a vanished top-level island drops its cell binding before `.update()` ever
  // calls `getDoc()` again. But that protection is an emergent property of single-level
  // facets always naming THEMSELVES in their own `slotPath`, not a guarantee core enforces --
  // a facet whose host discovery names a DIFFERENT (e.g. nested/unplaced) island, or a
  // `setDoc` (ADR 023) landing between a binding's construction and its next `.update()`, can
  // still reach a `prefix` whose island genuinely is not in the current doc. The browser
  // surface may not throw on a keypress or a routine reconcile -- the parent reconcile is
  // often mid-flight tearing this host down anyway -- so the named state is "defunct, render
  // nothing new", never a silently-empty substitute doc (which would be exactly the bug
  // `docAtPath`'s own refusal exists to end, reintroduced one layer up). Catches ONLY
  // `IslandAbsentError`; anything else is a real bug and must stay loud. ANNOUNCED (spec §2),
  // not silent: reported through `opts.onSkip` -- the SAME sink `apply()`'s own `island-absent`
  // skip already uses for a peer op naming a missing island (skip.ts), so a host-gone read and a
  // host-gone write are the same observable code to any consumer, not two vocabularies for one
  // state. `opts.onSkip` is omittable (byte-identical silent behavior when absent), exactly like
  // every other use of this sink in this file.
  const hostDocOr = (getDoc: () => Doc, prefix: Path, last: Doc): Doc => {
    try { return docAtPath(getDoc(), prefix); }
    catch (e) {
      if (e instanceof IslandAbsentError) {
        opts?.onSkip?.({
          code: "island-absent",
          detail: `nested host's island at path ${pathKey(prefix)} is gone; serving last-rendered doc until this host is torn down`,
        });
        return last;
      }
      throw e;
    }
  };

  // Constructs a nested-host binding on `host`, addressing the outer doc's slot at
  // `prefix` (the Path the island's view facet handed back for this host). The
  // path-prefixing lives in THIS commit CLOSURE (carry-in 1): each op the binding built
  // in the SLOT doc's own offset space gets its `path` prefixed here before the shared
  // apply+history runs, so the op lands in the outer doc's slot. getDoc reads the CURRENT
  // slot doc (docAtPath over the live outer doc) every call, falling back to the last
  // successfully-resolved slot doc if the island is gone (see `hostDocOr` above); project
  // uses the PURE `project` (its OWN projection, never the root's session projector, so no
  // lineage-cache collision); applyHistory delegates to the whole-editor shared
  // history; onCommitted re-syncs the root shell + all cells.
  const makeHostBinding = (host: HTMLElement, prefix: Path): CellEntry => {
    // The doc this host last rendered successfully -- seeded at construction, where
    // `prefix` is assumed valid (a binding is only ever created for a host `enumerateHosts`
    // just discovered against the CURRENT doc), so this initial resolution is unguarded.
    let lastHostDoc: Doc = docAtPath(loop.getDoc(), prefix);
    const binding = createBinding(host, {
      getDoc: () => { lastHostDoc = hostDocOr(() => loop.getDoc(), prefix, lastHostDoc); return lastHostDoc; },
      project: (d) => project(d),
      pathPrefix: prefix,
      commit: (txn, origin) => {
        const prefixed: Transaction = {
          meta: txn.meta,
          // Island-file is doc-level and carries no path; no nested surface mints one today, and if one ever does,
          // passing it through targets the root doc's collection — the doc-level meaning.
          ops: txn.ops.map((op): Op => op.op === "island-file" ? op : ({ ...op, path: [...prefix, ...(op.path ?? [])] })),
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
    // can paint an implicit empty paragraph, but that paragraph has no model marker, so a DOM
    // range inside it cannot resolve. Materialise the slot on first interaction; subsequent
    // typing then follows the ordinary nested-host path. This is generic for any genuinely
    // empty editable island slot and stays lazy: merely opening a record writes nothing.
    const ensureEditableSlot = (event: Event): void => {
      const current = hostDocOr(() => loop.getDoc(), prefix, lastHostDoc);
      lastHostDoc = current;
      if (positionCount(current) !== 0) return;
      // The native focus action for pointerdown runs after listeners return. If
      // we reconcile the empty slot during that listener and allow the default
      // action to continue, the browser can restore the selection it had before
      // the click instead of the caret the seed dispatch just wrote. Own this
      // one exceptional first gesture; ordinary clicks on a persisted caption
      // keep their native behaviour.
      if (event.type === "pointerdown") {
        const pointer = event as MouseEvent;
        if (typeof pointer.button === "number" && pointer.button !== 0) return;
        event.preventDefault();
      }
      const selection = { lo: 1, hi: 1 };
      binding.dispatch(
        spliceAt(current, 0, 0, [marker(alloc.alloc(1)[0]!, "paragraph")]),
        { select: selection },
      );
      // Structural island rendering is allowed to replace a host. Resolve the
      // stable slot path again after dispatch rather than assuming the binding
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

  // Every live nested editing host across all islands, learned ONLY from the islands'
  // VIEW facets: for each island run in the outer doc, mount locates its DOM shell by the
  // generic `data-z-island` key and asks the facet's `binding.enumerateHosts` for its
  // {host, slotPath} pairs. Mount stays type-agnostic -- the facet owns its own host
  // attribute and the slot-Path shape; mount only serializes the
  // Path into a binding key. Only top-level island runs are walked, matching the
  // single-step slot prefixes these bindings address. Empty for a table-less doc.
  const enumerateHostBindings = (): { key: string; host: HTMLElement; prefix: Path }[] => {
    const out: { key: string; host: HTMLElement; prefix: Path }[] = [];
    for (const run of islandReadingOf(loop.getDoc()).topLevelIslands()) {
      const facet = getIslandView(run.islandType);
      if (facet?.binding === undefined) continue;
      const islandEl = rootEl.querySelector<HTMLElement>(`[data-z-island="${run.id.agent}:${run.id.counter}"]`);
      if (islandEl === null) continue;
      for (const { host, slotPath } of facet.binding.enumerateHosts(islandEl, run.id)) {
        out.push({ key: pathKey(slotPath), host, prefix: slotPath });
      }
    }
    return out;
  };

  // Nested-host-binding lifecycle: after any outer-doc change, ensure exactly one binding
  // per LIVE host. The facet only enumerates hosts for a live slot (a table facet returns
  // a host per live row x live col), so the enumerated set IS the live hosts -- CREATE a
  // binding on a host's first appearance, and DESTROY one whose host has left the tree (a
  // removed row/col, or the island itself). `cellHostEls` (used by isForeign routing) is
  // kept in lockstep here. For a plain (table-less) doc the enumeration is empty, so this
  // is a no-op and the flat path is untouched.
  const ensureCells = (): void => {
    const wanted = new Set<string>();
    for (const { key, host, prefix } of enumerateHostBindings()) {
      wanted.add(key);
      const existing = cellBindings.get(key);
      // A LIVE shell rebuild (e.g. dispatch(mergeCells(...)) on an already-mounted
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

  // Transactions IN (ADR 017 Task 4): integrate a peer's transaction(s) -- see the
  // MountHandle.applyExternal doc comment above for the full contract. `loop.applyExternal`
  // (txn-loop.ts) owns the actual doc-mutation + Pin-1 clock-advance semantics (no
  // History.commit, no onCommit queueing); mount supplies the DOM-shaped tail as callbacks
  // -- the caret anchor snapshot/restore (reads/writes the live DOM Selection) and the
  // render (rootBinding.update() + refreshCellLayer(), mirroring syncDom's own reconcile ->
  // cross-binding-refresh ordering, but WITHOUT syncDom's notify/drainCommits, driven
  // explicitly below instead). subscribe() fires (the UI must repaint) but onCommit
  // deliberately does NOT -- echoing a remote txn back onto that channel would loop it back
  // onto the wire.
  //
  // Renamed applyExternalNow (Task 2): the pre-Task-2 `applyExternal` body, unchanged,
  // with ONE addition -- the `loop.runExclusive` wrap the MountHandle-level entry used to
  // apply at ITS OWN call site (`applyExternal: (txn) => loop.runExclusive(() =>
  // applyExternal(txn))`) is folded in HERE instead, because this function is now also the
  // composition gate's `applyNow` (composition.ts, Task 1) -- reached from `gate.end()`
  // fired by the compositionend listener, a call path that never goes through the public
  // `applyExternal` wrapper below at all. Folding the guard in here means every actual
  // doc-mutating apply, on any path (immediate or gate-drained), goes through the exact
  // same re-entrancy guard exactly once.
  const applyExternalNow = (txn: Transaction | readonly Transaction[]): void => {
    loop.runExclusive(() => {
      const applied = loop.applyExternal(txn, {
        snapshotCaret: () => rootBinding.debugSnapshotCaretAsAnchor(),
        afterApply: () => {
          rootBinding.update();
          refreshCellLayer();
        },
        restoreCaret: (snap, postDoc) => rootBinding.debugRestoreCaretFromAnchor(snap, postDoc),
      });
      if (applied) notify();
    });
  };
  // composition.ts (Task 1) owns the "buffer or apply now?" decision; mount owns the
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

  // CONDITIONAL RESTORE, shared by `refresh` and `setDoc` below (Task 9 fix round 1: `setDoc`
  // was restoring UNCONDITIONALLY -- the exact defect `refresh`'s own restore was fixed for,
  // Task 8/task-8-report.md -- which reopened it for any `setDoc` caller, including a presence
  // repaint that disturbs nothing). A reconcile removes and re-appends a block's inline nodes
  // whenever its inline shape changes, which collapses any live Range anchored inside them, so
  // a restore is still needed when a reconcile genuinely moved the caret -- but writing on
  // EVERY call fires a spurious `selectionchange` that newsprint's presence publisher listens
  // to (POST, echo, repaint, write, POST). A fix that depends on two OTHER dampers (B1's echo
  // gate, the butler's `json === lastSelection` guard) to avoid oscillating is the wrong shape.
  // Restore only when the reconcile actually disturbed the selection. Direction is part of
  // "disturbed": identical lo/hi with a flipped backward flag is a different selection, and
  // comparing offsets alone would skip a restore that was needed.
  //
  // NAMED HOLE (final review, Minor 3) -- the no-op guarantee does NOT hold for a selection
  // inside a nested editing host (a table cell). The two sides of the comparison below use
  // different foreignness rules: `live` comes from `rootBinding.selectionOffsets()`, which
  // returns `null` for a cell-interior selection (`isForeign`, the ADR 017 nested-host
  // limitation), while `want` comes from raw `resolveAnchor`. So `intact` is always false there
  // and a cell selection reads as "disturbed" on every call -- i.e. it still gets the
  // UNCONDITIONAL restore, exactly as it did before Task 8. Byte-identical to pre-Task-8
  // behaviour, so it is not a regression and nothing observable is broken; what is wrong is only
  // the SCOPE of the invariant, which is why it is named here rather than quietly implied. The
  // real fix is mapping cell-interior selections through the seam (the same deferred work
  // `applyExternal`'s root-binding-only caret snapshot is waiting on), not a patch here.
  const restoreCaretIfDisturbed = (
    snap: { lo: Anchor; hi: Anchor; backward?: boolean },
    docAfter: Doc,
    label: "refresh" | "setDoc",
  ): void => {
    try {
      const want = { lo: resolveAnchor(docAfter, snap.lo), hi: resolveAnchor(docAfter, snap.hi) };
      const live = rootBinding.selectionOffsets();
      const intact = live !== null
        && live.from === want.lo && live.to === want.hi
        && (live.backward === true) === (snap.backward === true);
      if (!intact) rootBinding.debugRestoreCaretFromAnchor(snap, docAfter);
    } catch (e) {
      opts?.onSkip?.({
        code: "hook-threw",
        detail: `${label} restoreCaret: ${e instanceof Error ? e.message : String(e)}`,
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
    // Narrow also means cheap and unambiguous: one selector, no per-key reasoning, and nothing a
    // legitimate render can trip — a reconcile that leaves zero owned blocks is already a bug.
    if (rootEl.querySelector(":scope > [data-z]") !== null) return;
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

  return {
    getDoc: () => loop.getDoc(),
    escapes: () => escapes,
    composedMutations: () => composedMutations,
    crossBlockDeclines: () => crossBlockDeclines,
    staleMapDeclines: () => staleMapDeclines,
    bailed: () => bailed,
    fallbacks: () => fallbacks,
    multiRange: () => multiRange,
    touched: () => rootBinding.touched(),
    removed: () => rootBinding.removed(),
    // Every mutating MountHandle entry point below routes through `loop.runExclusive`
    // (ADR 017 Task 2, re-entrancy). Internal DOM-event-driven edits (typing, Cmd+B,
    // Cmd+Z, Tab/Backspace/Delete structural edits, etc.) call the binding's own
    // methods directly, bypassing THIS wrapper -- but they are NOT exempt from
    // re-entrancy: a listener's synchronous `dispatch`/`applyExternal` call can be
    // triggered from a NATIVE gesture's `onCommit` firing exactly as easily as from
    // one of these API entries. Each native call site (onInput's main edit tail,
    // tryFormat/tryLink's `doMark` calls, onKeyDown/onInput's undo/redo branches,
    // indentItem/outdentItem/mergeWithChildren/mergeIntoPrevious/mergeForward) wraps
    // its OWN commit -> syncDom -> pushUndo tail in `loop.runExclusive` at its own
    // call site instead (see each site's own comment) -- calling `loop.runExclusive`
    // here, on top of an already-wrapped API entry like `toggleMark`/`undo` below,
    // would double-wrap (harmless, since `runExclusive` merely queues when already
    // `committing`, but pure overhead), so the guard lives at the outermost call
    // site of every commit-producing path, native or API, not just here.
    undo: () => loop.runExclusive(() => rootBinding.undo()),
    redo: () => loop.runExclusive(() => rootBinding.redo()),
    toggleMark: (markType) => loop.runExclusive(() => activeBinding().binding.toggleMark(markType)),
    link: (url) => loop.runExclusive(() => activeBinding().binding.link(url)),
    toggleList: () => loop.runExclusive(() => activeBinding().binding.toggleList()),
    todoList: () => loop.runExclusive(() => activeBinding().binding.todoList()),
    details: () => loop.runExclusive(() => activeBinding().binding.details()),
    setBlockType: (type) => loop.runExclusive(() => activeBinding().binding.setBlockType(type)),
    insertText: (text) => loop.runExclusive(() => activeBinding().binding.insertText(text)),
    dispatch: (op, opts) => loop.runExclusive(() => activeBinding().binding.dispatch(op, opts)),
    dispatchRoot: (op, opts) => loop.runExclusive(() => rootBinding.dispatch(op, opts)),
    onCommit: (listener) => loop.onCommit(listener),
    applyExternal: (txn) => applyExternalPublic(txn),
    activeMarks: () => activeBinding().binding.activeMarks(),
    // The caret snapshot/restore here uses the SAME primitives `applyExternal` does
    // (`debugSnapshotCaretAsAnchor` / `debugRestoreCaretFromAnchor`), for the same
    // reason: `rootBinding.update()` reconciles, and reconcileBlockInto removes and
    // re-appends a block's inline nodes whenever its inline shape changes -- which collapses
    // any live Range anchored inside them. A decoration set is exactly such a shape change,
    // and remote cursor/selection presence frames repaint decorations on every peer
    // keystroke, so without this a peer merely MOVING THEIR CURSOR through the paragraph you
    // are typing in drops your caret. `refresh` doesn't change the doc, so the anchors
    // re-resolve to the offsets they were taken at; `setDoc` DOES (it is how a peer
    // transaction reaches the screen), so its anchors can legitimately resolve somewhere new
    // -- `restoreCaretIfDisturbed` (above) handles both: it restores only when the live
    // selection no longer matches where the snapshot resolves, in EITHER case.
    //
    // Contained and reported, per ADR 021 row 29 -- the same rule the applyExternal hooks
    // follow: failing to put a caret back is survivable, provided it is said. A silent
    // `try {} catch {}` here would be the swallowed-repaint bug wearing a `try`.
    //
    // WHAT `applyExternal` DOES NOT SHARE (final review, Minor 4). Only TWO of the three write
    // paths restore conditionally: `refresh` and `setDoc` (both via `restoreCaretIfDisturbed`).
    // `applyExternalNow` above still restores UNCONDITIONALLY, through `loop.applyExternal`'s own
    // `restoreCaret` hook. Task 9's ruling was that the invariant belongs to the write path
    // rather than to each caller, and this is the caller that has not been folded in. It is
    // defensible and is deliberately left: `applyExternalNow` only ever runs when a real
    // transaction is being applied, so the reconcile HAS changed the doc and a restore is the
    // expected case, not a spurious write -- and newsprint's repaint loop, the one that made
    // unconditional writes expensive (POST -> echo -> repaint -> write -> POST), reaches the
    // editor through `setDoc`, never through this path. If a third caller of the shared helper
    // ever appears, or `applyExternal` becomes echo-reachable, fold it in rather than reasoning
    // about it again.
    refresh: () => loop.runExclusive(() => {
      const snap = rootBinding.debugSnapshotCaretAsAnchor();
      rootBinding.update();
      refreshCellLayer();
      if (snap !== null) restoreCaretIfDisturbed(snap, loop.getDoc(), "refresh");
      notify();
    }),
    setDoc: (next) => loop.runExclusive(() => {
      const snap = rootBinding.debugSnapshotCaretAsAnchor();
      loop.setDoc(next);
      rootBinding.update();
      refreshCellLayer();
      if (snap !== null) restoreCaretIfDisturbed(snap, next, "setDoc");
      notify();
    }),
    // ADR 023 amendment, refinement 1: the `alloc.observe` half of `applyExternal`, with no
    // `apply()`, no render, no notify beside it -- `loop.observeIds` (txn-loop.ts) IS that
    // half, split out. No `runExclusive` wrap: this never touches `doc`, never calls a hook,
    // so it cannot re-enter anything a listener could observe.
    observeIds: (txn, opts) => loop.observeIds(txn, opts),
    // ADR 023 amendment (clarified 2026-08-03): the production `isComposing` query -- see the
    // interface doc comment. Same underlying read as `compositionState.composing()` below,
    // which stays TEST/DEBUG ONLY (it also exposes `drained()`, which this does not).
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
    debugResolveDomPoint: (node, offset) => rootBinding.debugResolveDomPoint(node, offset),
    debugSnapshotCaretAsAnchor: () => rootBinding.debugSnapshotCaretAsAnchor(),
    debugRestoreCaretFromAnchor: (snap, doc) => rootBinding.debugRestoreCaretFromAnchor(snap, doc),
    debugWriteSelection: (sel) => rootBinding.debugWriteSelection(sel),
    debugCell: (key) => {
      const entry = cellBindings.get(key);
      return entry ? { touched: entry.binding.touched, removed: entry.binding.removed, host: entry.binding.host } : undefined;
    },
    // TEST/DEBUG ONLY (Task 2) -- see the MountHandle interface doc comment above.
    compositionState: {
      composing: () => gate.composing(),
      drained: () => gate.drainedCount(),
    },
    destroy: () => {
      observer.disconnect();
      for (const entry of cellBindings.values()) {
        entry.cleanup?.();
        entry.binding.destroy();
      }
      cellBindings.clear();
      rootBinding.destroy();
      listeners.clear();
    },
  };
};

// txn-loop.ts -- the DOM-free transaction loop (the mount-transaction-seam deferral): commit -> history -> clock -> notify contains NOTHING
// DOM-shaped -- it was welded to the DOM mount only by construction history. This module
// makes the IMPLEMENTATION match the already-DOM-free public signatures
// (`Transaction`/`Op` in, `Transaction` out) so a future headless-core extraction is a
// FILE MOVE, not a refactor: `mount.ts` calls INTO this module, never the reverse (see
// `txn-loop.purity.test.ts`'s grep gate, which enforces the arrow points one way).
//
// Owns: the authoritative `Doc`, the `History`, the session `Allocator`, `commit(txn,
// origin)` (apply + clock-advance via `alloc.observe` -- Pin 1, symmetric with
// `applyExternal` below, load-bearing for `dispatch`'s caller-built ops -- + history + the
// queued onCommit notify), whole-editor `undoRedo`, the `onCommit` listener set + its
// drain, the re-entrancy queue (`runExclusive`), and `applyExternal`'s semantics (apply
// every txn's ops in order onto the ONE doc, advance the allocator's clock past every id
// the ops carry via `alloc.observe` -- Pin 1 -- and add NO History entry).
//
// What does NOT live here, on purpose: rendering (syncDom/reconcile), the caret/text-
// cursor snapshot (reading the platform's live text cursor is a DOM concern), and the
// bare doc-change `subscribe`/`notify` ping. Those stay in mount.ts, which supplies them
// to `applyExternal` as callbacks (`snapshotCaret`/`restoreCaret`/`afterApply`) -- a
// small, honest interface using only `@zettel/model` types (`Doc`, `Anchor`), never a
// platform-UI type.
import {
  apply,
  createAllocator,
  marker,
  spliceAt,
  tx,
  emptyHistory,
  commit as historyCommit,
  undo as historyUndo,
  redo as historyRedo,
  highClock,
  MAX_CLOCK,
  pid,
  propsIds,
  recordHint,
  defaultSchema,
  type Allocator,
  type Anchor,
  type Doc,
  type HintLink,
  type History,
  type Op,
  type PositionId,
  type Run,
  type Schema,
  type SkipCode,
  type SkipSink,
  type Transaction,
} from "@zettel/model";

// Transactions OUT (the mount transaction seam): who "caused" a committed
// transaction, threaded from the commit site all the way to `onCommit`'s listeners.
// "edit" covers every gesture/programmatic edit that isn't dispatch/undo/redo -- typing,
// toggleMark/link/toggleList/insertText, and their internal multi-transaction bursts
// (e.g. a pending-mark consume alongside a typed insert) all tag "edit". `applyExternal`
// integrates a transaction WITHOUT going through this seam at all -- no CommitOrigin
// exists for it because it never reaches onCommit.
export type CommitOrigin = "edit" | "dispatch" | "undo" | "redo";

// The caret/selection snapshot `applyExternal` preserves across a batch of integrated
// transactions (amendment 3): an ANCHOR pair, not raw offsets -- `Anchor` (from
// `@zettel/model`) re-resolves to the same logical character after an edit shifts
// offsets around it. Reading/writing the live text cursor to produce/consume one of
// these stays in mount.ts; this module only ever carries the anchor value through.
export interface CaretAnchorSpan {
  lo: Anchor;
  hi: Anchor;
}

// The DOM layer's hooks into `applyExternal` (mount-transaction-seam design doc,
// "Grounding to confirm in the plan (amendment 3)"): all three are optional so a
// DOM-free caller (a future headless host, or a test exercising the loop directly) can
// omit caret handling and rendering entirely. `snapshotCaret` reads the live text cursor
// as an anchor BEFORE any integration; `afterApply` re-renders every live host against
// the post-integration doc; `restoreCaret` writes the anchor's post-integration
// resolution back as the live text cursor. Called in that order (snapshot happens before
// the loop touches `doc` at all -- see `applyExternal` below).
export interface ApplyExternalHooks {
  snapshotCaret?: () => CaretAnchorSpan | null;
  afterApply?: () => void;
  restoreCaret?: (snap: CaretAnchorSpan, doc: Doc) => void;
}

export type CommitListener = (txn: Transaction, meta: { origin: CommitOrigin }) => void;

export interface TxnLoop {
  getDoc(): Doc;
  getHistory(): History;
  readonly alloc: Allocator;
  // The vocabulary this loop edits against: the block a blockless doc is repaired with, and the
  // mark edge rules undo and redo rebuild marks with. The same object the caller passed in.
  readonly schema: Schema;
  // Commands IN / undo / redo's shared seam: apply `txn` to the ONE authoritative doc and
  // record it in `History` (`before` -- the doc `txn` was applied to -- is exactly what
  // `History.commit` needs to build the invert). Queues `{ txn, origin }` for `onCommit`'s
  // listeners -- see `drainCommits` -- rather than firing them inline, so a caller (e.g. a
  // pending-mark-consume burst that calls `commit` twice under one gesture) can batch
  // several commits before draining once at its own render choke point.
  commit(txn: Transaction, origin: CommitOrigin): void;
  // Whole-editor undo/redo of the shared history. Returns false (an exact no-op) when
  // there is nothing to undo/redo -- `history.ts`'s `undo`/`redo` signal this by handing
  // back the SAME history ref. On success, queues the fresh counter-transaction
  // `history.ts` just appended for `onCommit`, tagged with this call's own origin.
  undoRedo(kind: "undo" | "redo"): boolean;
  // The Lamport clock the next local transaction is stamped with: one past the current doc's
  // high-water mark (`highClock`), so a local write outranks every stamp this seat has seen --
  // capped at `MAX_CLOCK`, where a local write ties on clock and the name decides.
  // `commit` and `undoRedo` stamp with it; a view that trial-applies a not-yet-committed
  // transaction to learn offsets stamps the trial with it too, so the trial and the commit agree.
  // The same holds for ANY command author who trial-applies ops before handing them to the loop
  // (to check a conversion took, or that a delete bid would win): stamp the trial with this
  // clock, or with `Math.min(highClock(doc) + 1, MAX_CLOCK)` -- the equivalent -- where no loop
  // is in reach (uncapped, one past the ceiling reads as 0). A trial at clock 0 loses to every
  // stamp the engine has already written.
  nextClock(): number;
  // Registers a listener for every future `commit`/`undoRedo` (once drained). Returns an
  // unsubscribe function.
  onCommit(listener: CommitListener): () => void;
  // Fires every queued `onCommit` listener, in commit order, draining the queue. The
  // caller (mount.ts's `syncDom`) calls this AFTER its own render, so a listener always
  // observes the doc/DOM already in its post-commit, post-render state.
  drainCommits(): void;
  // Re-entrancy guard: while one `fn` is running (including any
  // `drainCommits()` it triggers), a NESTED call is queued instead of recursing -- see the
  // module-level doc comment on `runExclusive`'s implementation below. `fn` is an opaque
  // `() => void`; this module never inspects what it does, so wrapping a DOM-touching
  // mount-level call costs nothing here.
  runExclusive(fn: () => void): void;
  // Transactions IN (Task 4): integrate a peer's transaction(s) into the local
  // doc. Applies every txn's ops, IN THE ORDER GIVEN (the caller's causal contract), to
  // the ONE authoritative doc, accumulating all of them before the single `afterApply`
  // hook at the end (a client catching up on hundreds of queued txns after reconnect must
  // not pay hundreds of renders). Adds NO History entry -- per-user undo (the
  // collaborative-undo policy) undoes only the local user's own edits, never a peer's.
  // But bypassing History must NOT bypass the id clock (Pin 1, load-bearing): every op id
  // integrated here is fed to the allocator's `observe`, bumping its own same-peer
  // high-water strictly past it -- see `idsInOp`'s doc comment below for why this must
  // include ids nested inside an island's opaque props/change payload, not just an op's
  // own top-level id. Returns false (no hooks called, no doc mutation) for an empty batch
  // -- lets a caller gate its own post-call side effect (e.g. mount's bare `notify()` doc-
  // change ping) on whether anything actually happened, without re-deriving the
  // array-normalize-and-empty-check this function already does internally.
  applyExternal(txn: Transaction | readonly Transaction[], hooks: ApplyExternalHooks): boolean;
  // Replace the doc with one the Store already derived. Deliberately NOT `commit`
  // (no History, no pendingCommits) and NOT `applyExternal` (nothing to integrate -- the
  // ordering decision already happened upstream, which is the entire point).
  setDoc(next: Doc): void;
  // THE READING HINT CHAIN, drained. Every txn this loop has APPLIED since the last drain, in
  // apply order -- hand it to `readingOf(loop.getDoc(), loop.takeHints())` and a Reading miss is
  // repaired by folding those txns instead of re-walking the record. `undefined` means "no usable
  // chain": nothing was applied, or the chain was DROPPED because `setDoc` replaced the doc
  // wholesale and no sequence of txns describes that jump.
  //
  // Draining is DESTRUCTIVE. A chain nobody consumed is dropped rather than retained: it is a
  // hint, not a log, and each link pins a `Doc`. Same contract, same reasons and the same
  // 64-link retention bound as the replay Store's own `takeHints` (store.ts) -- one mechanism,
  // two seams, so a reader who has understood one has understood both.
  takeHints(): readonly HintLink[] | undefined;
  // Advance the allocator's clock past every id `txn`
  // carries -- exactly the `alloc.observe` half of `applyExternal`, WITHOUT applying any op,
  // rendering, or notifying. The Store is the only materializer (setDoc is how its doc
  // reaches the screen); what this closes is the id-clock side of that split, so a peer's
  // (or this seat's OWN second allocator's -- the two-allocators-one-seat case) ids are
  // observed the instant they arrive, never deferred to whenever a render happens to be
  // safe to paint.
  //
  // `opts.resolveAgainst` (final whole-branch review, C1) USED to name the doc an `op:"island"`
  // change resolved its target island's type against, so the type's `idsInChange` facet could
  // enumerate the change's ids. Ids in a change are now found structurally (`propsIds`), with no
  // facet and no doc, so the option is accepted and ignored; omitting it is equally correct.
  observeIds(txn: Transaction | readonly Transaction[], opts?: {
    /** @deprecated Accepted and ignored: ids in a change are found structurally, with no doc. */
    readonly resolveAgainst?: Doc;
  }): void;
}

// Pin 1 support (clock-advance): every PositionId an `Op` directly carries -- a
// splice's deleteIds/reviveIds/livenessId + its inserted content's ids, a mark's own id, an
// island op's islandId -- plus the islandId of every step in the op's own `path` (an
// already-allocated id, cheap to include). Used ONLY to feed `alloc.observe`, from BOTH
// `commit` (every local commit, dispatch's caller-built ops included) and `applyExternal`
// (a peer's transaction) below -- the same enumeration, the same guarantee, on both sides
// of the seam.
//
// An island CHANGE's payload (`IslandChange.change: unknown`) and an inserted island run's
// `props`/`slots` are opaque to CORE. Two closes that gap, both liberal (report every id you
// know about, minted or referenced -- `alloc.observe` no-ops on a non-advancing id, so
// over-reporting is harmless):
//   - `idsInRun`, for a non-text (island) run, additionally scans its `props` STRUCTURALLY for
//     ids (`propsIds`, @zettel/model: any `peer`+`counter` object, plus an id range's last
//     counter) -- never through the type's `idsInProps` facet, which throws on malformed peer
//     props: that threw out of `applyExternal` AFTER `doc` had advanced, leaving the batch
//     half-integrated, and a swallowed throw would let the allocator re-mint an id that
//     exists. It also answers for an unregistered type. It then recurses into every
//     slot Doc -- each slot's own runs (via `idsInRun` again, so a nested island inside a
//     slot is covered too) and its `markOps` ids. This is what makes an INSERTED,
//     already-populated island (e.g. a splice bringing in a `tableIsland(...)` with live
//     rows/cols/cells) advance the clock past every id it carries, not just its own
//     top-level `r.id`.
//   - `idsInOp`, for an `op:"island"` change, scans the change PAYLOAD with the same
//     structural `propsIds` (e.g. table's `addRow.id`, `mergeCells.id`/anchors/rows/cols,
//     every `setRowLiveness.livenessId`; comment's `setResolved.id`, `react.target`) --
//     never through the target type's `idsInChange`: a malformed payload the facet's
//     `applyChange` tolerates (`mergeCells` with `rows: 5`) made `idsInChange` throw AFTER
//     `doc` had advanced, so the rest of the batch never applied. Needing no facet, it also
//     needs no doc to resolve the target island's type in, so a change whose island this
//     loop's doc does not hold yet is covered too.
const idsInRun = (r: Run): PositionId[] => {
  if (r.kind === "text") return Array.from({ length: r.text.length }, (_, i) => pid(r.startId.peer, r.startId.counter + i));
  const ids: PositionId[] = [r.id];
  if (r.kind === "island") {
    ids.push(...propsIds(r.props));
    for (const slotDoc of Object.values(r.slots)) {
      for (const slotRun of slotDoc.store.runs()) ids.push(...idsInRun(slotRun));
      for (const markOp of slotDoc.markOps) ids.push(markOp.id);
    }
  }
  return ids;
};

const idsInOp = (op: Op): PositionId[] => {
  const ids: PositionId[] = [];
  if (op.op === "splice") {
    ids.push(...op.deleteIds);
    if (op.reviveIds) ids.push(...op.reviveIds);
    if (op.livenessId) ids.push(op.livenessId);
    if (op.insert) for (const r of op.insert.content) ids.push(...idsInRun(r));
  } else if (op.op === "mark") {
    ids.push(op.markOp.id);
  } else if (op.op === "island") {
    ids.push(op.islandId, ...propsIds(op.change));
  } else if (op.op === "island-file") {
    // A brand-new island entering the record via the doc-level collection — same clock-advance
    // obligation as an inserted island run: observe its id and every id its slots carry.
    ids.push(...idsInRun(op.island));
  }
  if (op.op !== "island-file" && op.path) for (const step of op.path) ids.push(step.islandId);
  return ids;
};

// The `alloc.observe` half of `applyExternal`'s per-txn loop, split out so `observeIds` (below) can drive it without the `apply()` half beside it.
// It needs no doc: every id is found in the transaction itself (an island change's payload by
// the structural scan, not by resolving the target island's type in some doc).
//
// UNDER-REPORTING IS NOT SAFE HERE (final whole-branch review, C1 -- this comment used to
// claim the opposite, and `observeIds`' own comment 200 lines below correctly said "a miss
// here is PERMANENT"). The self-healing story is true of the STORE's allocator, which
// re-observes on its next full replay, and false of the EDITOR's, which never re-walks
// anything: `setDoc` is a bare doc-replace. A miss on this path is a duplicate PositionId in
// an append-only record, with a latency fuse.
const observeOpIds = (alloc: Allocator, t: Transaction): void => {
  for (const op of t.ops) for (const id of idsInOp(op)) alloc.observe(id);
};

// A text run's ids ascend, so its last id stands for all of them.
const observeRun = (alloc: Allocator, r: Run): void => {
  if (r.livenessId) alloc.observe(r.livenessId);
  if (r.kind === "text") return alloc.observe(pid(r.startId.peer, r.startId.counter + r.text.length - 1));
  alloc.observe(r.id);
  if (r.kind !== "island") return;
  for (const id of propsIds(r.props)) alloc.observe(id);
  for (const slot of Object.values(r.slots)) observeDoc(alloc, slot);
};

const observeDoc = (alloc: Allocator, d: Doc): void => {
  for (const r of d.store.runs()) observeRun(alloc, r);
  for (const r of d.unplaced.values()) observeRun(alloc, r);
  for (const m of d.markOps) alloc.observe(m.id);
};

const REFUSALS: ReadonlySet<SkipCode> = new Set(["insert-ids-not-ascending", "anchor-absent", "target-absent"]);

export const createTxnLoop = (
  initialDoc: Doc,
  opts?: { peer?: string; alloc?: Allocator; onSkip?: SkipSink; schema?: Schema },
): TxnLoop => {
  let doc = initialDoc;
  const { schema = defaultSchema } = opts ?? {};
  // The session Allocator. DEFAULT (no `opts.alloc`): a fresh `createAllocator(peer, 1)` -- a
  // distinct peer from the base doc's authors, so its ids never collide with the seed (the
  // long-standing contract; unchanged for every existing consumer). INJECTED (`opts.alloc`): the
  // caller hands in its own Allocator instead -- the seam a consumer needs when the editor's peer
  // is NOT distinct from the seed doc's own authoring peer (e.g. `@zettel/editor` mounting a
  // region of a record authored by that SAME peer). Either way the allocator observes the seed
  // doc, so this loop's ids outrank every id in it and its inserts sort as causally later.
  const alloc = opts?.alloc ?? createAllocator(opts?.peer ?? "user", 1);
  observeDoc(alloc, initialDoc);
  // The session's History: the caller is itself the local peer (same id the allocator
  // above uses), and every committed edit AND every undo/redo becomes one HistoryEntry --
  // see history.ts. `history` carries NO caret/selection field, ever (Doc/History purity).
  let history: History = emptyHistory(alloc.peer);

  // Transactions OUT: `onCommit` listeners + the queue every commit site (`commit`,
  // `undoRedo`) pushes onto instead of firing listeners inline. Queueing is what lets a
  // burst of TWO transactions committed under one caller-side gesture (a typed insert
  // that also consumes a pending mark) surface as two separate onCommit firings at the
  // caller's single render choke point, in commit order.
  const commitListeners = new Set<CommitListener>();
  const pendingCommits: { txn: Transaction; origin: CommitOrigin }[] = [];

  // ── THE READING HINT CHAIN (Task 9) ─────────────────────────────────────────────────────────
  //
  // Recorded at each of the three sites that actually call `apply` on the authoritative doc --
  // `commit`, `undoRedo` and `applyExternal` -- at the moment they apply, which is the only
  // moment both the doc BEFORE and the doc AFTER are in hand. Reconstructing them afterwards is
  // exactly the guess `verifies` (packages/model/src/reading.ts) exists to reject, and building
  // the link anywhere but `recordHint` is forbidden by a grep-gate for the reason that function's
  // header states.
  //
  // WHY THIS LOOP AND NOT ONLY THE STORE. The Store (store.ts) is the collaboration client's
  // engine; the DOM mount commits through THIS loop, so a keystroke's own reads see hints only if
  // this seam emits them. Measured before it did, one Enter at 512 blocks: 2 `runs()` walks per
  // keystroke, EVERY keystroke -- one from `enumerateHostBindings` (not a memo miss, not this
  // task's) and one from `recomputeIndex` behind a Reading memo that had never seen the store the
  // previous commit produced.
  //
  // `null` means the chain is BROKEN: `setDoc` replaces the doc with one the Store
  // derived, and no sequence of txns this loop applied describes that jump. Offering a chain
  // across it would manufacture a `hint-rejected` -- whose triage note says "chase the seam" --
  // for a doc that is honestly just unknown to the memo. `observeIds` records nothing either: it
  // applies nothing, it only observes ids.
  const HINT_CHAIN_LIMIT = 64;
  let hints: HintLink[] | null = [];
  const recordApplied = (before: Doc, txn: Transaction, after: Doc): void => {
    if (hints === null) return;
    hints.push(recordHint(before, txn, after));
    if (hints.length > HINT_CHAIN_LIMIT) hints = null; // an undrained chain may not out-retain the memo it repairs
  };
  const takeHints = (): readonly HintLink[] | undefined => {
    const chain = hints;
    hints = [];
    return chain === null || chain.length === 0 ? undefined : chain;
  };

  const onCommit = (listener: CommitListener): (() => void) => {
    commitListeners.add(listener);
    return () => commitListeners.delete(listener);
  };

  const drainCommits = (): void => {
    while (pendingCommits.length > 0) {
      const { txn, origin } = pendingCommits.shift()!;
      for (const l of [...commitListeners]) l(txn, { origin });
    }
  };

  // The ONE authoritative doc+history mutation seam, shared by EVERY commit path (a plain
  // edit, dispatch, or -- through path-prefixing the caller does BEFORE calling this -- a
  // nested-host edit). Applies the transaction to the doc and records it in history.
  // ── THE EMPTY-DOC INVARIANT (2026-08-07) ───────────────────────────────────────────────
  //
  // Reported as DATA LOSS: backspace at offset 0 of an empty doc deletes the only block
  // marker, the doc reaches zero blocks, and the browser then accepts typing straight into
  // the contenteditable host as raw text nodes THE MODEL NEVER SEES. Everything downstream reads
  // the model, so the author's text is gone at save time while still on screen. Reproduced on the
  // main editor as well as the composer, which is why the repair lives here and not in a surface.
  //
  // Raw DOM text the model never sees is a SECOND SOURCE OF DOCUMENT TRUTH -- exactly what the rule
  // "the editor derives from the Store" exists to forbid.
  //
  // THE INVARIANT IS VIEW-SIDE, deliberately. "a doc never has zero blocks" would be wrong
  // under collaboration: a peer can legitimately tombstone the last block in an append-only
  // record, and the model must be able to represent that. What must hold is that a projection
  // with zero body blocks RENDERS AS ONE EMPTY TEXT BLOCK BACKED BY A MINTED BLOCK, so there is
  // never a DOM position a keystroke can land in that the model does not own. Stated that way
  // round, the multi-seat case comes for free.
  //
  // IT LIVES IN THIS LOOP because the repair must MINT, and this is where the session allocator
  // is. Repairing from @zettel/editor was tried and reverted: MountHandle exposes no allocator
  // and `dispatch` takes caller-minted ops, so that layer would need a SECOND allocator under one
  // peer -- the collision hazard a single shared allocator exists to prevent, which fails as
  // a duplicate-id generator with a latency fuse rather than loudly.
  //
  // The repair is an ORDINARY transaction through this same `commit` -- history, onCommit,
  // allocator observation and all. Never a silent mutation (the project's own correction rule).
  const hasNoBlocks = (d: Doc): boolean => {
    for (const r of d.store.runs()) if (r.kind === "marker" && !r.deleted) return false;
    return true;
  };

  // Recursion terminates by construction: the repair leaves exactly one live marker, so the
  // nested call's own guard returns immediately.
  const repairBlockless = (): void => {
    if (!hasNoBlocks(doc)) return;
    const op = spliceAt(doc, 0, 0, [marker(alloc.alloc(1)[0]!, schema.textBlock)]);
    commit(tx({ origin: "repair-empty-doc", peer: alloc.peer }, op), "dispatch");
  };

  // THE CLOCK (causal-clock). This loop is one of the two engines allowed to choose a clock, and
  // it chooses one past everything the doc holds. `highClock` is memoized and carried forward by
  // `apply` -- including the clock of an insert-only transaction, which leaves no stamp a cold walk
  // could find -- so the lineage is warmed once below, at construction.
  //
  // AT THE CEILING: a clock is a safe integer (`validClock`), so once `highClock(doc)` is
  // `MAX_CLOCK` this cannot advance (one above it would read as 0 and lose to everything clocked).
  // It stamps WITH the ceiling instead: the write ties on clock and the name decides. A peer that
  // writes the maximum clock pins the doc to name order permanently; this is a documented
  // limit, chosen over refusing writes. A host that replays a log ordered by `(seq, peer,
  // counter)` with seq equal to the clock has the same exposure for this loop's transactions at
  // the ceiling as the Store would (which is why the Store refuses there; see store.ts).
  const nextClock = (): number => Math.min(highClock(doc) + 1, MAX_CLOCK);

  const commit = (handed: Transaction, origin: CommitOrigin): void => {
    // Stamp FIRST: apply, the hint chain, History and the onCommit listeners all see this one
    // stamped object, never the clockless one the caller built.
    const txn: Transaction = { ...handed, meta: { ...handed.meta, clock: nextClock() } };
    const before = doc; // History.commit wants the doc the transaction was applied to
    // A caller-built transaction holds the whole doc, so a refused or trimmed splice is a bug in it:
    // throw inside apply, before doc, history or the allocator move. Other skips go to the host's sink.
    doc = apply(doc, txn, (skip) => {
      if (REFUSALS.has(skip.code)) throw new Error(`commit refused: ${skip.code}: ${skip.detail}`);
      opts?.onSkip?.(skip);
    });
    recordApplied(before, txn, doc);
    // Pin 1 symmetry (mount-transaction-seam Task 7 acceptance -- the seam gap the
    // acceptance surfaced): `dispatch` commits CALLER-BUILT ops through this exact seam
    // (origin "dispatch"), with ids the caller minted -- possibly under this allocator's
    // OWN peer (another session of the same user, or a caller that pre-allocated ids some
    // other way), but never through THIS allocator's `alloc()`. Without observing them
    // here, this allocator's high-water stays wherever it was, so a LATER native edit
    // (typing, toggleMark, ...) could mint an id that collides with -- or ranks BELOW --
    // an id the caller already committed under the same peer, silently losing pidCompare
    // dominance, exactly the failure `applyExternal` already guards against
    // for a peer's transaction (see `applyExternal` below and its own doc comment). Fixed
    // the SAME way, and for every origin (not just "dispatch"): observe every op id THIS
    // commit just integrated. For "edit"/"undo"/"redo", the ids already came from THIS allocator's own
    // `alloc()` (planEdit/history mint through it directly), so observing them here is a
    // provably harmless no-op (`observe`'s contract: id.counter < next -> no-op) -- this is
    // not origin-gated because it doesn't need to be, and gating it would just be an
    // untested special case for no benefit.
    observeOpIds(alloc, txn);
    history = historyCommit(history, txn, before);
    // Transactions OUT: queue for onCommit, drained by the caller at its own render choke
    // point (never fired here -- this runs mid-commit, before the render this same
    // gesture still owes).
    pendingCommits.push({ txn, origin });
    repairBlockless(); // the invariant, held after every commit -- see its doc comment above
  };

  // Whole-editor undo/redo of the shared history. Returns false (exact no-op) when
  // nothing is left to undo/redo -- undo()/redo() hand back the SAME history ref.
  const undoRedo = (kind: "undo" | "redo"): boolean => {
    const before = history;
    const beforeDoc = doc;
    const clock = nextClock();
    const result = kind === "undo" ? historyUndo(history, doc, alloc, clock, schema) : historyRedo(history, doc, alloc, clock, schema);
    if (result.history === before) return false;
    doc = result.doc;
    history = result.history;
    // undo()/redo() (history.ts) APPEND exactly one fresh entry -- the counter-transaction
    // they just applied -- so its `.tx` is the exact committed Transaction onCommit owes its
    // listeners, tagged with this call's own origin, and `result.doc` is what applying it
    // produced: both endpoints in hand, at this line and nowhere else.
    //
    // DERIVED ONCE, PASSED TWICE. The hint used to re-derive `log[log.length - 1]!.tx`
    // independently three lines above this `const` -- two spellings of "the txn just applied",
    // which made `undoRedo` the ONE recording site in the repo that INFERS its transaction
    // across a module boundary (from `history.ts`'s append contract) rather than handing over
    // the same variable it just applied, as `commit`, `applyExternal`, `store.ts` and
    // `mount.ts` all do. That is exactly the residual `reading.ts`'s "one construction site"
    // header names as caught by nothing -- a SINGLE-transaction seam recording some OTHER
    // transaction entirely, with no batch asymmetry for a compound gate to exploit. Keep the
    // two consumers on one binding; re-deriving either one re-opens it.
    const entry = result.history.log[result.history.log.length - 1]!;
    recordApplied(beforeDoc, entry.tx, doc);
    pendingCommits.push({ txn: entry.tx, origin: kind });
    return true;
  };

  // Re-entrancy guard: every mutating entry point a listener could
  // reach (dispatch/undo/redo) routes through `runExclusive`. While one such call is in
  // flight (including the synchronous `drainCommits()` the caller's own render triggers),
  // `committing` is true; a listener that synchronously calls back in (a bot
  // auto-responder, a lint-on-commit) does NOT recurse into a nested commit -> history ->
  // render loop -- its call is pushed onto `pendingLoopCalls` and returns immediately.
  // Once the ORIGINAL call's try/finally unwinds (committing back to false), the `while`
  // below drains that queue one at a time, each iteration itself wrapped in the same
  // guard -- so a listener that keeps re-dispatching forever would loop here forever too
  // (a caller footgun, not unbounded RECURSION: the stack never grows past this one
  // `runExclusive` frame, only the queue grows/drains iteratively).
  let committing = false;
  const pendingLoopCalls: (() => void)[] = [];
  const runExclusive = (fn: () => void): void => {
    if (committing) {
      pendingLoopCalls.push(fn);
      return;
    }
    committing = true;
    try {
      fn();
    } finally {
      committing = false;
    }
    while (pendingLoopCalls.length > 0) {
      const next = pendingLoopCalls.shift()!;
      committing = true;
      try {
        next();
      } finally {
        committing = false;
      }
    }
  };

  // Transactions IN (Task 4): integrate a peer's transaction(s) -- see the
  // `TxnLoop.applyExternal` doc comment above for the full contract. Deliberately does NOT
  // go through `commit` (no History.commit, no pendingCommits push -- this is exactly what
  // "bypasses History, never fires onCommit" means) -- it drives the doc mutation and
  // clock-advance directly, then hands off to the caller's hooks for render/caret, once,
  // over the whole batch.
  const applyExternal = (txn: Transaction | readonly Transaction[], hooks: ApplyExternalHooks): boolean => {
    const txns = Array.isArray(txn) ? txn : [txn as Transaction];
    if (txns.length === 0) return false;
    // Snapshot the local caret/selection as an anchor BEFORE any integration -- anchors
    // re-resolve to the same logical character regardless of what the integrated ops do
    // (amendment 3), so this is taken once, against the pre-integration doc.
    const snap = hooks.snapshotCaret ? hooks.snapshotCaret() : null;
    for (const t of txns) {
      // Apply in the ORDER GIVEN (the caller's causal contract) directly onto the ONE
      // authoritative doc, accumulating every txn's ops before the single afterApply hook
      // below -- no History.commit, no onCommit queueing. `opts?.onSkip` (Task 5b): this is
      // the THIRD apply() call site (loadDoc and Store's replay are the other two) and the
      // one a host's peer-txn path folds through -- without wiring the sink
      // here, an unregistered-island-type/island-absent/unaddressable-offset in a peer's
      // transaction stays silent on this path while the Store side already reports
      // it, one running app with two integration paths and opposite behaviour.
      const beforeThis = doc;
      doc = apply(doc, t, opts?.onSkip);
      recordApplied(beforeThis, t, doc);
      // Pin 1: advance the shared allocator's own same-peer high-water past every op id
      // this txn just integrated, so a LATER local undo's fresh counter-op is guaranteed to
      // dominate (pidCompare) any same-peer op integrated here. `observe` no-ops for a
      // different peer's id.
      observeOpIds(alloc, t);
    }
    // CONTAINMENT. These two hooks are PRESENTATION: they repaint and they move
    // a caret. A throw in either used to propagate out of applyExternal and skip the caller's
    // notify(), so a cosmetic failure silently killed a correctness one -- the surface simply
    // stopped repainting when a peer's write landed, with nothing a user could see.
    //
    // The `doc = apply(...)` loop ABOVE is deliberately NOT contained: failing to mutate the
    // Doc is a correctness failure and stays loud. Failing to paint it is survivable --
    // provided it is said, which is what the sink is for. Containment without the report would be
    // this same bug wearing a `try`.
    const runHook = (what: "afterApply" | "restoreCaret", fn: () => void): void => {
      try { fn(); }
      catch (e) {
        opts?.onSkip?.({ code: "hook-threw", detail: `${what}: ${e instanceof Error ? e.message : String(e)}` });
      }
    };
    // ONE re-render for the whole batch, driven by the caller's own hook (mount.ts's
    // rootBinding.update() + refreshCellLayer()).
    runHook("afterApply", () => hooks.afterApply?.());
    // Restore the caret against the POST-integration doc -- resolveAnchor is pure over
    // (doc, anchor), so this lands on the same logical character(s) the snapshot named,
    // wherever the integrated ops left them (amendment 3's three-row gate).
    if (snap && hooks.restoreCaret) runHook("restoreCaret", () => hooks.restoreCaret!(snap, doc));
    return true;
  };

  // Replace the doc with one the Store already derived. Deliberately NOT `commit`
  // (no History, no pendingCommits) and NOT `applyExternal` (nothing to integrate -- the
  // ordering decision already happened upstream, which is the entire point).
  // The chain BREAKS here: no txn this loop applied describes the jump from the old doc to the
  // Store's, so there is nothing honest to offer for it. See the `hints` comment.
  const setDoc = (next: Doc): void => { doc = next; hints = null; repairBlockless(); };

  // See the TxnLoop.observeIds doc comment above for the
  // full contract.
  //
  // HISTORY: this used to resolve each `op:"island"` change's target island TYPE in a doc (the
  // caller's `resolveAgainst`, or a throwaway progressive fold of the batch onto this loop's
  // doc) so the type's `idsInChange` facet could enumerate the payload's ids. That made the
  // answer depend on the doc being current -- a deferred render (the boundary rule) or a
  // non-causal arrival order (a host that hands a sync server's filename-ordered
  // listing straight through) left the island unresolvable and its change's ids PERMANENTLY
  // unobserved, since this editor's allocator never re-walks anything. `idsInOp` now scans the
  // payload structurally (`propsIds`), which needs no facet and no doc, so every id in `txn` is
  // observed whatever doc this loop holds and in whatever order the batch arrives.
  // `resolveAgainst` is accepted and no longer needed.
  const observeIds = (txn: Transaction | readonly Transaction[], _observeOpts?: { readonly resolveAgainst?: Doc }): void => {
    const txns = Array.isArray(txn) ? txn : [txn as Transaction];
    for (const t of txns) observeOpIds(alloc, t);
  };

  // At CONSTRUCTION too, not only after commits: a seed can arrive blockless. A peer tombstoned
  // the last block, a record was authored that way, or -- the reported case -- a previous session
  // left one behind. The surface must never mount onto a doc with nowhere to type.
  // Warm the clock memo first (see `nextClock`): one walk of the seed, after which every doc this
  // loop applies its way to carries its high-water mark forward without a walk.
  highClock(doc);
  repairBlockless();

  return {
    getDoc: () => doc,
    getHistory: () => history,
    alloc,
    schema,
    commit,
    undoRedo,
    nextClock,
    onCommit,
    drainCommits,
    runExclusive,
    applyExternal,
    setDoc,
    observeIds,
    takeHints,
  };
};

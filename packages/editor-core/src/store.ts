// store.ts -- the headless REPLAY Store: the DOM-free editor core the collaboration client
// drives (ADR 017's scheduled headless-core slice; the devx "store front-door"). It is the
// sibling of `txn-loop.ts`: same package, same DOM-free contract (grep-gated by
// txn-loop.purity.test.ts), same three-capability seam vocabulary (commit / onCommit /
// applyExternal) -- but a DIFFERENT engine, because it serves a DIFFERENT convergence need.

// WHY a replay engine and not just `txn-loop`: `txn-loop` keeps ONE authoritative doc mutated
// in place and integrates a peer's transaction by applying it IN ARRIVAL ORDER. That is right
// for the DOM mount (a single local seat; the ADR accepts that coincident-anchor *order* under
// raw delivery is undecided). It is WRONG for the collaboration client, whose first measured
// claim is convergence bit-identical to an oracle: the model's `apply` is NOT order-free to
// byte identity (two agents inserting at the same offset yield "BA" vs "AB" depending on
// order), so applying peers in arrival order would let two replicas that saw the same txn SET
// diverge. This Store instead derives its doc by CANONICAL-ORDER REPLAY -- sort the whole txn
// log by a caller-supplied causal key, reduce `apply` from the base -- exactly `doc-dir.ts`'s
// mechanism, so the same txn set replays to byte-identical bytes on every replica regardless of
// arrival order. (Pin 4: the ORDERING is the caller's responsibility -- the Store sorts by the
// `OrderKey` the caller stamps, it never invents a clock -- and that contract is stated here at
// the boundary, not silently absorbed.)

// What the Store owns: the immutable `base` Doc, a causal-ordered txn `log`, the local-agent
// `History` (for undo/redo), and the id clock. What it does NOT own: the wire (serialization,
// filenames, the Lamport `seq` that FILLS the OrderKey, transport, dedup) -- those stay in the
// collaboration client (`@zettel/collaboration`), which drives this Store. The doc is derived by
// replay and memoized; every mutation invalidates the memo.
//
// The load-bearing decoupling: the DOC is rebuilt from replay, but the HISTORY is maintained
// INCREMENTALLY and never rebuilt. History entries carry a `kind` (edit/undo/redo) and a
// `targetUnit` that a raw re-commit of the txns could not reconstruct -- so undo/redo bookkeeping
// lives in the incremental `History` value while the doc lives in the replay. `txn-loop` couples
// these two into one in-place doc; the Store deliberately keeps them apart.
import {
  apply,
  emptyHistory,
  commit as historyCommit,
  undo as historyUndo,
  redo as historyRedo,
  topUnitToUndo,
  allocRefused,
  EXHAUSTED_COUNTER,
  highClock,
  MAX_COUNTER,
  noIdsLeft,
  propsIds,
  readCounter,
  recordHint,
  type AgentId,
  type Allocator,
  type Doc,
  type History,
  type HintLink,
  type PositionId,
  type Transaction,
  type SkipSink,
} from "@zettel/model";
import { type CommitListener, type CommitOrigin } from "./txn-loop.js";

// The caller-supplied causal sort key for a txn in the log (Pin 4). The Store sorts the log by
// this key and replays, so two replicas that stamped the same keys onto the same txns converge
// byte-identically. Mirrors `doc-dir.ts`'s replay order EXACTLY -- (seq, agent, from-counter) --
// which is why the Store's derived doc is bit-identical to `loadDoc`'s over any history (the
// oracle differential in @zettel/collaboration's store-oracle.test.ts pins this). `seq` is a Lamport-style logical clock
// the collaboration client stamps (strictly above every seq it had integrated when it produced
// the batch); the Store treats it as an opaque primary rank and never advances it.
//
// PROTOCOL PRECONDITION (the caller's, per Pin 4): the key must be UNIQUE per distinct
// transaction across all replicas. `compareOrder` returns 0 on a full (seq, agent, counter) tie,
// so `sort`'s stability then resolves it by local push order -- deterministic within one Store,
// but NOT across replicas. Two distinct txns sharing a key would let replicas that received them
// in different arrival order diverge -- the one thing canonical replay exists to prevent. The
// collaboration client satisfies this because one agent's Lamport `seq` is strictly monotonic and
// different agents never share `agent`; a caller running two sessions under ONE agent must keep
// their seq/counter allocation disjoint.
export interface OrderKey {
  readonly seq: number;
  readonly agent: string;
  readonly counter: number; // the batch's first counter (numeric -- avoids "10" < "5" string misorder)
}

// A peer's transaction plus the causal key to file it under in the log, and the last counter its
// batch consumed under `order.agent` — the range token's END. The Store advances its id clock from
// `consumed` (never a walk of the replayed doc), so it clears EVERY counter a same-agent batch spent
// — livenessIds on tombstones and register-claim ids included, which a doc walk cannot see. The wire
// caller reads this straight off the envelope's `range` (`<from>-<to>`), the append-only ledger of
// spent names; a same-agent reload therefore never re-sells a counter an earlier op already consumed.
export interface ExternalEntry {
  readonly txn: Transaction;
  readonly order: OrderKey;
  readonly consumed: number;
}

// What a local mutation (commit/undo/redo) reports back to the wire: the exact committed
// Transaction, plus the id range it consumed under this session's allocator (`from`..`from+used-1`)
// so the client can name the txn file and stamp its envelope range. The client fills the
// OrderKey's `seq` itself (Lamport) -- the Store already recorded the key it was handed.
export interface StoreCommit {
  readonly txn: Transaction;
  readonly from: number;
  readonly used: number;
}

export interface Store {
  readonly agent: AgentId;
  // The authoritative doc: canonical-order replay of base + every logged txn. Memoized; every
  // mutation invalidates the memo, so this is O(log size) only on the first read after a change.
  getDoc(): Doc;
  // THE TIME MACHINE'S DOOR: the doc after the first `count` entries of the canonical log.
  //
  // BOUNDED, not a whole-record read: it resumes from the newest checkpoint at or before `count`,
  // so it costs at most `count mod CHECKPOINT_STRIDE` applies GIVEN a populated ladder -- which
  // holds on any surface whose editor has derived (`getDoc`'s own loop is what pushes
  // checkpoints). On a Store that has NEVER derived, the ladder is empty and this is O(count)
  // applies from base. That cost class is stated rather than hidden; see the scrubber spec § 3.3.
  //
  // PURE. It writes NOTHING -- not `docMemo`, not `memoCount`, not `hints`, not `checkpoints`.
  // The live editor reads `getDoc()` at every flush-safe boundary and the hint chain is rooted in
  // docs a reader actually read; rewinding either for a reading of the past would regress the
  // live path to pay for a UI. Deriving into a local is what makes that structural.
  //
  // ALL FOUR halves are GATED, in `store.docat.test.ts`: docMemo/memoCount by the apply-budget
  // tests, `checkpoints` by "an un-derived store pays the same price every time", `hints` by "docAt
  // writes no hint links". The last two were added only after the final whole-branch review proved
  // the claim unpinned -- it injected both writes into the loop below and the whole suite stayed
  // green. A purity claim nothing can falsify is a comment, not a contract.
  docAt(count: number): Doc;
  // The canonical order of the log, as keys only -- what the scrubber's strip draws one tick per.
  // O(log length), which is intrinsic: a strip that draws N ticks reads N entries. Keys only, so a
  // caller cannot accidentally hold the whole transaction set alive to colour some pixels.
  logKeys(): readonly OrderKey[];
  // One transaction, by log index -- the hover slip's detail (its kind, its claimed time). Indexed
  // rather than bulk so hovering one tick costs one entry, never the log.
  logTxnAt(index: number): Transaction | null;
  // Commands IN: build a LOCAL transaction against the current doc with a session allocator, then
  // record it (history + log + clock + re-derive), fire onCommit, and report the txn + id range.
  // `seq` is the caller's Lamport rank for this txn's OrderKey; `build` mirrors the client's own
  // per-verb closure (it receives the current doc + a counting allocator and returns the txn plus
  // any extra it wants threaded back, e.g. a comment handle). Throws if `build` consumed no ids.
  commit<T>(seq: number, build: (doc: Doc, alloc: Allocator) => { txn: Transaction; extra: T }): StoreCommit & { extra: T };
  // Whole-editor undo/redo of THIS agent's own edits (local-agent-only History, ADR 012). Undo
  // is a broadcast, not a rewind: it emits the reconciled inverse as a fresh logged+returned txn
  // (the caller posts it to the wire like any other). `{ barrier: true }` when the top unit can't
  // be inverted; `null` when there's nothing to undo/redo. `seq` fills the emitted txn's OrderKey.
  undo(seq: number): StoreCommit | { barrier: true } | null;
  redo(seq: number): StoreCommit | null;
  // Transactions IN: integrate a peer's transaction(s) by appending them to the log under their
  // causal keys and re-deriving by replay. Adds NO History entry (a peer's edit is never in your
  // undo stack) and fires `subscribe` (the doc changed) but NEVER `onCommit` (no echo onto the
  // wire). Idempotency/dedup is the caller's wire concern (filenames) -- pass only new entries.
  // Returns false (no re-derive, no notify) for an empty batch.
  applyExternal(entries: readonly ExternalEntry[]): boolean;
  // Fires per LOCAL commit (edit/undo/redo) with the committed Transaction + origin -- the
  // wire's broadcast trigger. Does NOT fire for applyExternal (no echo). Returns an unsubscribe.
  onCommit(listener: CommitListener): () => void;
  // Fires on ANY doc change (local commit OR applyExternal) -- the "repaint" ping. Returns an
  // unsubscribe. (web/main.ts's newsprint surface re-projects on this; the collaboration gates
  // read the doc directly and don't need it.)
  subscribe(listener: () => void): () => void;
  // Total `apply()` calls doc derivation has made since construction. Exists for ADR 022
  // call-count gates (spy on calls, never wall time) -- the same role `projector()`'s
  // `recomputes()` plays for projection. Not part of the convergence contract.
  debugApplyCount(): number;
  // Total `apply()` calls `docAt` has made since construction -- the scrub-side counterpart to
  // `debugApplyCount`, kept separate so a scrubber's traffic never inflates the ADR 022 budget.
  debugScrubApplyCount(): number;
  // THE HINT CHAIN, drained. Every txn this Store has APPLIED since the last drain, in apply
  // order, as `HintLink`s -- hand it straight to `readingOf(store.getDoc(), store.takeHints())`
  // and a Reading miss is repaired by folding those txns instead of re-walking the record.
  // `undefined` means "no usable chain": nothing was applied, or the chain was DROPPED (below).
  //
  // DRAINING IS DESTRUCTIVE, AND THAT IS THE POINT. A chain nobody consumed is dropped rather than
  // retained: it is a hint, not a log. Retaining one would make this the second stateful
  // doc-tracker -- the thing decision 4 rejected -- and would pin one `Doc` per unconsumed link.
  //
  // It DERIVES FIRST (`getDoc()` is idempotent and memoized), so the chain a caller receives always
  // ends at the doc `getDoc()` returns, whichever order the two are called in. Without that, a
  // caller who drained before deriving would take an empty chain and leave the real links behind
  // for a later read whose `before` endpoint nothing ever memoized -- a `hint-rejected` manufactured
  // purely by argument-evaluation order.
  takeHints(): readonly HintLink[] | undefined;
}

export interface StoreOptions {
  readonly agent: AgentId;
  // Canonicalize a transaction to the exact form the WIRE round-trips it into, BEFORE it enters
  // the replay log. Default: identity. Why this exists (and why it is a pure `Transaction ->
  // Transaction`, keeping editor-core's single @zettel/model dependency): the model's `apply`
  // coalesces adjacent same-agent text runs in a way that is *provenance-sensitive* -- an
  // in-memory transaction fresh off a command builder and the SAME transaction after a
  // serialize/deserialize round-trip can apply to byte-distinct (but text-identical) docs. A
  // replica that AUTHORED an edit (in-memory txn) would then serialize to different bytes than a
  // replica that RECEIVED it (wire txn) -- a convergence break by the digest criterion (ADR 015),
  // even though both read the same text. So every replica must apply the SAME canonical form: the
  // collaboration client passes its `txn-io` round-trip here, exactly the normalization every
  // reader already applies (that is how the pre-Store client, which always re-derived from its
  // serialized txn files, stayed convergent). A host with no wire (a pure in-memory test) omits it.
  readonly canonicalizeTxn?: (txn: Transaction) => Transaction;
  // Where this replica's skipped ops go (ADR 021). The Store is the BROWSER's replay engine --
  // `loadDoc` is never on that path -- so a sink installed only there would leave every browser
  // surface silent, which is the exact shape row 27 was found in.
  readonly onSkip?: SkipSink;
}

// A counting allocator: like the model's base allocator but it reports the counter RANGE a batch
// consumed, so the wire can name the txn file (`<agent>.<from>-<to>.json`) and stamp its envelope
// range. Same shape the prototype has always used; it lives here now because the Store owns id
// allocation for local edits.
interface Counting extends Allocator {
  used(): number;
}
// The SAME exhaustion rule as the model's `createAllocator` (ids.ts, "THE COUNTER CEILING"): an
// `alloc` that would cross `MAX_COUNTER`, or any `alloc` once exhausted, throws `noIdsLeft` and hands
// out nothing; an observed own-agent id at or past the ceiling exhausts. `onExhausted` carries the
// exhausted state back to the Store, which builds a fresh counting allocator per commit.
const counting = (agent: AgentId, start: number, onExhausted: () => void): Counting => {
  let next = start;
  const exhaust = (): void => { next = EXHAUSTED_COUNTER; onExhausted(); };
  return {
    agent,
    alloc: (n) => {
      if (allocRefused(next, n)) { exhaust(); throw noIdsLeft(agent); }
      return Array.from({ length: n }, () => ({ agent, counter: next++ } satisfies PositionId));
    },
    observe: (id) => {
      if (id.agent !== agent) return;
      const c = readCounter(id.counter);
      if (c === undefined || c < next) return;
      if (c >= MAX_COUNTER) exhaust(); else next = c + 1;
    },
    used: () => next - start,
  };
};

// The highest counter `agent` has used ANYWHERE in `base` (top-level runs, markOps, recursively
// every island slot, and every id found in island PROPS by `propsIds`' structural scan), or -1 if
// none. Used ONLY to floor the id clock at construction from the immutable base: every counter the
// agent spends AFTER base flows through a range token instead (local commits by `from + used`, peer
// batches by `ExternalEntry.consumed`), which is complete where this walk is not (it cannot see a
// livenessId or a claim id that a *txn* minted). The base scan is sound because base is the shared
// starting doc, not a txn set, and -- by the fresh-counter-space model -- holds none of THIS agent's
// ids at all; a walk of it therefore floors correctly and is never the reload-storm surface. (Still
// a doc walk, hence the props scan and the single-@zettel/model-dep note.) The props scan is
// structural, never an island facet's `idsInProps`: a facet throws on malformed props, which made
// `createStore` throw on such a base, and a facet answers only once its type is registered. A
// swallowed facet failure is no fix either -- it would let this floor miss an id that exists.
// `propsIds` over-reports (any `agent`+`counter` object), which a floor tolerates.
const highestCounter = (doc: Doc, agent: AgentId): number => {
  let hi = -1;
  // Counters are read as the allocator reads them (`readCounter`): one at or past the ceiling reads
  // as `MAX_COUNTER`, so the floor becomes one past it and the Store starts EXHAUSTED -- every
  // local write refuses. Malformed counters are not ids and are skipped.
  const bump = (raw: number) => { const c = readCounter(raw); if (c !== undefined && c > hi) hi = c; };
  const walk = (d: Doc): void => {
    for (const r of d.store.runs()) {
      if (r.kind === "text") { if (r.startId.agent === agent) bump(r.startId.counter + (r.text.length - 1)); }
      else if (r.id.agent === agent) bump(r.id.counter);
      if (r.kind === "island") {
        for (const id of propsIds(r.props)) { if (id.agent === agent) bump(id.counter); }
        for (const slot of Object.values(r.slots)) walk(slot);
      }
    }
    for (const op of d.markOps) if (op.id.agent === agent) bump(op.id.counter);
  };
  walk(doc);
  return hi;
};

// The total order the log replays in: primary Lamport `seq` (so a reply always replays AFTER the
// comment that created its thread -- causal consistency), then agent, then the batch's first
// counter. A pure function of the keys, so every replica converges regardless of arrival order.
// IDENTICAL to doc-dir.ts's `orderKey`, by contract (the oracle differential proves it).
/**
 * THE CANONICAL REPLAY ORDER, and the only definition of it.
 *
 * Lamport `seq` first, so a reply always replays after the comment that created its thread; then
 * agent; then the batch's FIRST counter, numerically — a string compare would put "10-" before
 * "5-", which is row 171's bug in a different costume. A pure function of the transaction set, so
 * every replica converges regardless of arrival order.
 *
 * It lives here because the Store is the lowest layer that can own it: the Store never invents a
 * clock, it files what the caller stamps, so the comparator over `OrderKey` is the contract rather
 * than a policy of any caller. `collaboration`'s `orderKeyOf` is the one adapter from an envelope
 * to this triple; everything that needs the order calls the pair.
 *
 * It was private here until 2026-09-25, and by then there were FOUR copies: this one,
 * `doc-dir.ts`'s `orderKey`, `newsprint/web/main.ts`'s `compareOrder`, and a fifth about to be
 * written inside the snapshot cache. Three of them carried a comment saying they matched the
 * others, which is what agreement by comment looks like just before it stops being true. The
 * copies were deleted rather than tested against each other: a test that N copies agree is a test
 * that gets skipped the day the N+1th is written.
 */
export const compareOrder = (a: OrderKey, b: OrderKey): number =>
  a.seq !== b.seq ? a.seq - b.seq
    : a.agent < b.agent ? -1 : a.agent > b.agent ? 1
      : a.counter - b.counter;

interface LogEntry { readonly txn: Transaction; readonly order: OrderKey }

export const createStore = (base: Doc, opts: StoreOptions): Store => {
  const agent = opts.agent;
  // The canonical form every logged txn is stored in, so an author's in-memory txn and a reader's
  // wire txn replay to byte-identical bytes (see StoreOptions.canonicalizeTxn). Applied to the DOC
  // log only; History keeps the raw in-memory txn (invert works over ids, which coalescing never
  // moves), and the raw/canon split is invisible to convergence because the authoritative doc is
  // always the canon-log replay.
  const rawCanon = opts.canonicalizeTxn ?? ((t: Transaction) => t);
  // A canonicalizer that rebuilds `meta` must not be able to drop the clock: a txn's clock decides
  // every register it writes, so losing it in the log would replay the txn at clock 0 on this
  // replica while every other replica replays it at its real clock. Re-attached at this boundary,
  // whatever the canonicalizer does -- for a local commit (its seq) and a peer's txn (the clock it
  // arrived with) alike.
  const canon = (t: Transaction): Transaction => {
    const c = rawCanon(t);
    const clock = t.meta.clock;
    return clock === undefined || c.meta.clock === clock ? c : { ...c, meta: { ...c.meta, clock } };
  };
  // The log is kept SORTED by `compareOrder` at insert time rather than sorted on every read.
  // Two reasons: an in-order arrival (the overwhelmingly common case) is then a push, and an
  // out-of-order one has a known insertion INDEX -- which is what Task 3's suffix replay needs
  // to avoid re-deriving from base. `insertSorted` returns that index.
  const log: LogEntry[] = [];
  let applyCount = 0;

  // Rightmost position such that every entry before it is <= `order`. Linear from the END, so an
  // in-order append is O(1) and an out-of-order one costs only the distance it travels back --
  // the concurrency gap, not the record.
  const insertSorted = (entry: LogEntry): number => {
    let i = log.length;
    while (i > 0 && compareOrder(log[i - 1]!.order, entry.order) > 0) i--;
    // A host can reveal a previously sealed-to-others reading after a grant. Replace only the
    // empty placeholder at the SAME causal key; ordinary record entries remain immutable.
    const previous = log[i - 1];
    if (previous !== undefined && compareOrder(previous.order, entry.order) === 0
      && previous.txn.meta?.origin === "sealed" && previous.txn.ops.length === 0) {
      log[i - 1] = entry;
      return i - 1;
    }
    log.splice(i, 0, entry);
    return i;
  };

  // History is INCREMENTAL and local-agent-only -- never rebuilt from replay (see the module doc
  // comment). Every id allocation (including undo/redo's inverse ops) goes through a fresh
  // `counting(agent, from)` per mutation, which also satisfies `historyUndo`/`historyRedo`'s
  // allocator-agent-match assertion, so no separate history allocator is kept here.
  let history: History = emptyHistory(agent);

  // Memoized replay doc. `docMemo` is the doc after the FIRST `memoCount` entries of the (sorted)
  // log. When an entry lands at index >= memoCount the memo is still a valid prefix -- so the doc
  // is derived by applying only the entries after it, never from base.
  //
  // The live editor reads this at every FLUSH-SAFE BOUNDARY -- a peer transaction arriving, or
  // this seat's own write door minting -- which is the whole point of ADR 023's condition 1.
  // (This comment used to say "on every keystroke", which the ADR's own amendment had already
  // made false: no keypress path calls `getDoc()`. The error was in the harmless direction, but
  // the fast path below is still load-bearing -- co-typing means frequent boundary reads.)
  // That is sound, not merely tolerated, because of the suffix
  // fast path: an in-order arrival (the overwhelming common case) costs one `apply` call; an
  // out-of-order arrival replays from the nearest checkpoint at or before its insertion index
  // (see below), never from base. Gated by `packages/fuzz/src/store-scaling.test.ts`, which bounds
  // apply-call counts per ADR 022 across both arrival patterns -- that gate, not this comment, is
  // the source of truth for whether the keypress budget still holds.
  let docMemo: Doc | null = null;
  let memoCount = 0;
  // Checkpoints let an out-of-order arrival re-derive from the nearest snapshot AT OR BEFORE its
  // insertion index instead of from base. Stride is a space/time trade: one retained Doc per 64
  // log entries. Docs share structure, so a checkpoint costs a root pointer plus whatever nodes
  // that revision does not share with its neighbours -- NOT a full copy, but not free either:
  // retention grows as one `Doc` per 64 entries, the same order as the log it indexes. Worst
  // case for an arrival at index i is (i mod STRIDE) + (log.length - i) applies -- bounded by the
  // concurrency gap plus the stride, never by record size.
  const CHECKPOINT_STRIDE = 64;
  const checkpoints: { count: number; doc: Doc }[] = [];

  // ── THE READING HINT CHAIN ──────────────────────────────────────────────────────────────────
  //
  // `commit`, `undoRedo` and `applyExternal` are the three seams that advance the log, and the
  // chain is recorded HERE, in the replay loop below, because this is the only place this Store
  // calls `apply` -- the only moment the doc BEFORE a txn and the doc AFTER it are both in hand.
  // (The plan's snippet put `hints.push(...)` beside each seam's own `apply`; this Store has none
  // -- its seams log a txn and invalidate, and derivation is lazy. Recording at the seams would
  // mean RECONSTRUCTING the endpoints later, which is exactly the guess `verifies` exists to
  // reject.) The seams' role is to say whether a chain is still POSSIBLE, which they do through
  // `invalidateFrom` below.
  //
  // `null` means the chain is BROKEN and nothing will be offered until the next drain. Two ways in:
  //
  //  * A REWIND. An out-of-order arrival re-derives from a checkpoint at or before its insertion
  //    index, so the applies that follow start from a doc no reader ever read, and their first
  //    link's `before` endpoint is not in the Reading memo. Offering that chain would manufacture
  //    a `hint-rejected` -- a reason whose triage note says "chase the seam" -- for a situation
  //    that is honestly `foreign-lineage`: nobody has a hint for this doc. Dropping is the honest
  //    answer, and the read pays one correct recompute.
  //  * AN UNDRAINED CHAIN GROWING PAST `CHECKPOINT_STRIDE` LINKS. Each link pins a `Doc`, so an
  //    unconsumed chain is retention, and the bound is borrowed from the one this Store already
  //    accepts for checkpoints (one retained `Doc` per 64 log entries) rather than invented: a
  //    hint may not out-retain the memo it exists to repair. Past it, a recompute is the cheaper
  //    and simpler answer.
  const HINT_CHAIN_LIMIT = CHECKPOINT_STRIDE;
  let hints: HintLink[] | null = [];

  const getDoc = (): Doc => {
    if (docMemo === null) { docMemo = base; memoCount = 0; }
    for (let i = memoCount; i < log.length; i++) {
      applyCount++;
      const before = docMemo;
      docMemo = apply(docMemo, log[i]!.txn, opts.onSkip);
      // The txn recorded is the LOGGED (canon) one -- byte-for-byte what was just applied, not the
      // raw in-memory form a local commit also holds. A fold of the raw form would be a fold of a
      // transaction this doc never absorbed.
      if (hints !== null) {
        hints.push(recordHint(before, log[i]!.txn, docMemo));
        if (hints.length > HINT_CHAIN_LIMIT) hints = null;
      }
      if ((i + 1) % CHECKPOINT_STRIDE === 0) checkpoints.push({ count: i + 1, doc: docMemo });
    }
    memoCount = log.length;
    return docMemo;
  };

  // Scrub applies are counted SEPARATELY from `applyCount`. `applyCount` is the ADR 022 keypress
  // budget instrument that `packages/fuzz/src/store-scaling.test.ts` bounds; folding scrub traffic
  // into it would make that gate report a budget nobody spent on a keypress -- quietly wrong in
  // the permissive direction, in the counter whose whole job is to be believed.
  let scrubApplyCount = 0;

  const docAt = (count: number): Doc => {
    const n = Math.max(0, Math.min(count, log.length));
    let doc = base;
    let i = 0;
    // Newest checkpoint at or before `n` -- the same resume rule `invalidateFrom` uses (:345).
    for (let c = checkpoints.length - 1; c >= 0; c--) {
      const cp = checkpoints[c]!;
      if (cp.count <= n) { doc = cp.doc; i = cp.count; break; }
    }
    // Skips are deliberately NOT forwarded. Every transaction here already derived once on the
    // live path and reported its skips there; re-reporting them on every scrub frame is the
    // "a thousand identical lines is a way of being silent" failure `loadDoc`'s own `warnSkips`
    // exists to avoid. The information is not lost -- it is not duplicated.
    for (; i < n; i++) { scrubApplyCount++; doc = apply(doc, log[i]!.txn); }
    return doc;
  };

  const logKeys = (): readonly OrderKey[] => log.map((e) => e.order);
  const logTxnAt = (index: number): Transaction | null =>
    index >= 0 && index < log.length ? log[index]!.txn : null;

  const takeHints = (): readonly HintLink[] | undefined => {
    getDoc(); // derive first, so the chain handed back ends at the doc a caller is about to read
    const chain = hints;
    hints = [];
    return chain === null || chain.length === 0 ? undefined : chain;
  };
  // Invalidate only back to `fromIndex`: everything before it is untouched, so the memo prefix
  // survives. (An earlier version of this comment referred readers to an `invalidateAll` that
  // exists nowhere in the repo -- there is no separate base-reset entry point; passing
  // `fromIndex` 0 IS the base reset, and every mutation here can name an index.)
  //
  // PRECONDITION for a re-entrant caller: between the `log.splice` that disturbs the log and the
  // call to this function, the checkpoint list is transiently inconsistent with `log`, and
  // nothing may re-enter the Store until that gap closes. Today nothing can -- the only `onSkip`
  // sink on the live surface is newsprint's `skipCollector` (an array push and a `console.warn`,
  // boot.ts) -- but a future sink that calls back into `applyExternal` from inside a replay could
  // strand a stale checkpoint. If you write such a sink, defer its re-entry.
  const invalidateFrom = (fromIndex: number) => {
    if (fromIndex >= memoCount) return; // memo is still a valid prefix; nothing to drop
    // Drop every checkpoint at or after the disturbance, then restart from the newest survivor.
    while (checkpoints.length > 0 && checkpoints[checkpoints.length - 1]!.count > fromIndex) checkpoints.pop();
    const cp = checkpoints[checkpoints.length - 1];
    docMemo = cp ? cp.doc : base;
    memoCount = cp ? cp.count : 0;
    // The rewind case, and the ONLY branch that reaches here (the early return above is the
    // in-order append). Whatever the next replay applies starts from a checkpoint, not from the
    // doc the last reader read, so no chain rooted there can verify -- see the `hints` comment.
    hints = null;
  };

  const commitListeners = new Set<CommitListener>();
  const changeListeners = new Set<() => void>();
  const onCommit = (l: CommitListener): (() => void) => { commitListeners.add(l); return () => commitListeners.delete(l); };
  const subscribe = (l: () => void): (() => void) => { changeListeners.add(l); return () => changeListeners.delete(l); };
  // Each fire copies the set before iterating, so a listener may unsubscribe during dispatch safely.
  // NOTE: unlike txn-loop.ts, the Store has NO `runExclusive` re-entrancy guard -- a listener that
  // synchronously re-enters commit/undo/redo would recurse rather than queue. Safe for today's
  // consumers (the collaboration client drives the Store by return value and never registers a
  // listener); add the guard before wiring a listener that mutates back in (e.g. an auto-responder).
  const fireCommit = (txn: Transaction, origin: CommitOrigin) => { for (const l of [...commitListeners]) l(txn, { origin }); };
  const fireChange = () => { for (const l of [...changeListeners]) l(); };

  // The next local counter is a PERSISTENT monotonic high-water, advanced from the RANGE a batch
  // consumed -- never re-derived by walking the doc. It must clear ids a doc walk cannot see -- most
  // importantly a splice's `livenessId` (a liveness-register id, not a run/markOp/prop), which local
  // undo/redo mint on every toggle, and register-claim ids. A doc-walk re-derivation would re-hand a
  // counter an earlier op already spent (a redo's liveness id a prior undo used; the reload double-
  // sell that put (julian,376)/(julian,458) in the record twice), and same-id liveness writes cancel
  // (the "!" never revives). So we advance by `from + used` after every local mutation, and by a
  // same-agent external batch's `consumed` range end when it is integrated (applyExternal below) --
  // the one place a foreign id can outrank our counter. The SEED is the only doc read here, and only
  // of the immutable `base`: base carries no range tokens (it is the shared starting doc, not a txn
  // set) and -- by the fresh-counter-space model (CLAUDE.md: each agent starts at 0, authors only its
  // own txns) -- holds none of THIS agent's ids anyway, so a one-time base scan floors correctly and
  // is not the reload-storm surface. Every counter this agent actually spends flows through a range.
  let nextCounter = highestCounter(base, agent) + 1;

  // THE CLOCK (causal-clock). The Store never invents one: a local commit/undo/redo's `seq` IS its
  // clock, written into `meta.clock` (absent at seq 0, the clockless case). The one thing the Store
  // checks is that the caller's seq exceeds every clock the doc it is built over already holds --
  // a write at or below it could lose a register to a stamp this seat has already seen. At the
  // ceiling (`MAX_CLOCK`) no seq can, so every local write is refused (see the refusal).
  //
  // `highClock` is memoized and carried forward by `apply`, including the clock of an insert-only
  // txn that leaves no stamp a cold walk could find. Warming `base` here is what makes every doc
  // this Store replays -- from base or from a checkpoint, both on base's lineage -- carry that
  // forward, so a rewind cannot lower the clock the refusal reads.
  highClock(base);
  // A seq becomes a stored clock, so it must be one: a non-negative safe integer. Checked first,
  // before the stale-seq comparison (which NaN would slip past) and before anything is mutated.
  const refuseStaleSeq = (seq: number, doc: Doc): void => {
    if (!Number.isSafeInteger(seq) || seq < 0) throw new Error(`store: seq ${seq} is not a non-negative safe integer`);
    const high = highClock(doc);
    // AT THE CEILING (`MAX_CLOCK`) no seq exceeds the doc's clock, so the Store refuses EVERY local
    // commit, undo and redo, deliberately. Accepting `seq === MAX_CLOCK` would be wrong: the log's
    // order key `(seq, agent, counter)` would tie on seq with the peer's ceiling write, so the NAME
    // would order the two, and a local agent sorting below the peer would replay BEFORE the peer
    // write it was built on -- an insert anchored on the peer's atom silently dropped, accepted
    // and logged but absent from the doc. A loud refusal beats a silent loss. A peer that writes
    // the maximum clock therefore stops local writes through the Store; a documented limit.
    if (high > 0 && seq <= high) throw new Error(`store: seq ${seq} does not exceed the doc's clock ${high}`);
  };
  // EXHAUSTED (ids.ts, "THE COUNTER CEILING"): once this agent's next counter is past
  // `MAX_COUNTER`, every local commit, undo and redo is refused HERE, before anything is built,
  // logged or mutated -- never as a later "consumed no ids". `exhausted` is how a per-commit
  // counting allocator that refused reports it back.
  const refuseExhausted = (): void => { if (nextCounter > MAX_COUNTER) throw noIdsLeft(agent); };
  const exhausted = (): void => { nextCounter = EXHAUSTED_COUNTER; };
  const stamp = (txn: Transaction, seq: number): Transaction => {
    if (seq !== 0) return { ...txn, meta: { ...txn.meta, clock: seq } };
    if (txn.meta.clock === undefined) return txn;
    const { clock: _dropped, ...meta } = txn.meta;
    return { ...txn, meta };
  };

  const commit = <T>(seq: number, build: (doc: Doc, alloc: Allocator) => { txn: Transaction; extra: T }): StoreCommit & { extra: T } => {
    const before = getDoc();
    refuseStaleSeq(seq, before);
    refuseExhausted();
    const from = nextCounter;
    const alloc = counting(agent, from, exhausted);
    const built = build(before, alloc);
    const { extra } = built;
    // Stamped BEFORE history and the log, so the history entry, the logged txn and the replayed
    // txn all carry the same clock.
    const txn = stamp(built.txn, seq);
    const used = alloc.used();
    if (used === 0) throw new Error("store.commit: transaction consumed no ids (empty batch)");
    // A local commit's OrderKey ranks it LAST (its seq is the caller's freshest Lamport tick), so
    // appending it and re-deriving == apply(before, txn). History records the edit against `before`
    // (exactly the doc the txn was applied to -- what `History.commit` needs to build the invert).
    // History keeps the RAW in-memory txn (invert anchors on ids); the DOC log keeps the CANON form.
    history = historyCommit(history, txn, before);
    const ctxn = canon(txn);
    const at = insertSorted({ txn: ctxn, order: { seq, agent, counter: from } });
    nextCounter = from + used;
    // The Reading hint for THIS txn is recorded by the replay loop when the doc is next derived
    // (see `hints`), not here: a local commit ranks last and is an in-order append, so
    // `invalidateFrom` takes its early return and the chain survives. A commit whose `seq` lands
    // BEHIND an already-logged peer entry rewinds instead, and drops the chain -- correctly.
    invalidateFrom(at);
    fireCommit(ctxn, "edit");
    fireChange();
    return { txn: ctxn, from, used, extra };
  };

  const undoRedo = (kind: "undo" | "redo", seq: number): StoreCommit | { barrier: true } | null => {
    const before = getDoc();
    refuseStaleSeq(seq, before);
    refuseExhausted();
    const from = nextCounter;
    const alloc = counting(agent, from, exhausted);
    const res = kind === "undo" ? historyUndo(history, before, alloc, seq) : historyRedo(history, before, alloc, seq);
    // history.ts signals a no-op by returning the SAME `history` ref -- NOT by doc identity (this is
    // the contract txn-loop.ts's `result.history === before` guard also relies on). Checking
    // `res.doc === before` instead would misclassify one real case: an invertible unit whose
    // reconciled inverse is EMPTY (e.g. a mark reapplying an already-in-force value) advances History
    // yet leaves the doc REFERENCE unchanged (`apply(doc, {ops:[]})` returns the same doc). A
    // doc-identity check would then report a barrier AND never assign `history = res.history`, jamming
    // undo forever. Use history identity so an empty inverse is correctly treated as a (visible-no-op)
    // success that still advances the undo frontier.

    if (res.history === history) {
      // Genuinely nothing happened: a barrier (a top unit exists but isn't invertible) or
      // nothing-to-undo; redo only ever hits nothing-to-redo.
      if (kind === "undo" && topUnitToUndo(history.log).length > 0) return { barrier: true };
      return null;
    }
    // history.ts APPENDED exactly one fresh entry (the reconciled inverse for undo / re-applied
    // edit for redo) -- its `.tx` is the exact committed Transaction to log + broadcast.
    const txn = res.history.log[res.history.log.length - 1]!.tx;
    history = res.history;
    // Every visible-change inverse allocates >=1 id; an EMPTY inverse allocates 0. Floor the counter
    // advance at 1 (matching client-core's wire range math, `to = from + max(used, 1) - 1`) so even a
    // 0-id inverse burns its `from` and cannot collide with the next local commit's id range/filename.
    const used = alloc.used();
    const ctxn = canon(txn);
    const at = insertSorted({ txn: ctxn, order: { seq, agent, counter: from } });
    nextCounter = from + Math.max(used, 1);
    // Same as `commit`: the emitted inverse is an ordinary logged txn, so it joins the hint chain
    // through the replay loop. An undo is not exempt from the fold -- it is a txn like any other.
    invalidateFrom(at);
    fireCommit(ctxn, kind);
    fireChange();
    return { txn: ctxn, from, used };
  };
  const undo = (seq: number): StoreCommit | { barrier: true } | null => undoRedo("undo", seq);
  const redo = (seq: number): StoreCommit | null => undoRedo("redo", seq) as StoreCommit | null;

  const applyExternal = (entries: readonly ExternalEntry[]): boolean => {
    if (entries.length === 0) return false;
    // Canonicalize for uniformity; a wire-decoded txn is already in canonical form, so this is
    // idempotent for the collaboration client -- but it keeps the invariant "every logged txn is
    // canon" true no matter how a caller obtained the entry.
    // Clock-advance across the seam (ADR 017 / Pin 1) from the RANGE TOKENS, not a doc walk: a
    // same-agent batch (another session under our agent, or -- the common case -- our OWN txns being
    // replayed on reload) could carry an id that outranks our monotonic counter; jump past its
    // `consumed` range end so a later local edit's ids still dominate. This clears EVERY counter the
    // batch spent -- splice livenessIds and register-claim ids included -- because the range end is
    // the counting allocator's own `from + used - 1`, the authoritative ledger the doc walk could not
    // reconstruct (the reload double-sell that closed here). Other agents' counters live in a
    // disjoint space and never threaten ours, so only same-agent entries advance the clock.
    let lowest = log.length;
    for (const e of entries) {
      const at = insertSorted({ txn: canon(e.txn), order: e.order });
      if (at < lowest) lowest = at;
      if (e.order.agent === agent) {
        // A range token at or past the ceiling exhausts this agent, like any observed id.
        const c = readCounter(e.consumed);
        if (c !== undefined) nextCounter = Math.max(nextCounter, c + 1);
      }
    }
    // An in-order batch (every entry appended at or after the memo's end) keeps the hint chain and
    // adds one link per entry when the doc is next derived; an out-of-order arrival rewinds and
    // drops it. That is the whole of this seam's involvement -- see `hints` for why the recording
    // itself belongs to the replay loop.
    invalidateFrom(lowest);
    // No History entry (a peer's edit is never in your undo stack) and no onCommit (no echo) -- just
    // the repaint ping.
    fireChange();
    return true;
  };

  return { agent, getDoc, docAt, logKeys, logTxnAt, commit, undo, redo, applyExternal, onCommit, subscribe, takeHints, debugApplyCount: () => applyCount, debugScrubApplyCount: () => scrubApplyCount };
};

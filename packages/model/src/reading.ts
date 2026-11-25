import { blockContent } from "./block-reading.js";
import { scopedReading } from "./scoped-reading.js";
// THE READING API. Keypress-reachable layers receive a `Reading`, not a `Doc`.
//
// `Reading` structurally lacks runs(), chunks() and markOps, and there is no path from a Reading
// back to the Doc it was made from. Within a layer holding one, an O(record) read is not a rule
// that might be broken -- it is a method that does not exist. That is ADR 022's "not an option
// the type system offers", delivered by the compiler rather than by a lint rule.
//
// ── THE NARROWING MUST SURVIVE THE RETURN VALUES ──────────────────────────────────────────────
//
// Every value returned here is PLAIN DATA: ids, offsets, strings, small frozen structs. Never an
// iterator, never a live reference to a store, doc or run, never an object with a `.store` three
// fields deep. ONE leaked reference restores the path back to Doc and the enforcement claim above
// quietly becomes false. The types are written to prove this; keep them that way.
//
// Cost class is part of each method's contract and is stated on each signature.
import type { Doc } from "./doc.js";
import type { PositionId } from "./ids.js";
import { serializePositionId } from "./ids.js";
import type { RunStore } from "./store.js";
import type { MarkOp } from "./marks.js";
import { effectiveOf, foldTxn, recomputeIndex, type IndexState } from "./reading-index.js";
import type { Transaction } from "./transaction.js";
import type { Fallback, FallbackSink } from "./fallback.js";

// ONE BLOCK, AND THE TWO MEANINGS OF "TYPE" -- BOTH NAMED, NEITHER SPELLED `type`.
//
// `structuralType` is the marker RUN's own `markerType`, read straight off runsFrom with no mark
// resolution. `effectiveType` is the mark-space answer -- a `blockType` claim if one stands,
// the run's own type underneath -- resolved through the index in O(claims on THIS marker).
// `turnInto` is a mark op by design and never touches a marker's structural type, so after any
// block conversion the two permanently disagree, and a caller that reads the wrong one sees a
// stale type forever. That is not hypothetical: it shipped (0803837, reverted) and minted a
// nested second list when the author typed `- [ ] ` in an already-converted list item.
//
// The fix that incident earned is the NAMING -- neither field is called `type`, so neither can
// be silently substituted for the other by a migration the compiler waves through. Carrying
// BOTH here is the second half of that fix rather than a relaxation of it: the read a caller
// almost always wants (`effectiveType`) is now present at exactly the point where the read that
// looks close enough (`structuralType`) is visible, so choosing wrong has to be deliberate
// rather than a consequence of it being the only "type" in reach. That is a JUDGMENT about where
// a confusable pair should live, not a claim that composing `blockInfo` was unavailable -- it was
// available, and it would have worked.
//
// The cost this adds is real and is STATED on both span signatures below rather than argued away:
// one index lookup plus `effectiveOf`'s ranking of this marker's claim sets. It is not dominated
// by the `runsFrom` walk (claims on a marker are not bounded by block length), it is simply the
// same bound `blockInfo` already accepts.
export interface BlockSpan {
  readonly key: string;
  readonly structuralType: string;
  /**
   * Mark-resolved. Equals `blockInfo(markerId).type` for the same marker WHENEVER `blockInfo`
   * answers at all -- one fact, two doors, but NOT two doors onto the same liveness question.
   *
   * The qualifier is not pedantry; the two doors disagree on a branch that is reachable. Where
   * the index holds no entry for a marker the store demonstrably has, `spanFrom` (below) falls
   * back to `structuralType` and this field is the RUN's own type, while `blockInfo` returns
   * `null` for that exact marker (no entry -> no answer). That branch is reachable only on the
   * FOLD path, under the causal-delivery residual `reading-index.ts`'s header states; the oracle
   * indexes every marker run there is. A caller comparing the two for equality must therefore
   * treat `blockInfo === null` as "no comparison to make", never as a contradiction.
   *
   * ONE SENTENCE ON THE TWO LIVENESS SOURCES, so a later reader does not "unify" them the wrong
   * way: `spanFrom` gates liveness on `doc.store.isDeleted` (the STORE's fact) while `blockInfo`
   * and `hasChildren` gate on the index's own `run.deleted` (the FOLD's copy of it). They are
   * equal by construction on the recompute path -- `recomputeIndex` reads `r.deleted` straight
   * off the same runs -- and held equal on the fold path by `setLiveness` mirroring
   * `spliceRuns`'s LWW rule, which the differential gates prove rather than assume. Collapsing
   * either onto the other is the wrong repair: `spanFrom` cannot use the index's copy without
   * inheriting the no-entry branch above (it would start returning `null` for blocks the store
   * holds), and `blockInfo` cannot use the store's without re-reading the record it exists to
   * avoid. The duplication is the price of the narrowing, and it is gated, not hoped.
   */
  readonly effectiveType: string;
  readonly text: string;
  readonly contentStart: number;
}

export interface BlockInfo {
  readonly markerId: PositionId;
  readonly off: number;
  readonly type: string;
  readonly parent: PositionId | "root";
}

// Plain identity/type data only. In particular this is NOT an IslandRun: props and slot Docs
// would reopen a path from Reading back into record-bearing objects.
export interface TopLevelIsland {
  readonly id: PositionId;
  readonly islandType: string;
}

export interface IslandReading {
  /**
   * Every LIVE top-level island in document order. Output-sensitive on the production SumTree:
   * O(1) for an island-free record, otherwise proportional to the island-bearing tree frontier
   * and returned islands. Nested slot islands are deliberately excluded.
   *
   * Returns frozen PLAIN DATA -- no Run, props, slots, Doc or store reference crosses Reading.
   */
  topLevelIslands(): readonly TopLevelIsland[];
}

export interface Reading extends IslandReading {
  /**
   * The nearest STRICTLY PRECEDING block marker, for a CARET offset. O(log n), summary-guided.
   *
   * NEVER ask this about a marker's OWN offset: strictly-preceding means it answers with the
   * block BEFORE that marker. `blockInfo(markerId)` (Task 7) is that question's answer. This is
   * the real asymmetry on this interface and the one the BOUNDARY test in reading.test.ts pins.
   *
   * For a caret offset it agrees with `blockSpanAt` everywhere -- a block's contentStart is its
   * marker's offset + 1, so the two definitions coincide. That equivalence is measured and
   * pinned, not assumed.
   */
  blockAt(offset: number): PositionId | null;
  /**
   * One block, by marker id. O(block length) -- arrives via runsFrom, never scans the record --
   * PLUS O(claims standing on this ONE marker) for `effectiveType`: one index lookup and
   * `effectiveOf`'s ranking of that marker's own claim sets. The second term is NOT dominated by
   * the first: claims on a marker are not bounded by its block's length, and a one-character
   * block carrying many `blockType` claims inverts the two. It is the same bound `blockInfo`
   * already accepts below, and it is stated rather than assumed away.
   */
  blockSpan(markerId: PositionId): BlockSpan | null;
  /**
   * The block a caret at `offset` sits in: the last block whose content starts AT OR BEFORE it.
   * O(log n) + O(block length) + O(claims on that marker) -- the third term is `effectiveType`'s,
   * exactly as on `blockSpan` above. Equals `blockSpan(blockAt(offset))` -- pinned, see above.
   *
   * It is a method because row 3 (`input-rule-ops.ts`) demands exactly this shape, not because
   * it removes a hazard: the hazard this was originally justified by was refuted by measurement
   * before implementation began (see the spec's struck paragraph).
   */
  blockSpanAt(offset: number): BlockSpan | null;
  /**
   * THE MARKER QUESTION -- "what is THIS marker's block" -- answered directly, in the EFFECTIVE
   * (mark-resolved) terms every caller of it means. O(claims standing on this ONE marker): a
   * store `offsetOf`, one index lookup, and `effectiveOf`'s ranking of that marker's own claim
   * sets. Never the record.
   *
   * `null` for an id the store never saw, for a marker with no index entry, and -- the case that
   * has already cost this branch one silent-corruption bug -- for a marker that is DELETED.
   * `offsetOf` is not a liveness test (it returns a live collapse point for a dead id,
   * store.ts:22); liveness arrives here through the index's own `run.deleted`, which
   * `effectiveOf` gates on.
   *
   * NEVER compose this from `blockAt(offsetOf(markerId))`: `blockAt` is strictly preceding and
   * answers with the block BEFORE this one (pinned by the BOUNDARY test in reading.test.ts).
   */
  blockInfo(markerId: PositionId): BlockInfo | null;
  /**
   * Does `parentId` have at least one live child block? TWO MAP LOOKUPS AND NO LOOP -- which is
   * the entire point of the index keying child counts BY PARENT rather than settling for
   * "arguably linear". The call site this replaces (`hasChildBlocks`, view-dom) walked every run
   * in the record and resolved marks per marker, once per Enter.
   *
   * `false` for an unknown parent, and `false` for a DELETED one. The second is a decision, not
   * a fallout: `children` is keyed on each child's EFFECTIVE parent and never asks whether that
   * parent is alive, so the raw count says "3" for a marker that has no block at all. Answering
   * `true` there would put this interface in direct contradiction with itself -- `blockInfo(p)`
   * says `p` names no block while `hasChildren(p)` asserts an edge whose parent is `p` -- and
   * would hand a caller a dead marker to parent new content under. The orphaned children are a
   * real fact about the record, but they are not this question's answer; ask `blockInfo` about
   * each child if that is what you want. Pinned by the DELETED-parent test and the
   * `hasChildren(id) => blockInfo(id) !== null` invariant sweep in reading.test.ts.
   */
  hasChildren(parentId: PositionId): boolean;
}

const topLevelIslandsIn = (doc: Doc): readonly TopLevelIsland[] => scopedReading(doc, "model:islands", ["island-membership"], () => Object.freeze(
  [...doc.store.liveIslands()].map((run) => Object.freeze({
    // Clone as well as freeze: a plain PositionId is mutable at runtime despite its readonly
    // TypeScript fields. Returning the run's own object would let a cast mutate store content
    // through an API whose central promise is that no record-bearing reference escapes.
    id: Object.freeze({ ...run.id }),
    islandType: run.islandType,
  })),
));

// The island query needs the SumTree's structural summary, not Reading's marker/mark index.
// Keeping this constructor narrow prevents an island-free mount from eagerly recomputing that
// unrelated index just to discover an empty result. Ordinary Reading composes the same facet.
export const islandReadingOf = (doc: Doc): IslandReading => Object.freeze({
  topLevelIslands: () => topLevelIslandsIn(doc),
});

// ── THE MEMO ──────────────────────────────────────────────────────────────────────────────────
//
// A WeakMap keyed on the RunStore OBJECT. LRU rejected: eviction-by-reachability is exactly the
// semantics wanted -- any doc someone still holds stays fast BY CONSTRUCTION, probe docs' entries
// die with the docs, and there is no capacity number to tune. Any fixed LRU capacity merely
// re-admits probe-thrash under a bigger storm -- proven by `reading-fallback.test.ts`'s eviction
// test, which goes red the moment the WeakMap is swapped for the single slot this design rejected.
//
// Keyed on the store object rather than its `lineage` symbol, which is what the symbol was
// standing in for anyway: symbols as WeakMap KEYS are ES2023 and this repo pins `lib: ES2022`
// (measured: TS2344, "Type 'symbol' does not satisfy the constraint 'object'"). Raising lib
// repo-wide is an ambient-type change to every package and does not belong in this slice.
// Lineage symbols keep their separate role as the hint chain's joint identity -- symbols as
// VALUES are unaffected.
const memo = new WeakMap<RunStore, { readonly markOps: readonly MarkOp[]; readonly state: IndexState }>();

// ── THE HINT CHAIN ────────────────────────────────────────────────────────────────────────────
//
// FIX ROUND 1 (spec correction `751c55e`, "the hint's endpoints were the wrong referent"): a link
// was first specified as `{ txn, beforeLineage, afterLineage }`, verified by `lineage` SYMBOL
// identity. The unforgeability of `lineage` was never in doubt -- the REFERENT was wrong.
// `lineage` names the STORE; `IndexState` is a function of the PAIR `(store, markOps)`, which the
// ordinary memo hit above already knows (it checks `cached.markOps === doc.markOps` alongside
// store identity). Checking only the store half let an HONEST chain verify against a memo entry
// that does not describe the presented doc: a mark-only txn REUSES the store object (`ops.ts:63`),
// so two docs can share a lineage and differ only in mark log. Measured: read `base`, read `marked`
// (same store, `turnInto` applied -- new `markOps` array), then present an honest single-link
// chain built from `base` -- it verified against `marked`'s memo entry and folded a mark claim
// (`blockType` count `[1,0,...]`) that the oracle (`recomputeIndex`) says is `[0,...]` for the
// doc actually being read. Carrying the store OBJECT alone (rather than its symbol) would have
// re-created the same defect one field over: a first joint comparing `S === S` still verifies when
// the divergence was only ever in the mark log.
//
// Recorded by the seam that applies a txn (Task 9: `dispatch`/`applyExternal`), AT THE MOMENT it
// applies it -- the only moment both the store BEFORE and the store AFTER are in hand. A single
// link is the wrong unit: a local dispatch and a peer arrival landing in the same animation frame
// is the ROUTINE shape under co-typing, not the exotic one, and a single-txn hint would miss its
// before-endpoint on the second txn and force a full recompute of the whole frame. So the hint is
// a CHAIN, and it verifies -- or fails -- as a whole.
//
// A link carries its endpoints as the PAIR: `Doc` is the canonical holder of `(store, markOps)`,
// so `before`/`after` are `Doc` references, not symbols. Index identity IS doc identity -- zero new
// concepts. Retention is not a concern: a `HintLink` is an ephemeral read-time argument: only the
// `WeakMap` memo persists, and it is what verification consults (see `verifies`, below) --
// deliberately NOT a second, separate "last computed" slot. An earlier draft of this fix added one
// (`lastComputed`, a single most-recent `{doc, state}` pointer) to work around the memo having no
// reverse index from a symbol back to a store object -- but a `Doc`-carrying `HintLink` needs no
// reverse index at all: `chain[0].before.store` IS the WeakMap key, directly. That single slot was
// a capacity-1 cache on the hint path, exactly what the WeakMap was chosen over an LRU to prevent
// (see the memo's own header comment) -- reintroduced by accident one layer up. Deleted; see
// `reading-fallback.test.ts`'s "a hint-less read in between..." test, which pins its absence.
export interface HintLink {
  readonly txn: Transaction;
  readonly before: Doc;
  readonly after: Doc;
}

// ── THE ONE CONSTRUCTION SITE ─────────────────────────────────────────────────────────────────
//
// THE RESIDUAL THIS NARROWS, STATED PLAINLY. `verifies` (below) proves a chain's ENDPOINTS: each
// link's `before`/`after` against the memo entry, against the neighbouring link, and against the
// presented doc, on BOTH fields. Nothing here ties `link.txn` to the transition it claims to
// describe. A link reading `{ txn: someOtherTxn, before: A, after: B }` verifies cleanly and folds
// the wrong transaction. Read-time verification genuinely cannot close that: applying the txn to
// check it is recompute-grade, which is the whole cost the hint exists to avoid. The trust
// boundary is the seam, and that is final.
//
// It is narrowed two ways instead, and neither is "the seams must be honest":
//
//  1. THIS IS THE ONLY FUNCTION IN THE REPO THAT BUILDS A `HintLink`. No caller assembles a link
//     literal -- not the Store, not the mount's probe chain, not the tests. Enforced by a
//     grep-gate (`reading-hint-sites.test.ts`) that fails on a second construction site anywhere
//     under `packages/` or `tools/`, and that proves itself by injection rather than by reasoning.
//     "Every seam records honestly" is an N-site discipline that decays as N grows; "the one
//     function that builds links is honest" is a single-site property one review holds forever.
//  2. CONSTRUCTION BACKSTOPS IT IN CI -- BUT ONLY EXACTLY AS FAR AS A GATE REACHES, AND THAT WAS
//     MEASURED RATHER THAN ASSUMED. The compound gates drive the real seams end to end over
//     `OP_CORPUS` and compare every folded state against `recomputeIndex`'s oracle, so a
//     SYSTEMATICALLY dishonest seam diverges in CI even though production cannot check any
//     individual link. The first version of this paragraph said that flatly and was too generous:
//     a reviewer installed a plausible slip at `txn-loop.applyExternal` (record ONCE after the
//     loop, honest endpoints for the whole batch, naming only the LAST of several transitions) and
//     the ENTIRE 1,576-test suite stayed green while the folded index was genuinely wrong for
//     three corpus members. No gate drove that seam. One does now
//     (`reading-fallback.test.ts`'s txn-loop compound gate), and it reddens on that exact slip.
//
//     THREE CONDITIONS HAVE TO HOLD FOR THE BACKSTOP TO SEE A WRONG-`txn` RECORDING, and a future
//     seam gets none of them by default: a gate must DRIVE that seam; it must deliver MORE THAN ONE
//     transaction per recording opportunity (with one, "the last txn" IS "the txn" and there is no
//     asymmetry to exploit); and the skipped transaction must move something `IndexState` can see
//     -- measured, the four splice-only corpus members agree with the oracle even when links are
//     dropped, and only the mark-and-marker members (`retire-promotes-runner-up`,
//     `input-rule-list`, `indent-batch`) catch it. A SINGLE-transaction seam recording some other
//     transaction entirely is caught by NOTHING here, and is held by rule 1 alone. Add a seam, add
//     it to a compound gate.
//
// The three arguments are in the order the seam already holds them (`before`, what it applied,
// what came out), so a transposition at a call site reads wrong on sight. Frozen because a link is
// an ephemeral read-time argument and nothing downstream has any business mutating one.
export const recordHint = (before: Doc, txn: Transaction, after: Doc): HintLink =>
  Object.freeze({ txn, before, after });

// Same identity the ordinary memo hit above checks: both fields, never one alone (see the header
// comment on why "store alone" is not a fix). Neither field is redundant with the other, and for a
// NON-OBVIOUS reason worth stating rather than leaving for a reader to "simplify" away:
// `applySplice` (`ops.ts:79`) threads `markOps: doc.markOps` through UNCHANGED -- the SAME array
// reference -- on every splice; only a `mark` op (`ops.ts:63`) allocates a new one. So on any
// splice-only chain (the common case -- most of this file's fixtures, including the original
// happy-path hint test, never touch a mark op), `markOps` stays reference-identical across the
// ENTIRE lineage, and `store` is the ONLY field actually distinguishing one link's doc from
// another's. Drop `store` and the check is trivially satisfied by any two docs sharing that one
// unchanging `markOps` array -- a wrong STORE, not merely a stale mark log, folds silently (round
// 3's regression test, further down in reading-fallback.test.ts, is that exact counterexample).
// Conversely `markOps` earns its keep only WHEN a mark op intervenes (round 1/2's regressions).
// Each field is load-bearing in a DIFFERENT shape, which is exactly why "one of them looks
// redundant" is the wrong conclusion to draw from reading either regression test in isolation.
const sameDoc = (a: Doc, b: Doc): boolean => a.store === b.store && a.markOps === b.markOps;

// The `IndexState` currently memoized for `doc`'s EXACT `(store, markOps)` pair, or `undefined` if
// there isn't one -- i.e. the same hit condition `indexFor`'s own first line applies, exposed so a
// hint's first joint can be checked against it. This IS the reverse lookup a symbol-keyed hint
// could never have: since `doc.store` is a real object, `memo.get` answers directly, no side slot
// required.
const memoizedFor = (doc: Doc): IndexState | undefined => {
  const cached = memo.get(doc.store);
  return cached !== undefined && cached.markOps === doc.markOps ? cached.state : undefined;
};

// A hint is VERIFIED, never trusted. FOUR independent conditions, each earning its own mutation
// (`reading-fallback.test.ts` pins each one individually -- see "each of the four ... earns its
// own mutation" in the spec correction, prompted by the reviewer deleting the first-joint and
// terminal checks individually and finding 7/7 still green): an empty chain is meaningless (1);
// the chain's own claimed starting doc must be a genuine, CURRENTLY-memoized entry (2) -- not "was,
// as of some earlier call" bookkeeping, which is exactly the shape of the critical defect this
// fixes; every INTER-link joint must hold, both fields (3); and the chain's own claimed ending doc
// must equal the doc actually being read, both fields (4). Any broken link rejects the WHOLE
// chain -- there is no partial credit, and no "close enough". Returns a bare `boolean`
// (deliberately, not the looked-up `IndexState`) so condition (2)'s existence check is a REAL gate
// on the caller's own re-lookup in `indexFor`, not decoration a later `return` could route around.
//
// Why verification rather than trust: a missed memo is SLOW and correct; folding a txn the doc did
// not actually absorb would be silently WRONG, which is the failure-mode inversion this whole
// architecture refuses (a bad READING over an intact record, never silent corruption). "A verified
// token proves you hold what it names -- it cannot prove its name was the right question" is the
// sentence this fix exists to make true of `HintLink` rather than merely true in prose.
const verifies = (chain: readonly HintLink[], doc: Doc): boolean => {
  if (chain.length === 0) return false; // (1) empty chain
  if (memoizedFor(chain[0]!.before) === undefined) return false; // (2) starting doc not memoized
  for (let i = 1; i < chain.length; i++) {
    if (!sameDoc(chain[i - 1]!.after, chain[i]!.before)) return false; // (3) inter-link joint
  }
  return sameDoc(chain[chain.length - 1]!.after, doc); // (4) reaches the presented doc
};

// A hit needs the store AND the mark log unchanged (`RunStore` is immutable -- `store.ts:8` --
// but a mark-only transaction REUSES the store object and swaps only `markOps`, so store identity
// alone is not enough). `everComputed` exists ONLY to tell `cold-start` apart from
// `foreign-lineage` below; it is a bare boolean, not a lineage chain, and deliberately does not
// try to verify single-step succession the way `threads.ts`'s `previousThreadEntry` does -- see
// the reason table. Reset by `debugSetReadingFallbackSinkForTest` below -- see that function's
// comment for why an unreset boolean is an order-dependent test bug waiting to happen.
let everComputed = false;

// THE REASON TABLE, in the shape `threads.ts` (tools/newsprint/web/threads.ts:92-112),
// `projector.ts` and `sumtree.ts` (:519-528) each keep beside their own sink -- one row per
// `reason` string, tagged AT THE BRANCH THAT DECIDES IT (never re-derived at the call site), and
// each pinned by a positive control asserting the EXACT reason list, never a count
// (reading-fallback.test.ts). A reason with no control is a row that can silently stop matching
// the code.
//
//   reason               client, and what a triager does about it
//   ───────────────────  ───────────────────────────────────────────────────────────────────────
//   cold-start           No index has ever been memoized for ANY store: the very first
//                        `readingOf` call this module instance has served. LEGITIMATE -- nothing
//                        to do; every process-lifetime cache starts empty exactly once.
//   mark-log-changed     Same store OBJECT, different `markOps` array, and NO hint chain passed: a
//                        comment, a resolve, a bold landed with no splice, so the WeakMap hits on
//                        store identity but the cached claims are stale. Expected once per
//                        UNHINTED mark-only transaction; a BURST of these is the alarm, and after
//                        Task 9 it also means a seam that applied a mark op without recording it
//                        (a hinted mark-only advance FOLDS -- see `indexFor`'s header).
//   foreign-lineage      A store this memo has never memoized, arriving after the very first read
//                        -- an unrelated probe document, or simply this doc's own next edit (every
//                        `applySplice` returns a NEW store object, `store.ts:8`) -- reached with NO
//                        hint at all. FIX ROUND 1 CORRECTION: an earlier version of this row claimed
//                        a COLD hint rejection also lands here -- false, measured. `indexFor`'s
//                        reason ternary checks `hint !== undefined` before `everComputed`, so ANY
//                        miss presented WITH a hint reports `hint-rejected`, whether or not
//                        anything has ever been computed -- the hint argument's mere PRESENCE, not
//                        the memo's age, is what routes here vs. there. Pinned by
//                        reading-fallback.test.ts's "hint-rejected outranks foreign-lineage/cold-
//                        start" control, added because this row drifted from the code once already
//                        with no control catching it. Task 9 wired every seam that applies a txn
//                        (`editor-core`'s replay Store, its `txn-loop`, and the mount's probe
//                        chain), so this row now means what its name says: a store nobody offered a
//                        chain for. It is still REACHED in three honest situations -- a probe
//                        document, an out-of-order arrival whose replay rewound (the chain is
//                        dropped, deliberately, rather than offered and rejected), and `setDoc`'s
//                        wholesale doc replacement (ADR 023) -- deliberately the SAME name
//                        `threads.ts` reports for the multi-step store advance named in
//                        `docs/superpowers/audits/2026-08-03-keypress-fallback-audit.md` row 6 (a
//                        straggler or a two-entry integrate advancing the store more than one
//                        tracked step) -- reused on purpose, so this layer's residual full-recompute
//                        is that ALREADY-TRACKED debt and not a second one invented for Reading.
//   hint-rejected        A hint chain was PASSED and `verifies` rejected it -- an empty chain, a
//                        claimed starting doc that is not (or is no longer) the memo's entry for
//                        that store, a broken inter-link joint, a chain that does not reach the
//                        presented doc, or any other mismatch between what the seam claimed and
//                        what the docs actually say. OUTRANKS ALL THREE other rows -- including
//                        `mark-log-changed` as of Task 9, see the reason ternary's own comment:
//                        presenting a hint on the very first-ever read (nothing
//                        memoized yet, so verification necessarily fails) still reports
//                        `hint-rejected`, not `cold-start` -- see the control this row's own drift
//                        forced into existence. Falls back to a full, correct recompute --
//                        rejection is always safe, just slow. NOT expected in steady state: a hint
//                        is minted by the seam from the txns it JUST applied, so a rejection means
//                        the seam's own bookkeeping (or the doc being patched) disagrees with what
//                        it recorded. A triager treats a BURST of these as a seam bug to chase down
//                        in Task 9's wiring, not a bug in verification itself -- verification is
//                        deliberately conservative by design, and "it correctly said no" is not the
//                        same finding as "it said no when it should have said yes".
export type ReadingFallbackReason = "cold-start" | "mark-log-changed" | "foreign-lineage" | "hint-rejected";

let fallbackSink: FallbackSink = () => {};

// Same shape as `sumtree.ts:547` and `tools/newsprint/web/threads.ts:122`. NOT exported under
// their bare name: `packages/model/src/index.ts` re-exports both this file and `sumtree.ts` via
// `export *`, and `sumtree.ts` already claims `debugSetFallbackSinkForTest` in this same package
// -- two same-named exports through one barrel is TS2308 ("has already exported a member named"),
// measured directly against this repo's barrel before picking this name. Each layer still owns
// its own module-level sink and its own setter; only the exported spelling had to give way.
//
// RESETS `everComputed` on BOTH ends -- entering AND leaving -- the same shape
// `debugSetThreadReaderForTest` (threads.ts:70-78) takes with `debugResetThreadCacheForTest`.
// `everComputed` is process-lifetime state with no other reset hook; left unreset, whichever test
// in a file happens to run first "spends" `cold-start` for the whole file and every later test
// asserting it observes `foreign-lineage` instead -- a real, reproduced failure
// (`--sequence.shuffle=true --sequence.seed=42` reddens the cold-start control), not a
// hypothetical one. Resetting here makes every `collect()` episode in the test file start cold
// again, independent of what ran before it -- test order stops being part of the contract.
export const debugSetReadingFallbackSinkForTest = (sink: FallbackSink): (() => void) => {
  const previous = fallbackSink;
  everComputed = false;
  fallbackSink = sink;
  return () => { fallbackSink = previous; everComputed = false; };
};

// THE MEMO LOOKUP. Eager inside `readingOf` -- see below -- so that constructing a `Reading` is
// itself the memo consultation, independent of which method the caller goes on to call. Must stay
// a LOOKUP, never a BUILD: the two expensive branches are `recomputeIndex`, the frozen oracle
// (reading-index.ts), and the hint fold below -- both reached only on a genuine miss, and a
// recompute is reported through the sink first so it cannot be silent (a verified fold is not a
// recompute and reports nothing -- that is the whole point of it).
//
// `hint`, when present, is tried on ANY miss -- including `mark-log-changed`.
//
// TASK 6 SAID OTHERWISE AND TASK 9 REFUTED IT. That version gated the fold on `cached ===
// undefined`, reasoning that "`mark-log-changed` -- same store object, stale markOps -- is a
// different situation a hint chain (built from doc-advancing txns) has nothing to say about". It
// is not: `foldTxn` folds MARK ops (that is the entire subject of the `retire-promotes-runner-up`
// corpus member), and a mark-only txn REUSES the store object, so `turnInto` -- the op behind
// every block conversion, every input rule that opens a list, and every heading chord -- lands
// EXACTLY on the branch the guard excluded. Measured: with that guard in place the compound
// corpus gate reported `mark-log-changed` for `retire-promotes-runner-up`'s three generations,
// with an honest, verifiable chain in hand. The guard cost the fold the one shape the milestone's
// own headline path is made of.
//
// Nothing about verification relaxes here. `verifies` still requires the chain's claimed starting
// doc to be memoized for its EXACT `(store, markOps)` pair, so on a mark-only advance the entry it
// finds is the one for the PREVIOUS mark log -- which is precisely the state to fold the mark op
// onto. The stale entry that `mark-log-changed` names is the one being REPLACED, never the one
// being trusted.
//
// ── WHAT THE FOLD COSTS, STATED BECAUSE NO GATE CAN SEE IT ────────────────────────────────────
//
// THE FOLD IS NOT BOUNDED. `foldTxn` (reading-index.ts) copies the whole `byMarker` Map and
// re-derives `childCounts` over it -- BOTH O(markers) -- once PER FOLDED TRANSACTION. So the
// verified-hint path is O(markers) per txn, not O(1); what it buys over the miss below is
// O(markers) instead of O(record), which is a real and large win at 64 positions per block and
// is NOT the same claim as "bounded".
//
// Task 4 deferred optimising it -- correctly, under "do not optimise before it is measured" --
// while the fold sat off the keypress path. TASK 9 PUT IT ON THAT PATH: every `beforeinput`
// requests a Reading and every commit mints a new store, so every keystroke folds. The deferral's
// premise expired; the deferral itself is still the right call, and the fix (maintaining
// `children` inside `applyOne`) is named at `childCounts`'s own declaration.
//
// IT IS NAMED HERE BECAUSE NOTHING ELSE CAN NAME IT. The migration gate
// (`view-dom/src/reading-migration.test.ts`) counts `runs()` calls and `runsFrom()` yields; a Map
// copy touches neither door, so the gate is green at every record size while this term grows with
// the marker count. That is this branch's own gate-physics law -- a gate must be able to observe
// the failure mode it guards -- landing on the milestone's own headline. Until a counter watches
// it, this comment and the migration gate's exception paragraph are the whole of the disclosure.
const indexFor = (doc: Doc, hint?: readonly HintLink[]): IndexState => {
  const state = scopedReading(doc, "model:marker-index", ["structure", "marks"], () => indexForUncached(doc, hint));
  // Keep the existing hint seam anchored on the state readers actually consumed, including
  // versions whose only change was text and whose structural fold therefore survived.
  memo.set(doc.store, { markOps: doc.markOps, state });
  return state;
};

const indexForUncached = (doc: Doc, hint?: readonly HintLink[]): IndexState => {
  const cached = memo.get(doc.store);
  if (cached !== undefined && cached.markOps === doc.markOps) return cached.state; // HIT: free
  if (hint !== undefined && verifies(hint, doc)) {
    // Re-derived, not carried from `verifies`: this is the SAME memo lookup condition (2) already
    // performed, on the SAME `(store, markOps)` pair `verifies` just confirmed is memoized -- `!`
    // is a real invariant, not decoration (see `verifies`'s header comment on why it returns a bare
    // boolean rather than the looked-up state).
    let state = memoizedFor(hint[0]!.before)!;
    for (const link of hint) state = foldTxn(state, link.txn);
    everComputed = true;
    memo.set(doc.store, { markOps: doc.markOps, state });
    return state; // FOLDED, not recomputed -- the hint verified, so no fallback is reported
  }
  // `hint-rejected` now outranks ALL THREE, not just two. It moved above `mark-log-changed` in the
  // same change that let a hint be tried on a mark-only miss (see the header above): once a chain
  // can be folded onto a stale-mark-log entry, a chain that was PASSED and REJECTED there is a seam
  // finding, and reporting the situation it was supposed to repair would hide it behind an
  // expected, routine reason. The `mark-log-changed` row still fires for its own case -- a
  // mark-only advance with NO hint at all -- which is what its positive control exercises.
  const reason: Fallback["reason"] =
    hint !== undefined ? "hint-rejected" // outranks all three -- see the row above
    : cached !== undefined ? "mark-log-changed"
    : everComputed ? "foreign-lineage" : "cold-start";
  fallbackSink({ layer: "reading", reason });
  const state = recomputeIndex(doc);
  everComputed = true;
  memo.set(doc.store, { markOps: doc.markOps, state });
  return state;
};

// TEST-ONLY. Peeks the `IndexState` currently memoized for `doc`'s store, with no `markOps` check
// -- the caller is expected to know exactly what it just caused to be memoized. Exists so a
// regression test can compare what actually got cached against `recomputeIndex`'s oracle value,
// the same shape the reviewer used to measure the critical defect this fix closes (a folded
// `blockType` claim count diverging from the oracle's). `IndexState` carries no `Doc`/store
// reference of its own (`byMarker`/`children`/`retired` are marker-key strings and claims), so
// this does not reopen the "no leaked reference back to Doc" rule the file header states for
// `Reading`'s own public surface -- that rule is about what `Reading`'s METHODS return, not about
// every export in the module, and this export is not on `Reading`.
export const debugMemoStateForTest = (doc: Doc): IndexState | undefined => memo.get(doc.store)?.state;

const spanFrom = (doc: Doc, state: IndexState, markerId: PositionId): BlockSpan | null => {
  const off = doc.store.offsetOf(markerId);
  if (off === null) return null; // never seen -- offsetOf's ONLY null case (store.ts:22)
  // offsetOf is NOT a liveness test: for a DELETED id it returns a live collapse point, not
  // null (store.ts:22). A deleted marker has no block of its own -- test liveness explicitly
  // and bail here, before the runsFrom scan below has a chance to skip past the dead marker's
  // own run (via `if (r.deleted) continue`) and silently adopt the NEXT marker it meets.
  if (doc.store.isDeleted(markerId)) return null;
  const key = serializePositionId(markerId);
  const content = blockContent(doc, markerId);
  if (content === null) return null;
  const { type, text } = content;
  // The mark-space half. FALLS BACK to the structural type when the index holds no entry for a
  // marker the store just handed us -- which is not "stale", it is "no claims known": an entry
  // with an empty claim set answers exactly the same way (`effectiveOf`'s `typeof t?.value` test
  // falls through to `run.type`). The divergence is only reachable on the FOLD path under the
  // causal-delivery residual reading-index.ts's header states; the oracle indexes every marker
  // run there is. Returning null for a block the store demonstrably holds would be the worse
  // answer: a read failing on a bookkeeping divergence that is not the caller's.
  const entry = state.byMarker.get(key);
  const effective = entry === undefined ? null : effectiveOf(entry);
  return Object.freeze({
    key, structuralType: type, effectiveType: effective?.type ?? type, text, contentStart: off + 1,
  });
};

// `hint`, when supplied, is a chain of links each recorded by the applying seam at the moment it
// applied the txn (Task 9 wires the actual callers; this task only adds the parameter and its
// verification -- see `verifies`, above). Passing one never changes what `readingOf` RETURNS, only
// how a miss is paid for: a chain that verifies is folded instead of recomputed, and a chain that
// does not is rejected -- reported as `hint-rejected` -- and the memo falls back to a full,
// correct recompute exactly as it would with no hint at all.
export const readingOf = (doc: Doc, hint?: readonly HintLink[]): Reading => {
  // Eager: obtaining a `Reading` IS the memo consultation, so a miss reports and a hit is free
  // regardless of which method below the caller ends up calling. The `IndexState` is captured as
  // a VALUE, not re-derived per method -- every method below shares this one consultation, and a
  // per-method `indexFor` call would make the number of memo lookups a function of how the caller
  // happens to use the Reading.
  const state = indexFor(doc, hint);
  return Object.freeze({
    blockAt: (offset: number) => doc.store.blockAt(offset),
    blockSpan: (markerId: PositionId) => spanFrom(doc, state, markerId),
    blockSpanAt: (offset: number) => {
      const markerId = doc.store.blockAt(offset);
      return markerId === null ? null : spanFrom(doc, state, markerId);
    },
    blockInfo: (markerId: PositionId): BlockInfo | null => {
      const off = doc.store.offsetOf(markerId);
      if (off === null) return null; // never seen -- offsetOf's ONLY null case (store.ts:22)
      const entry = state.byMarker.get(serializePositionId(markerId));
      if (entry === undefined) return null;
      // `effectiveOf` is null for a DELETED or absent marker run, which is this method's liveness
      // gate -- `offsetOf` above cannot be it (a dead id gets a live collapse point, not null).
      // The plan's snippet destructured this return value directly; it is nullable.
      const effective = effectiveOf(entry);
      if (effective === null) return null;
      return Object.freeze({ markerId, off, type: effective.type, parent: effective.parent });
    },
    hasChildren: (parentId: PositionId): boolean => {
      const key = serializePositionId(parentId);
      const entry = state.byMarker.get(key);
      // The liveness gate, spelled with the RUN's own facts rather than via `effectiveOf`:
      // `run === null || run.deleted` is exactly `effectiveOf(entry) === null` (liveness is not
      // mark-resolved -- only type and parent are), and it costs no claim-set ranking, which
      // keeps this method free of every loop including the bounded ones.
      if (entry === undefined || entry.run === null || entry.run.deleted) return false;
      return (state.children.get(key) ?? 0) > 0;
    },
    topLevelIslands: () => topLevelIslandsIn(doc),
  });
};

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
import { recomputeIndex, type IndexState } from "./reading-index.js";
import type { Fallback, FallbackSink } from "./fallback.js";

// STRUCTURAL type only -- the marker run's own `markerType`, read straight off runsFrom.
// This is NOT the same fact as editor.ts's (effective, mark-resolved) `BlockSpan.type`:
// `turnInto` is a mark op by design and never touches a marker's structural type, so after
// any block conversion this field and the mark-space "effective type" permanently disagree.
// A caller that needs the effective type (e.g. row 3's task-list-item branch in
// input-rule-ops.ts) cannot get it from a Reading today -- that read does not exist on this
// interface yet; it arrives with the index (Task 7's blockInfo/effectiveType). Naming this
// field `structuralType` rather than `type` is the fix for the incident this interface's
// first caller caused (0803837, reverted): two different meanings sharing one name is what
// let a migration silently swap one read for the other.
export interface BlockSpan {
  readonly key: string;
  readonly structuralType: string;
  readonly text: string;
  readonly contentStart: number;
}

export interface BlockInfo {
  readonly markerId: PositionId;
  readonly off: number;
  readonly type: string;
  readonly parent: PositionId | "root";
}

export interface Reading {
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
  /** One block, by marker id. O(block length) -- arrives via runsFrom, never scans the record. */
  blockSpan(markerId: PositionId): BlockSpan | null;
  /**
   * The block a caret at `offset` sits in: the last block whose content starts AT OR BEFORE it.
   * O(log n) + O(block length). Equals `blockSpan(blockAt(offset))` -- pinned, see above.
   *
   * It is a method because row 3 (`input-rule-ops.ts`) demands exactly this shape, not because
   * it removes a hazard: the hazard this was originally justified by was refuted by measurement
   * before implementation began (see the spec's struck paragraph).
   */
  blockSpanAt(offset: number): BlockSpan | null;
}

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
//   mark-log-changed     Same store OBJECT, different `markOps` array: a comment, a resolve, a
//                        bold landed with no splice, so the WeakMap hits on store identity but the
//                        cached claims are stale. Expected once per mark-only transaction; a BURST
//                        of these is the alarm.
//   foreign-lineage      A store this memo has never memoized, arriving after the very first read
//                        -- an unrelated probe document, or simply this doc's own next edit (every
//                        `applySplice` returns a NEW store object, `store.ts:8`). This layer does
//                        not yet distinguish a legitimate single-step successor from a genuine
//                        stranger; that distinction, and the fast path it would unlock, is Task
//                        6's hint chain. Until then this reason is deliberately the SAME name
//                        `threads.ts` reports for the multi-step store advance named in
//                        `docs/superpowers/audits/2026-08-03-keypress-fallback-audit.md` row 6 (a
//                        straggler or a two-entry integrate advancing the store more than one
//                        tracked step) -- reused on purpose, so this layer's residual full-recompute
//                        is that ALREADY-TRACKED debt and not a second one invented for Reading.
export type ReadingFallbackReason = "cold-start" | "mark-log-changed" | "foreign-lineage";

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
// a LOOKUP, never a BUILD: the only expensive branch is `recomputeIndex`, the frozen oracle
// (reading-index.ts), and it is reached only on a genuine miss, reported through the sink first so
// the miss cannot be silent.
const indexFor = (doc: Doc): IndexState => {
  const cached = memo.get(doc.store);
  if (cached !== undefined && cached.markOps === doc.markOps) return cached.state; // HIT: free
  const reason: Fallback["reason"] =
    cached !== undefined ? "mark-log-changed" : everComputed ? "foreign-lineage" : "cold-start";
  fallbackSink({ layer: "reading", reason });
  const state = recomputeIndex(doc);
  everComputed = true;
  memo.set(doc.store, { markOps: doc.markOps, state });
  return state;
};

const spanFrom = (doc: Doc, markerId: PositionId): BlockSpan | null => {
  const off = doc.store.offsetOf(markerId);
  if (off === null) return null; // never seen -- offsetOf's ONLY null case (store.ts:22)
  // offsetOf is NOT a liveness test: for a DELETED id it returns a live collapse point, not
  // null (store.ts:22). A deleted marker has no block of its own -- test liveness explicitly
  // and bail here, before the runsFrom scan below has a chance to skip past the dead marker's
  // own run (via `if (r.deleted) continue`) and silently adopt the NEXT marker it meets.
  if (doc.store.isDeleted(markerId)) return null;
  let type: string | null = null;
  let text = "";
  for (const r of doc.store.runsFrom(markerId)) {
    if (r.deleted) continue;
    if (r.kind === "marker") {
      if (type !== null) break; // the NEXT marker ends this block
      type = r.markerType;
      continue;
    }
    if (type === null) return null; // arrived mid-run before our marker: not a block start
    if (r.kind === "text") text += r.text;
    // islands / inline-objects occupy an offset but contribute no text -- same rule as segment.ts
  }
  if (type === null) return null;
  return Object.freeze({ key: serializePositionId(markerId), structuralType: type, text, contentStart: off + 1 });
};

export const readingOf = (doc: Doc): Reading => {
  // Eager: obtaining a `Reading` IS the memo consultation, so a miss reports and a hit is free
  // regardless of which method below the caller ends up calling. The returned `IndexState` is
  // unused by these three methods today -- they still read `doc.store` directly, which is already
  // O(log n)/O(block length) and correct -- and starts earning its keep at Task 7's
  // `blockInfo`/`hasChildren`. Discarding it here is not waste: the memoized VALUE is `IndexState`,
  // but what this call buys right now is the WeakMap entry itself.
  indexFor(doc);
  return Object.freeze({
    blockAt: (offset: number) => doc.store.blockAt(offset),
    blockSpan: (markerId: PositionId) => spanFrom(doc, markerId),
    blockSpanAt: (offset: number) => {
      const markerId = doc.store.blockAt(offset);
      return markerId === null ? null : spanFrom(doc, markerId);
    },
  });
};

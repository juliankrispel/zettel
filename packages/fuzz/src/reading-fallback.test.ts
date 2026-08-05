// The reading layer's fallback gate (Task 5 of the Reading API plan,
// .superpowers/sdd/2026-08-04-reading-api-v1). `packages/model/src/reading.ts` keeps a WeakMap
// memo of the O(record) index (`recomputeIndex`, reading-index.ts) keyed on the RunStore OBJECT,
// and ADR 022 as amended requires that a recompute-from-scratch path COUNT its invocations through
// an observable sink, not merely name its clients. This file is that gate, in the shape
// `sumtree-fallback.test.ts` and `thread-cache.test.ts` already established:
//
//   - ONE test per reason, asserting the EXACT reason list a controlled call produces, never a
//     count -- a reason with no control is a table row that can silently stop matching the code.
//   - ONE test proving the eviction decision itself: probe traffic through the memo must not evict
//     a still-reachable document's entry. That test is only meaningful because it is PROVEN to be
//     able to fail -- see task-5-report.md for the mutation (WeakMap -> single-slot variable) that
//     reddens it.
//
// It lives in `@zettel/fuzz`, not beside `reading.test.ts`, for the same reason
// `sumtree-fallback.test.ts` does: `buildAgedRecord` lives here, and `packages/model` is upstream
// of `packages/fuzz`.
import { test, expect } from "vitest";
import {
  readingOf, debugSetReadingFallbackSinkForTest, debugMemoStateForTest, fallbackCollector,
  recomputeIndex, pid, text, spliceAt, apply, tx, turnInto,
  type Doc, type HintLink,
} from "@zettel/model";
import { buildAgedRecord } from "./aged-record.js";

const collect = (fn: () => void): readonly string[] => {
  const c = fallbackCollector();
  const restore = debugSetReadingFallbackSinkForTest(c.sink);
  try { fn(); } finally { restore(); }
  return c.all().map((f) => f.reason);
};

test("a first read is cold-start, a second read of the same doc is free", () => {
  const d = buildAgedRecord(8);
  expect(collect(() => { readingOf(d).blockSpanAt(1); })).toEqual(["cold-start"]);
  expect(collect(() => { readingOf(d).blockSpanAt(1); })).toEqual([]);
});

// THE EVICTION TEST. mount.ts:1731 builds synthetic probe docs in a loop. Under a
// single-slot memo every probe would evict the live document's entry, so the next real
// keypress pays foreign-lineage for the crime of having probed. The WeakMap makes this
// deterministic rather than probabilistic: the live doc is REACHABLE, so its entry cannot
// be evicted by traffic at all.
test("probe traffic does not evict the live document's entry", () => {
  const live = buildAgedRecord(8);
  readingOf(live).blockSpanAt(1); // prime, uncollected
  const probes = Array.from({ length: 5 }, () => buildAgedRecord(8));
  for (const p of probes) readingOf(p).blockSpanAt(1); // five probe docs through the memo, uncollected
  expect(collect(() => { readingOf(live).blockSpanAt(1); }), "the live doc was evicted").toEqual([]);
});

// cold-start's positive control is the FIRST assertion in this file, above -- not repeated as a
// separate test, though it now COULD be: `debugSetReadingFallbackSinkForTest` resets
// `everComputed` on both the setter and the restore closure (mirroring
// `debugResetThreadCacheForTest` in threads.ts), so every `collect()` episode, anywhere in this
// file, in any order, starts cold on its own. Fixed a real, reproduced flake: run with
// `--sequence.shuffle=true --sequence.seed=42` and, before this reset existed, whichever test
// happened to run its first `collect()` block first "spent" cold-start for the rest of the
// file, and every later test asserting it observed `foreign-lineage` instead. See
// task-5-report.md's fix-round-1 section for the exact command and both the red and green runs.

// POSITIVE CONTROL: mark-log-changed. Same STORE object (RunStore is immutable, `store.ts:8`, so
// object identity only ever repeats when nothing rebuilt it), different `markOps` ARRAY identity
// -- exactly the shape a mark-only transaction produces (threads.ts's own comment: "a mark-only
// transaction REUSES the store"). No real MarkOp is needed to prove this: two structurally-empty
// but reference-DISTINCT arrays are enough to trip the identity check the memo actually runs.
test("mark-log-changed: same store, a new markOps array", () => {
  const base = buildAgedRecord(8);
  readingOf(base).blockSpanAt(1); // prime the memo for base.store, uncollected
  const markOnly: Doc = { store: base.store, markOps: [] };
  expect(base.markOps).not.toBe(markOnly.markOps);
  expect(collect(() => { readingOf(markOnly).blockSpanAt(1); })).toEqual(["mark-log-changed"]);
});

// POSITIVE CONTROL: foreign-lineage. A store this memo has never seen, arriving after the memo
// has already served at least one read -- deliberately NOT the process's first read, which is
// cold-start's own territory above.
//
// Both reads live INSIDE ONE `collect()` episode, not split across an uncollected priming read
// and a collected assertion: `debugSetReadingFallbackSinkForTest` resets `everComputed` on every
// call (see its comment in reading.ts), so anything established OUTSIDE this `collect()` block
// would be wiped the instant the block's own setter call runs, and the second read would falsely
// see `cold-start` again. Keeping both reads inside one block is what makes "not the first read"
// an observed fact of the assertion rather than a hope about what an earlier line left behind.
test("foreign-lineage: a second unmemoized store in the same read episode", () => {
  const first = buildAgedRecord(8);
  const stranger = buildAgedRecord(8);
  expect(collect(() => {
    readingOf(first).blockSpanAt(1); // cold-start: the episode's first miss
    readingOf(stranger).blockSpanAt(1); // foreign-lineage: a second, different, unmemoized store
  })).toEqual(["cold-start", "foreign-lineage"]);
});

// ── THE HINT CHAIN (Task 6, fix round 1 per spec correction `751c55e`) ───────────────────────────
//
// A hint is a CHAIN of links, each `{ txn, before, after }` -- `before`/`after` are `Doc`
// references (the PAIR `(store, markOps)`), not lineage symbols. A local dispatch and a peer
// arrival landing in the same frame is the routine co-typing case, not the exotic one -- a
// single-txn hint would miss its before-endpoint on the second txn and recompute the whole frame.
//
// Verification is DOC IDENTITY (both `store` AND `markOps`, both fields, every joint) -- FOUR
// independent conditions, each pinned by its own dedicated test below, because a symbol naming
// only the store let an HONEST chain verify against a memo entry that did not describe the
// presented doc (the fix round 1 regression test, further down, is that exact counterexample):
//   (1) the chain is non-empty
//   (2) the chain's claimed starting doc is a genuine, CURRENTLY-memoized entry
//   (3) every inter-link joint holds, both fields
//   (4) the chain's claimed ending doc equals the doc actually being read, both fields
// A hint is VERIFIED, never trusted -- see reading.ts's `verifies` and its header comment.

// Shared fixture: two transactions applied between two readingOf calls -- the co-typing shape.
const twoStep = () => {
  const meta = { origin: "test", agent: "h" } as const;
  const before = buildAgedRecord(8);
  const t1 = tx(meta, spliceAt(before, 1, 0, [text(pid("h", 1), "x")]));
  const mid = apply(before, t1);
  const t2 = tx(meta, spliceAt(mid, 1, 0, [text(pid("h", 2), "y")]));
  const after = apply(mid, t2);
  const chain: readonly HintLink[] = [
    { txn: t1, before, after: mid },
    { txn: t2, before: mid, after },
  ];
  return { before, mid, after, chain };
};

test("a verified hint chain keeps a compound transaction on the fast path", () => {
  const { before, after, chain } = twoStep();
  readingOf(before).blockSpanAt(1); // prime -- memoizes (before.store, before.markOps)
  expect(collect(() => { readingOf(after, chain).blockSpanAt(1); })).toEqual([]);
});

// CONDITION (1): the empty chain. Trusting the hint unconditionally would fold zero links and
// silently answer `after`'s reading from `before`'s own (unrelated) memoized state -- wrong, and
// not even reported as a fallback.
test("condition (1) -- an empty chain is REJECTED, not believed", () => {
  const { before, after } = twoStep();
  readingOf(before).blockSpanAt(1); // prime
  const emptyChain: readonly HintLink[] = [];
  expect(collect(() => { readingOf(after, emptyChain).blockSpanAt(1); })).toEqual(["hint-rejected"]);
});

// CONDITION (2), doubling as the reason table's "hint-rejected outranks foreign-lineage/cold-start"
// control: a chain whose claimed starting doc was NEVER memoized at all -- the plainest way
// condition (2) can fail, and (since nothing has been read yet in this episode) the case the old
// `foreign-lineage` row wrongly claimed would land there instead. It must not: a hint's mere
// PRESENCE routes to `hint-rejected` before `cold-start`/`foreign-lineage` are even considered.
test("condition (2), and hint-rejected outranks foreign-lineage/cold-start: a chain whose starting doc was never memoized", () => {
  const meta = { origin: "test", agent: "h" } as const;
  const neverRead = buildAgedRecord(8); // deliberately NOT primed
  const t = tx(meta, spliceAt(neverRead, 1, 0, [text(pid("h", 1), "z")]));
  const after = apply(neverRead, t);
  const chain: readonly HintLink[] = [{ txn: t, before: neverRead, after }];
  expect(collect(() => { readingOf(after, chain).blockSpanAt(1); })).toEqual(["hint-rejected"]);
});

// CONDITION (3), and the mutation that would SURVIVE a naive "does a chain exist" check: correct
// LENGTH, one broken INTER-link joint. Both links are present and both txns look plausible; only a
// walk that checks every joint's doc identity (chain[0].after vs chain[1].before) catches it.
test("condition (3) -- a correct-length chain with one broken inter-link joint is REJECTED", () => {
  const { before, after, chain } = twoStep();
  readingOf(before).blockSpanAt(1); // prime
  const unrelated = buildAgedRecord(8);
  const broken: readonly HintLink[] = [chain[0]!, { ...chain[1]!, before: unrelated }];
  expect(broken.length, "fixture check: the chain is still the right length").toBe(chain.length);
  expect(collect(() => { readingOf(after, broken).blockSpanAt(1); })).toEqual(["hint-rejected"]);
});

// CONDITION (4): a chain that is internally consistent and rooted at a genuinely memoized doc, but
// does not reach the doc actually being read. `chain` here really did happen (`before` -> `after`),
// just not for `stranger`.
test("condition (4) -- a chain that does not reach the presented doc is REJECTED", () => {
  const { before, chain } = twoStep();
  readingOf(before).blockSpanAt(1); // prime
  const stranger = buildAgedRecord(8);
  expect(collect(() => { readingOf(stranger, chain).blockSpanAt(1); })).toEqual(["hint-rejected"]);
});

// THE CAPACITY REGRESSION: an earlier draft of this fix (round 1, before `751c55e`'s ruling) tried
// carrying a single `lastComputed` slot to work around the memo having no reverse index from a
// symbol back to a store object. That slot was measured to be a CAPACITY-1 cache on the hint
// path -- one unrelated hint-less read in between rejected a subsequent, still-valid chain -- which
// is exactly the probe-thrash the WeakMap memo was chosen over an LRU to prevent (see reading.ts's
// memo header comment). `HintLink` carrying `Doc` references removed the need for any side slot
// (`chain[0].before.store` IS the WeakMap key), so this can no longer happen -- pinned here so it
// cannot quietly come back.
test("a hint-less read in between does not evict a still-reachable base from the hint path", () => {
  const { before, after, chain } = twoStep();
  readingOf(before).blockSpanAt(1); // prime -- `before` stays reachable via this closure
  readingOf(buildAgedRecord(8)).blockSpanAt(1); // an UNRELATED hint-less read landing in between
  expect(collect(() => { readingOf(after, chain).blockSpanAt(1); })).toEqual([]);
});

// REGRESSION (fix round 1, `751c55e`): the exact counterexample the coordinator's review measured.
// `lineage` names the STORE; `IndexState` is a function of the PAIR `(store, markOps)`. A mark-only
// txn REUSES the store object (`ops.ts:63`), so `base` and `marked` below share a store and differ
// only in mark log -- and an HONEST chain built from `base` must not be able to verify against
// `marked`'s memo entry just because the store half matches.
test("REGRESSION: an honest hint chain is REJECTED against a same-store, different-markOps memo entry, never folded", () => {
  const meta = { origin: "test", agent: "h" } as const;
  const base = buildAgedRecord(8);
  readingOf(base).blockSpanAt(1); // memoizes (base.store, base.markOps)

  // A mark-only txn: SAME store object, a NEW `markOps` array. `marked` genuinely happened; it
  // just happens to share `base`'s store.
  const markTxn = tx(meta, turnInto(base, pid("aged", 0), "list-item", pid("h", 99)));
  const marked = apply(base, markTxn);
  expect(marked.store, "fixture check: turnInto never touches the store").toBe(base.store);
  expect(marked.markOps).not.toBe(base.markOps);
  readingOf(marked).blockSpanAt(1); // OVERWRITES the memo entry for the shared store -- it is now
  // keyed to `marked`'s markOps. `base`'s own entry no longer exists under this store key.

  // An HONEST single-link chain built from `base`, not `marked`: a real splice applied to the real
  // `base`.
  const t = tx(meta, spliceAt(base, 1, 0, [text(pid("h", 1), "z")]));
  const spliced = apply(base, t);
  const chain: readonly HintLink[] = [{ txn: t, before: base, after: spliced }];

  // `spliced` is a brand-new store: a genuine miss. Verification must fail -- the only entry
  // reachable for `base`'s store now belongs to `marked`, whose `markOps` differ from `base`'s.
  expect(collect(() => { readingOf(spliced, chain).blockSpanAt(1); })).toEqual(["hint-rejected"]);

  // And the state actually memoized for `spliced` is the ORACLE's -- not a fold contaminated by
  // `marked`'s blockType claim, the exact corruption the review measured (folded `[1,0,...]`
  // against the oracle's `[0,...]`).
  expect(debugMemoStateForTest(spliced)).toEqual(recomputeIndex(spliced));
});

// ── FIX ROUND 2: THE `markOps` HALF OF `sameDoc`, ISOLATED ──────────────────────────────────────
//
// Round 1's regression test above pins the `markOps` check at condition (2) (the STARTING doc).
// Nothing pinned it at condition (3) (an INTER-link joint) or condition (4) (the TERMINAL joint) --
// `sameDoc(a, b) => a.store === b.store` (dropping `&& a.markOps === b.markOps`) left 11/11 green
// on round 1's suite. This is the mirror image of round 1's Critical: that defect let a fold GAIN a
// stale claim it shouldn't have; this one lets a fold LOSE a real claim it should have, because an
// honest chain silently verifies against (or through) a same-store, different-markOps doc and the
// fold never applies the mark op that produced the difference.

// CONDITION (4)'s markOps half. Exact shape the reviewer measured: an honest single-link chain
// reaches `spliced`, but the doc actually being read is `markedSpliced` -- same store as `spliced`,
// a `turnInto` claim `spliced` never had.
test("condition (4)'s markOps half: an honest chain must not verify against a same-store, different-markOps PRESENTED doc", () => {
  const meta = { origin: "test", agent: "h" } as const;
  const base = buildAgedRecord(8);
  readingOf(base).blockSpanAt(1); // prime

  const t = tx(meta, spliceAt(base, 1, 0, [text(pid("h", 1), "z")]));
  const spliced = apply(base, t);

  const markTxn = tx(meta, turnInto(spliced, pid("aged", 0), "list-item", pid("h", 77)));
  const markedSpliced = apply(spliced, markTxn); // SAME store as `spliced`, a NEW `markOps` array
  expect(markedSpliced.store, "fixture check: turnInto never touches the store").toBe(spliced.store);

  const chain: readonly HintLink[] = [{ txn: t, before: base, after: spliced }];

  // `chain` honestly reaches `spliced`, not `markedSpliced` -- store matches, `markOps` does not.
  expect(collect(() => { readingOf(markedSpliced, chain).blockSpanAt(1); })).toEqual(["hint-rejected"]);
  // And the memoized state is the ORACLE's for `markedSpliced` (carrying the `turnInto` claim) --
  // not the fold's, which never applied that mark op and would have dropped the claim entirely.
  expect(debugMemoStateForTest(markedSpliced)).toEqual(recomputeIndex(markedSpliced));
});

// CONDITION (3)'s markOps half: an inter-link joint spanning a DROPPED mark-only event. Real
// history: `base` -t1-> `mid` -markTxn-> `midMarked` -t2-> `after` (three real events). The hint
// below reports only two links and never mentions the mark-only event at all -- link0 honestly
// ends at `mid` (what `t1` really produces), link1 honestly starts from `midMarked` (what `t2` was
// really applied to) -- but the JOINT between them is never itself represented, so the chain's own
// continuity claim (`mid` == `midMarked`) is false: same store, different mark log.
test("condition (3)'s markOps half: an inter-link joint spanning a dropped mark-only event is REJECTED", () => {
  const meta = { origin: "test", agent: "h" } as const;
  const base = buildAgedRecord(8);
  readingOf(base).blockSpanAt(1); // prime

  const t1 = tx(meta, spliceAt(base, 1, 0, [text(pid("h", 1), "x")]));
  const mid = apply(base, t1);

  const markTxn = tx(meta, turnInto(mid, pid("aged", 0), "list-item", pid("h", 88)));
  const midMarked = apply(mid, markTxn); // SAME store as `mid`, a NEW `markOps` array
  expect(midMarked.store, "fixture check: turnInto never touches the store").toBe(mid.store);

  const t2 = tx(meta, spliceAt(midMarked, 1, 0, [text(pid("h", 2), "y")]));
  const after = apply(midMarked, t2);

  const chain: readonly HintLink[] = [
    { txn: t1, before: base, after: mid },       // honest: t1 really produces `mid`
    { txn: t2, before: midMarked, after },        // honest: t2 was really applied to `midMarked`
  ];

  expect(collect(() => { readingOf(after, chain).blockSpanAt(1); })).toEqual(["hint-rejected"]);
  // The oracle for `after` carries the `turnInto` claim (`after.markOps` IS `midMarked.markOps` --
  // a splice never touches `markOps`); a fold that skipped the dropped mark-only link would not.
  expect(debugMemoStateForTest(after)).toEqual(recomputeIndex(after));
});

// ── FIX ROUND 2: `hint-rejected` OUTRANKS `foreign-lineage` EVEN ONCE `everComputed` IS TRUE ────
//
// Round 1's "hint-rejected outranks foreign-lineage/cold-start" control (condition (2), above)
// primes nothing beforehand -- its rejected hint is the FIRST read in its `collect()` episode, so
// `everComputed` is still `false` at assertion time. Swapping the reason ternary to
// `everComputed ? "foreign-lineage" : hint !== undefined ? "hint-rejected" : "cold-start"` (checking
// `everComputed` BEFORE the hint) left that control green, because it never exercises the
// `everComputed === true` case. This one primes INSIDE the same episode first, so `everComputed` is
// genuinely `true` when the rejected hint is presented.
test("hint-rejected outranks foreign-lineage even once everComputed is already true in the same episode", () => {
  const meta = { origin: "test", agent: "h" } as const;
  const primer = buildAgedRecord(8);
  const neverRead = buildAgedRecord(8);
  const t = tx(meta, spliceAt(neverRead, 1, 0, [text(pid("h", 1), "q")]));
  const after = apply(neverRead, t);
  const chain: readonly HintLink[] = [{ txn: t, before: neverRead, after }];

  expect(collect(() => {
    readingOf(primer).blockSpanAt(1); // cold-start -- flips `everComputed` true INSIDE this episode
    readingOf(after, chain).blockSpanAt(1); // a hint that fails verification, with everComputed now true
  })).toEqual(["cold-start", "hint-rejected"]);
});

// ── FIX ROUND 3: THE `store` HALF OF `sameDoc`, ISOLATED ─────────────────────────────────────────
//
// Round 3's standing rule (Julian): an identity predicate ships with a per-FIELD mutation for every
// field it claims to compare. Applied to `sameDoc`'s `store` half -- untested until now -- it found
// a live gap: `sameDoc = (a, b) => a.markOps === b.markOps` (dropping `store`) left round 2's full
// 14/14 green. Root cause (`ops.ts:79`, stated beside `sameDoc` itself now): a splice-only chain
// threads the SAME `markOps` array reference through every step, so on the fixtures this file
// mostly uses (no mark op anywhere), `markOps` never actually distinguishes one doc from another --
// `store` was silently doing ALL the discriminating work whenever no mark op was in play. This is
// NOT theoretical: a link claiming the wrong STORE, on a chain with no mark ops anywhere, verifies
// and folds -- a WRONG VALUE, the same failure class as round 1's Critical, in the field that fix
// never covered.
test("condition (4)'s store half: a chain with matching markOps (same reference, pure-splice lineage) but the WRONG store is REJECTED", () => {
  const meta = { origin: "test", agent: "h" } as const;
  const base = buildAgedRecord(8);
  readingOf(base).blockSpanAt(1); // prime

  const t = tx(meta, spliceAt(base, 1, 0, [text(pid("h", 1), "z")]));
  const spliced = apply(base, t); // NEW store; markOps === base.markOps (same ref -- pure splice, ops.ts:79)

  // A SECOND, unrelated pure splice off `spliced`: yet another NEW store, but `markOps` is STILL
  // the same reference all the way back to `base` -- no mark op has run anywhere in this lineage.
  const t2 = tx(meta, spliceAt(spliced, 1, 0, [text(pid("h", 2), "w")]));
  const wrongStore = apply(spliced, t2);
  expect(wrongStore.markOps, "fixture check: markOps is the SAME reference the whole way -- no mark op ran").toBe(base.markOps);
  expect(wrongStore.store, "fixture check: the store really is different").not.toBe(spliced.store);

  const chain: readonly HintLink[] = [{ txn: t, before: base, after: spliced }];

  // `chain` honestly reaches `spliced`, not `wrongStore` -- `markOps` matches (same reference), but
  // the STORE does not. A `markOps`-only comparator would call this a match.
  expect(collect(() => { readingOf(wrongStore, chain).blockSpanAt(1); })).toEqual(["hint-rejected"]);
  // And the memoized state for `wrongStore` is the ORACLE's (reflecting `t2`'s own splice) -- not a
  // fold that stopped at `spliced` and silently dropped `t2` entirely.
  expect(debugMemoStateForTest(wrongStore)).toEqual(recomputeIndex(wrongStore));
});

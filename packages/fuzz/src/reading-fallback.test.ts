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
  readingOf, recordHint, debugSetReadingFallbackSinkForTest, debugMemoStateForTest, fallbackCollector,
  recomputeIndex, pid, text, marker, spliceAt, apply, tx, turnInto,
  type Doc, type HintLink, type Transaction,
} from "@zettel/model";
import { createStore, createTxnLoop, type ExternalEntry } from "@zettel/editor-core";
import { buildAgedRecord } from "./aged-record.js";
import { OP_CORPUS } from "./op-corpus.js";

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

// THE EVICTION TEST. mount.ts's four batch commands (`setBlockType`, `toggleList`, `indentItem`,
// `outdentItem`) each build synthetic probe docs in a loop, all four through the one
// `advanceProbe` helper -- cited by SYMBOL, not by line, per this branch's own rule: the number
// this comment shipped with (`:1731`) named none of the four sites by the time the branch ended,
// and a coordinate that drifts fails SILENTLY where a symbol fails loudly. Under a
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
  const markOnly: Doc = { store: base.store, markOps: [], unplaced: base.unplaced };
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
  const chain: readonly HintLink[] = [recordHint(before, t1, mid), recordHint(mid, t2, after)];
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
  const chain: readonly HintLink[] = [recordHint(neverRead, t, after)];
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
  // A boundary change invalidates the scoped structural memo, so this still exercises hints.
  const t = tx(meta, spliceAt(base, 1, 0, [marker(pid("h", 1), "paragraph")]));
  const spliced = apply(base, t);
  const chain: readonly HintLink[] = [recordHint(base, t, spliced)];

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

  const chain: readonly HintLink[] = [recordHint(base, t, spliced)];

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
    recordHint(base, t1, mid),          // honest: t1 really produces `mid`
    recordHint(midMarked, t2, after),   // honest: t2 was really applied to `midMarked`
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
  const chain: readonly HintLink[] = [recordHint(neverRead, t, after)];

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
  // A new marker forces a structural miss and makes a dropped splice observable in the index.
  const t2 = tx(meta, spliceAt(spliced, 1, 0, [marker(pid("h", 2), "paragraph")]));
  const wrongStore = apply(spliced, t2);
  expect(wrongStore.markOps, "fixture check: markOps is the SAME reference the whole way -- no mark op ran").toBe(base.markOps);
  expect(wrongStore.store, "fixture check: the store really is different").not.toBe(spliced.store);

  const chain: readonly HintLink[] = [recordHint(base, t, spliced)];

  // `chain` honestly reaches `spliced`, not `wrongStore` -- `markOps` matches (same reference), but
  // the STORE does not. A `markOps`-only comparator would call this a match.
  expect(collect(() => { readingOf(wrongStore, chain).blockSpanAt(1); })).toEqual(["hint-rejected"]);
  // And the memoized state for `wrongStore` is the ORACLE's (reflecting `t2`'s own splice) -- not a
  // fold that stopped at `spliced` and silently dropped `t2` entirely.
  expect(debugMemoStateForTest(wrongStore)).toEqual(recomputeIndex(wrongStore));
});

// ── TASK 9: THE SEAMS ACTUALLY EMIT CHAINS ──────────────────────────────────────────────────────
//
// Everything above this line hands `readingOf` a chain the TEST built. These drive the real seam --
// `@zettel/editor-core`'s replay Store -- and assert that what it emits is enough to keep a read
// off the recompute path. The Store is the seam because it is where `apply` is called: its
// `commit`/`undo`/`redo`/`applyExternal` log a txn and invalidate, and the replay loop that
// actually applies it records both endpoints there, at the only moment both are in hand.
//
// WHAT THIS CAN AND CANNOT PROVE. It cannot prove any INDIVIDUAL link is honest -- nothing can, at
// read time, without applying the txn, which is the cost the hint exists to avoid (see
// `recordHint`'s header). What it does prove is the construction backstop: driving every corpus
// shape end to end through the real seam and comparing the FOLDED index against `recomputeIndex`'s
// oracle at every generation means a systematically dishonest seam diverges here, in CI.

const PEER = "gate/peer";
const peerEntry = (txn: Transaction, i: number): ExternalEntry =>
  ({ txn, order: { seq: i + 1, agent: PEER, counter: i }, consumed: i });

// THE COMPOUND-MEMBER GATE. Every non-pending corpus member, generation by generation, through
// `applyExternal` -- the peer-arrival seam, which is the one a co-typing session drives most.
// TWO assertions, and both are load-bearing: ZERO fallbacks (the fold happened) and the memoized
// state EQUALS the frozen oracle for the doc actually being read (the fold was RIGHT). Either
// alone is satisfiable by a broken implementation -- a seam that emitted nothing would keep the
// second and lose the first; a seam that folded the wrong txn would keep the first and lose the
// second.
test("every corpus shape stays on the fast path through the Store seam, and folds to the oracle", () => {
  for (const member of OP_CORPUS) {
    if (member.pending !== undefined) continue; // declared, not yet runnable -- see op-corpus.ts
    const start = buildAgedRecord(8);
    const txns = member.txns(start);
    const steps = member.steps(start);
    const store = createStore(start, { agent: "gate/seat" });
    readingOf(store.getDoc()).blockSpanAt(1); // prime the memo for the base doc, uncollected

    const reasons = collect(() => {
      for (const [i, txn] of txns.entries()) {
        store.applyExternal([peerEntry(txn, i)]);
        const doc = store.getDoc();
        const reading = readingOf(doc, store.takeHints());
        // Touch the Reading, so the gate fails if `readingOf` ever stops consulting the memo
        // eagerly and starts deferring the work to a method.
        reading.blockSpanAt(1);
        expect(
          debugMemoStateForTest(doc),
          `corpus shape "${member.name}" generation ${i + 1}: the folded index diverged from the oracle`,
        ).toEqual(recomputeIndex(doc));
        // And the seam really replayed the member's own edit -- not a silently-dropped op set that
        // would make the fold trivially right about a doc nothing happened to.
        expect(
          doc.store.liveLength(),
          `corpus shape "${member.name}" generation ${i + 1}: the Store's replay diverged from steps()`,
        ).toBe(steps[i]!.store.liveLength());
        expect(doc.store.fullLength()).toBe(steps[i]!.store.fullLength());
      }
    });
    expect(reasons, `corpus shape "${member.name}" left the fast path`).toEqual([]);
  }
});

// THE TWO-TXNS-ONE-READ SHAPE, EXPLICITLY -- and the entire reason the hint is a CHAIN rather than
// a single txn. A local dispatch and a peer arrival landing between the same two reads is the
// ROUTINE co-typing case, not the exotic one: a single-txn hint would miss its before-endpoint on
// the second txn and recompute the whole frame. The peer's transaction is deliberately built
// against `start` -- the doc the peer saw -- not against the post-dispatch doc, because that is
// what concurrent means; it still applies, because ops anchor on position ids.
test("two transactions between two reads -- a local dispatch and a concurrent peer arrival -- stay on the fast path", () => {
  const start = buildAgedRecord(8);
  const store = createStore(start, { agent: "seat/local" });
  readingOf(store.getDoc()).blockSpanAt(1); // prime, uncollected
  const peerTxn = tx({ origin: "peer", agent: PEER }, spliceAt(start, 1, 0, [text(pid("p", 1), "P")]));

  const reasons = collect(() => {
    store.commit(1, (doc, alloc) => ({
      txn: tx({ origin: "test", agent: "seat/local" }, spliceAt(doc, 1, 0, [text(alloc.alloc(1)[0]!, "L")])),
      extra: null,
    }));
    store.applyExternal([{ txn: peerTxn, order: { seq: 2, agent: PEER, counter: 0 }, consumed: 0 }]);
    readingOf(store.getDoc(), store.takeHints()).blockSpanAt(1); // ONE read, after BOTH
  });

  expect(reasons, "a two-link chain from two different seams was not folded").toEqual([]);
  const doc = store.getDoc();
  expect(debugMemoStateForTest(doc)).toEqual(recomputeIndex(doc));
});

// THE TASK-6 REFUTATION, PINNED. `indexFor` used to try the hint only when `cached === undefined`,
// on the reasoning that a chain "has nothing to say" about a mark-only transaction. It has
// everything to say: `foldTxn` folds mark ops, and a mark-only txn REUSES the store object, so
// `turnInto` -- every block conversion, every input rule that opens a list, every heading chord --
// landed on exactly the branch that guard excluded and paid `mark-log-changed` with a verifiable
// chain in hand. This is the control on the fix; the `mark-log-changed` positive control further up
// (which passes NO hint) is the control on the row still existing.
test("a hinted MARK-ONLY advance folds -- it does not report mark-log-changed", () => {
  const start = buildAgedRecord(8);
  const store = createStore(start, { agent: "gate/seat" });
  readingOf(store.getDoc()).blockSpanAt(1); // prime, uncollected
  const markTxn = tx({ origin: "test", agent: PEER }, turnInto(start, pid("aged", 0), "list-item", pid("m", 1)));

  const reasons = collect(() => {
    store.applyExternal([peerEntry(markTxn, 0)]);
    readingOf(store.getDoc(), store.takeHints()).blockSpanAt(1);
  });

  expect(reasons, "a mark-only advance with a verifiable chain was not folded").toEqual([]);
  const doc = store.getDoc();
  expect(doc.store, "fixture check: turnInto never touches the store").toBe(start.store);
  expect(debugMemoStateForTest(doc)).toEqual(recomputeIndex(doc));
});

// THE DROP RULES, both of them -- "a hint, not a log". Each asserts `foreign-lineage`, NOT
// `hint-rejected`: dropping means the Store offers NOTHING, and the read is then honestly a read
// of a doc nobody has a chain for. Reporting `hint-rejected` there would send a triager after a
// seam bug that does not exist (that row's own note says to chase the seam).

// DROP 1: an OUT-OF-ORDER arrival. The Store rewinds its replay to a checkpoint at or before the
// insertion index, so every apply that follows starts from a doc no reader ever read -- no chain
// rooted there could verify.
test("an out-of-order arrival DROPS the chain rather than offering one that cannot verify", () => {
  const start = buildAgedRecord(8);
  const store = createStore(start, { agent: "gate/seat" });
  const early = tx({ origin: "peer", agent: PEER }, spliceAt(start, 1, 0, [text(pid("p", 10), "E")]));
  const late = tx({ origin: "peer", agent: PEER }, spliceAt(start, 1, 0, [text(pid("p", 20), "L")]));

  store.applyExternal([{ txn: late, order: { seq: 9, agent: PEER, counter: 9 }, consumed: 9 }]);
  readingOf(store.getDoc()).blockSpanAt(1); // derive + memoize, uncollected

  const reasons = collect(() => {
    // `debugSetReadingFallbackSinkForTest` resets `everComputed` on every call, so an episode's
    // FIRST miss is always `cold-start` regardless of what the process has already computed (see
    // the `foreign-lineage` positive control above, which spends it the same way). Spend it on an
    // unrelated doc, so the assertion below is about the reason this test is actually pinning.
    readingOf(buildAgedRecord(2)).blockSpanAt(1);
    // seq 5 sorts BEFORE the seq-9 entry already logged: an insertion in the middle, which rewinds.
    store.applyExternal([{ txn: early, order: { seq: 5, agent: PEER, counter: 5 }, consumed: 5 }]);
    readingOf(store.getDoc(), store.takeHints()).blockSpanAt(1);
  });

  expect(reasons).toEqual(["cold-start", "foreign-lineage"]);
  const doc = store.getDoc();
  expect(debugMemoStateForTest(doc)).toEqual(recomputeIndex(doc));
});

// DROP 2: a chain nobody drained, past the retention bound. Each link pins a `Doc`; the Store
// already accepts one retained `Doc` per 64 log entries for its checkpoints, and a hint may not
// out-retain the memo it exists to repair. 65 applies with no drain in between is over the line.
test("an undrained chain past the retention bound is DROPPED, not retained", () => {
  const start = buildAgedRecord(8);
  const store = createStore(start, { agent: "gate/seat" });
  readingOf(store.getDoc()).blockSpanAt(1); // prime, uncollected
  // Text-only versions now preserve the structural memo without a hint; use boundaries here.
  for (let i = 0; i < 65; i++) {
    const doc = store.getDoc(); // derive as we go, so each entry is an in-order append, never a rewind
    store.applyExternal([peerEntry(tx({ origin: "peer", agent: PEER }, spliceAt(doc, 1, 0, [marker(pid("p", 1000 + i), "paragraph")])), i)]);
  }
  const reasons = collect(() => {
    readingOf(buildAgedRecord(2)).blockSpanAt(1); // spend the episode's cold-start -- see the test above
    readingOf(store.getDoc(), store.takeHints()).blockSpanAt(1);
  });
  expect(reasons, "65 unconsumed links were still being offered").toEqual(["cold-start", "foreign-lineage"]);
  // And the chain really was cleared rather than merely refused once: the NEXT advance is hintable
  // again, from the doc the read above just memoized.
  const next = collect(() => {
    const doc = store.getDoc();
    store.applyExternal([peerEntry(tx({ origin: "peer", agent: PEER }, spliceAt(doc, 1, 0, [text(pid("p", 2000), "q")])), 100)]);
    readingOf(store.getDoc(), store.takeHints()).blockSpanAt(1);
  });
  expect(next, "the Store never recovered after dropping a chain").toEqual([]);
});

// `takeHints` DERIVES FIRST, so the chain it returns always ends at the doc `getDoc()` returns --
// whichever order a caller calls the two in. Without that, a caller who drained BEFORE deriving
// would take an empty chain and strand the real links for a later read whose `before` endpoint
// nothing ever memoized: a `hint-rejected` manufactured purely by argument-evaluation order.
test("takeHints() before getDoc() is not a trap: the chain still covers the pending applies", () => {
  const start = buildAgedRecord(8);
  const store = createStore(start, { agent: "gate/seat" });
  readingOf(store.getDoc()).blockSpanAt(1); // prime, uncollected
  const t = tx({ origin: "peer", agent: PEER }, spliceAt(start, 1, 0, [text(pid("p", 30), "x")]));
  const reasons = collect(() => {
    store.applyExternal([peerEntry(t, 0)]);
    const hint = store.takeHints(); // drained BEFORE the doc is asked for
    readingOf(store.getDoc(), hint).blockSpanAt(1);
  });
  expect(reasons).toEqual([]);
});

// ── THE SECOND SEAM'S COMPOUND GATE, and the measurement that forced it ────────────────────────
//
// The gate above drives the replay Store. `txn-loop.ts` is the OTHER seam that applies txns -- the
// one the DOM mount and newsprint's input rules commit through -- and until this test nothing drove
// a corpus shape through it. Task 9's report claimed the two-transaction fixture in
// `txn-loop.hints.test.ts` ruled out a "record once outside the loop" implementation. IT DOES NOT,
// and the correction is worth more than the claim was: a reviewer installed exactly that slip
// (`recordApplied(beforeBatch, txns[last], doc)` after the loop -- honest ENDPOINTS for the whole
// batch, naming only the LAST of several transitions) and the FULL 1,576-test suite stayed green.
//
// It is not benign. Measured, per corpus member, one batch through the slipped loop:
//
//   undo-revive · multi-range · contiguous-double-insert · two-seat-duel   folded === oracle
//   retire-promotes-runner-up · input-rule-list · indent-batch             folded !== ORACLE
//
// Zero fallbacks reported in every case -- `verifies` cannot see it, by design (reading.ts's
// residual). So a plausible implementation slip folded a WRONG INDEX, silently, and nothing in the
// repo objected. That is the second layer of the design -- "construction backstops it in CI" --
// simply not reaching this seam, and this test is that reach.
//
// WHY THE WHOLE BATCH IN ONE `applyExternal` CALL: this is the ONLY delivery shape that can
// discriminate the slip. Deliver a member's transactions one per call and "the last transaction of
// the batch" IS "the transaction", so the slipped implementation records exactly what the correct
// one records. The Store gate above covers the per-generation shape; this covers the batch.
//
// AND WHY THE CORPUS NEEDED ITS MARK-AND-MARKER MEMBERS: the four splice-only members above agree
// with the oracle even when links are skipped, because a pure text splice moves no marker and no
// claim, so `IndexState` is blind to it. Only a member whose transactions touch the MARK LOG or
// splice a MARKER can catch this. `retire-promotes-runner-up`, `input-rule-list` and `indent-batch`
// are the three that do -- which is a use for them nobody predicted when they were added.
//
// WHAT THIS STILL DOES NOT CATCH, stated so the residual is not overclaimed a second time: a
// SINGLE-transaction seam that records some other transaction entirely. There is no structural
// asymmetry to exploit there, and read-time verification is barred from applying the txn to check.
// That case is held by `recordHint` being the one audited construction site, and by nothing else.
test("every corpus shape stays on the fast path through the txn-loop seam too, and folds to the oracle", () => {
  for (const member of OP_CORPUS) {
    if (member.pending !== undefined) continue; // declared, not yet runnable -- see op-corpus.ts
    const start = buildAgedRecord(8);
    const txns = member.txns(start);
    const steps = member.steps(start);
    const loop = createTxnLoop(start, { agent: "gate/loop" });
    readingOf(loop.getDoc()).blockSpanAt(1); // prime the memo for the base doc, uncollected

    const reasons = collect(() => {
      expect(loop.applyExternal([...txns], {}), `corpus shape "${member.name}": the batch was not integrated`).toBe(true);
      const doc = loop.getDoc();
      readingOf(doc, loop.takeHints()).blockSpanAt(1);
      expect(
        debugMemoStateForTest(doc),
        `corpus shape "${member.name}": the folded index diverged from the oracle through the txn-loop seam`,
      ).toEqual(recomputeIndex(doc));
      // And the seam really replayed the member's own edit, so the fold is not trivially right
      // about a doc nothing happened to.
      expect(doc.store.liveLength(), `corpus shape "${member.name}": the loop's replay diverged from steps()`)
        .toBe(steps[steps.length - 1]!.store.liveLength());
      expect(doc.store.fullLength()).toBe(steps[steps.length - 1]!.store.fullLength());
    });
    expect(reasons, `corpus shape "${member.name}" left the fast path through the txn-loop seam`).toEqual([]);
  }
});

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
import { readingOf, debugSetReadingFallbackSinkForTest, fallbackCollector, type Doc } from "@zettel/model";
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

// Tier-2: the aged-record SCALING harness. Tier-1 gates (projection-incremental.test.ts, keypress-replay.test.ts)
// each pin call counts at ONE fixed, small fixture — real
// and valuable, but a bound proven at N=8 is not evidence it holds at N=8,000; it is one point on
// a curve nobody swept. This file sweeps `buildAgedRecord` (aged-record.ts) across growing sizes
// and re-runs the same call-count assertion at each — spying on `projector()`'s own recompute
// counters, never wall time, so a regression cannot hide
// behind a fast machine.
import { expect, test } from "vitest";
import { pid, text, apply, tx, spliceAt, type Chunk, type Doc, type RunStore, type Schema } from "@zettel/model";
import { kitSchema, projector } from "@zettel/test-islands/bound";
import { buildAgedRecord, agedRecordBlockOffset } from "./aged-record.js";

const meta = { origin: "t", peer: "a" } as const;
const backspace = (d: Doc, offset: number): Doc =>
  apply(d, tx(meta, spliceAt(d, offset, 1, undefined, undefined, undefined, pid("del", offset))));

const SIZES = [8, 80, 800, 8_000] as const;

// THE SHAPE THIS SWEEP ACTUALLY TESTS IS BACKSPACE, AND THE NAME NOW SAYS SO.
//
// It was called "a pure text keystroke recomputes O(1) chunks and blocks" until 2026-08-03. It
// sweeps `backspace` — the one edit shape that cannot split a leaf, because a delete tombstones
// IN PLACE and never grows a leaf's full length. Swap the edit for a single-character INSERT,
// changing nothing else, and three of the four assertions below are false in all twelve cells
// (4 sizes × 3 positions): `lastStructureDirty()` is `true` everywhere, `recomputes()` is 2
// everywhere, and `blockRecomputes()` is 2 at every mid-block and last-block position. Measured by
// the re-reviewer of commit f402cae:
//
//   n=8    block=0 sd=true rc=2 brc=1 | block=4 sd=true rc=2 brc=2 | block=7 sd=true rc=2 brc=2
//   n=8000 ...                        | ...                       | block=7999 sd=true rc=2 brc=2
//
// THE GAP IS REAL AND IT IS OWNED ELSEWHERE. The projector's pass-3 fast path is not closed under
// insertion; `packages/fuzz/src/projector-fallback.test.ts`'s leaf-split PIN holds it open by name
// (four of six corpus members report `new-chunk-id` on this same `buildAgedRecord` fixture, with
// the 10.3 ms vs 4.1 ms cost at n=8,000 measured in that pin's comment), audit row 10 states it,
// and `docs/roadmap.zettel` tracks the debt. NOT fixed here on purpose: expanding the fast path is
// a different slice, and widening this sweep to inserts before that slice lands would be a red
// gate for a known, tracked reason rather than a new fact.
//
// So: this file is the SIZE sweep for the shape that stays on the fast path. Nothing below is
// weakened; the name and this note simply stop the file from claiming the shape it skips. The
// disclosure used to live only in a comment in projector-fallback.test.ts — a different file,
// which is not where a reader of this test's name is standing.
test("a BACKSPACE keystroke recomputes O(1) chunks and blocks, independent of record size (inserts are the disclosed gap above)", () => {
  for (const n of SIZES) {
    // Built once per size and reused across targets below (Doc is immutable — `backspace`
    // returns a fresh value, never mutates `base`) so the O(blocks) SumTree build itself, which
    // this gate does not care about, isn't paid 3× per size.
    const base = buildAgedRecord(n);
    // front, middle, and last block — the cascade this repo has hit before was a
    // front-of-doc-specific tail, so locality must hold WHEREVER the keystroke lands, not just at
    // the position a single fixed-size fixture happened to exercise.
    const targets = [0, n >> 1, n - 1];
    for (const blockIndex of targets) {
      const p = projector();
      p.project(base); // cold start — builds every cache; not the pass under test

      const d = backspace(base, agedRecordBlockOffset(blockIndex) + 1);
      p.project(d);

      expect(p.lastStructureDirty(), `n=${n} block=${blockIndex}: a backspace must stay on the fast path`).toBe(false);
      expect(p.recomputes(), `n=${n} block=${blockIndex}: chunks recomputed`).toBe(1);
      expect(p.blockRecomputes(), `n=${n} block=${blockIndex}: blocks re-assembled`).toBe(1);
      expect(p.forestNodeAllocs(), `n=${n} block=${blockIndex}: forest nodes allocated`).toBe(1);
    }
  }
});

// On a flat document every block is a projection-tree root. Every existing pass-4 regression
// (projection-incremental.test.ts) fixes its root count at 1–2 via a nested list/list-item chain,
// so it says nothing about this shape, which `buildAgedRecord` is: real prose with no lists or
// quotes, the common case. On a text pass the projector carries last pass's root list forward and
// rebuilds only the root holding the edit, so it visits that root's chain and no other root.
// (Until 2026-12 this was a KNOWN GAP pinned at `forestVisits() === n`.)
test("forest traversal on a flat (unindented) record visits the edited block only, at every size", () => {
  for (const n of SIZES) {
    const p = projector();
    let d = buildAgedRecord(n);
    p.project(d);

    d = backspace(d, agedRecordBlockOffset(n - 1) + 1); // edit the LAST block — cheapest case for any O(record) walk from the front
    p.project(d);

    expect(p.lastStructureDirty()).toBe(false);
    expect(p.forestNodeAllocs()).toBe(1);
    expect(p.forestVisits(), `n=${n}: the edited root's chain, depth 0`).toBe(1);
  }
});

// A store that counts what a pass takes from it: chunks yielded by `chunks()` (the whole-document
// walk), and reads of a chunk's contents (runs, version, live length), so a pass can be held to the
// chunks it rebuilds.
const countingChunks = (store: RunStore, reads: { n: number; yielded?: number }): RunStore => {
  const chunk = (c: Chunk): Chunk => new Proxy(c, { get: (t, p) => { if (p === "runs" || p === "version" || p === "liveLength") reads.n++; return Reflect.get(t, p); } });
  return {
    ...store, // the store is a frozen object of closures, so a copy with two members swapped is the same store
    chunks: function* () { for (const c of store.chunks()) { reads.yielded = (reads.yielded ?? 0) + 1; yield chunk(c); } },
    chunk: (id) => { const c = store.chunk(id); return c && chunk(c); },
  };
};

test("a text keystroke walks no chunk of the store, at every size", () => {
  for (const n of SIZES) {
    const reads = { n: 0, yielded: 0 };
    const p = projector();
    let d = buildAgedRecord(n);
    p.project({ ...d, store: countingChunks(d.store, reads) });
    d = backspace(d, agedRecordBlockOffset(n >> 1) + 1);
    reads.yielded = 0;
    p.project({ ...d, store: countingChunks(d.store, reads) });
    expect(p.lastStructureDirty()).toBe(false);
    expect(reads.yielded, `n=${n}`).toBe(0);
  }
});

test("a text keystroke reads the contents of the chunks it rebuilds and no others, at every size", () => {
  const counts = SIZES.map((n) => {
    const reads = { n: 0 };
    const p = projector();
    let d = buildAgedRecord(n);
    p.project({ ...d, store: countingChunks(d.store, reads) });
    d = backspace(d, agedRecordBlockOffset(n >> 1) + 1);
    reads.n = 0;
    p.project({ ...d, store: countingChunks(d.store, reads) });
    expect(p.lastStructureDirty()).toBe(false);
    expect(p.recomputes()).toBe(1);
    return reads.n;
  });
  expect(counts).toEqual([4, 4, 4, 4]); // the one rebuilt chunk: runs twice (its first run, then all), version, live length
});

// Root enclosure (shadow containers for blocks root cannot hold) asks the schema, per root, whether
// root can contain it. On a text pass no block's type or parent changes and no block comes or
// goes, so the grouping is last pass's and the schema is not asked at all.
test("a text keystroke asks the schema nothing about containment, at every size", () => {
  for (const n of SIZES) {
    let asked = 0;
    const counting: Schema = { ...kitSchema, canContain: (parent, child) => { asked++; return kitSchema.canContain(parent, child); } };
    const p = projector(counting);
    let d = buildAgedRecord(n);
    p.project(d);
    asked = 0;
    d = backspace(d, agedRecordBlockOffset(n >> 1) + 1);
    p.project(d);
    expect(p.lastStructureDirty()).toBe(false);
    expect(asked, `n=${n}`).toBe(0);
  }
});

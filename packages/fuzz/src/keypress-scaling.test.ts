// Tier-2: the aged-record SCALING harness. Tier-1 gates (projection-incremental.test.ts, keypress-replay.test.ts)
// each pin call counts at ONE fixed, small fixture — real
// and valuable, but a bound proven at N=8 is not evidence it holds at N=8,000; it is one point on
// a curve nobody swept. This file sweeps `buildAgedRecord` (aged-record.ts) across growing sizes
// and re-runs the same call-count assertion at each — spying on `projector()`'s own recompute
// counters, never wall time, so a regression cannot hide
// behind a fast machine.
import { expect, test } from "vitest";
import { createDoc, pid, text, marker, apply, tx, spliceAt, turnInto, indent, sumTree, type Chunk, type Doc, type Run, type RunStore, type Schema } from "@zettel/model";
import { fallbackCollector } from "@zettel/model/testing";
import { debugSetFallbackSinkForTest, projectorStats } from "@zettel/projection/testing";
import { kitSchema, projector } from "@zettel/test-islands/bound";
import { buildAgedRecord, agedRecordBlockOffset } from "./aged-record.js";

const meta = { origin: "t", peer: "a" } as const;
const backspace = (d: Doc, offset: number): Doc =>
  apply(d, tx(meta, spliceAt(d, offset, 1, undefined, undefined, undefined, pid("del", offset))));

const SIZES = [8, 80, 800, 8_000] as const;

// THE SHAPE THIS SWEEP TESTS IS BACKSPACE: the one edit shape that cannot split a leaf, because a
// delete tombstones IN PLACE and never grows a leaf's full length. Every leaf of `buildAgedRecord`
// is full, so a single-character INSERT splits one, which rebuilds 2 chunks rather than 1. Until
// 2026-12-10 that split also sent pass 3 to its whole-document walk (`new-chunk-id`); it is now
// incremental, and the inserting shapes (a leaf-splitting insert, Enter, join) have their own
// size sweep below, which asserts constant counts rather than these exact ones.
test("a BACKSPACE keystroke recomputes O(1) chunks and blocks, independent of record size", () => {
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

      expect(projectorStats(p).lastStructureDirty(), `n=${n} block=${blockIndex}: a backspace must stay on the fast path`).toBe(false);
      expect(projectorStats(p).recomputes(), `n=${n} block=${blockIndex}: chunks recomputed`).toBe(1);
      expect(projectorStats(p).blockRecomputes(), `n=${n} block=${blockIndex}: blocks re-assembled`).toBe(1);
      expect(projectorStats(p).forestNodeAllocs(), `n=${n} block=${blockIndex}: forest nodes allocated`).toBe(1);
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

    expect(projectorStats(p).lastStructureDirty()).toBe(false);
    expect(projectorStats(p).forestNodeAllocs()).toBe(1);
    expect(projectorStats(p).forestVisits(), `n=${n}: the edited root's chain, depth 0`).toBe(1);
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
    expect(projectorStats(p).lastStructureDirty()).toBe(false);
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
    expect(projectorStats(p).lastStructureDirty()).toBe(false);
    expect(projectorStats(p).recomputes()).toBe(1);
    return reads.n;
  });
  expect(counts).toEqual([4, 4, 4, 4]); // the one rebuilt chunk: runs twice (its first run, then all), version, live length
});

// Every block of `buildAgedRecord` is one chunk. A block of 150 characters spans three, so a key
// typed into its middle chunk rebuilds the block from two clean chunks as well, read from their
// cached segments: pass 3 never yields the store's chunks, and the counts are the same at every size.
test("a text keystroke in a block that spans several chunks: the same work at every size", () => {
  const passes = SIZES.map((n) => {
    const runs: Run[] = [];
    for (let i = 0; i < n; i++) runs.push(marker(pid("long", i * 151), "paragraph"), text(pid("long", i * 151 + 1), "x".repeat(150)));
    let d: Doc = createDoc(sumTree(runs));
    const reads = { n: 0, yielded: 0 };
    const p = projector();
    p.project({ ...d, store: countingChunks(d.store, reads) });
    d = backspace(d, (n >> 1) * 151 + 75);
    reads.n = 0; reads.yielded = 0;
    p.project({ ...d, store: countingChunks(d.store, reads) });
    expect(projectorStats(p).lastStructureDirty()).toBe(false);
    return { yielded: reads.yielded, reads: reads.n, blocks: projectorStats(p).blockRecomputes(), visits: projectorStats(p).forestVisits() };
  });
  expect(passes.map((p) => p.yielded), "chunks yielded by the whole-document walk").toEqual(SIZES.map(() => 0));
  expect(passes[0]!.blocks, "fixture check: one block rebuilt").toBe(1);
  for (const of of ["reads", "blocks", "visits"] as const) {
    expect(new Set(passes.map((p) => p[of])).size, `${of} ${passes.map((p) => p[of]).join(",")}`).toBe(1);
  }
});

// Enter, join and a leaf-splitting insert add, remove or re-chunk blocks. Each of them used to send
// pass 3 to a walk of every chunk (`chunk-shape-changed`, or `new-chunk-id` for the split, since
// every leaf of `buildAgedRecord` is full) and pass 4 to a rebuild of the whole forest (a join's
// `block-removed`, or a structural rebuild of every node); now each re-walks only the changed
// region and patches the forest where it changed. The measured counts are the same at every size.
const STRUCTURAL_EDITS = {
  enter: (d: Doc, mid: number) => apply(d, tx(meta, spliceAt(d, agedRecordBlockOffset(mid) + 10, 0, [marker(pid("enter", 1_000_000_000), "paragraph")]))),
  join: (d: Doc, mid: number) => apply(d, tx(meta, spliceAt(d, agedRecordBlockOffset(mid) - 1, 1, undefined, undefined, undefined, pid("del", 1_000_000_000)))),
  "leaf-splitting insert": (d: Doc, mid: number) => apply(d, tx(meta, spliceAt(d, agedRecordBlockOffset(mid) + 5, 0, [text(pid("ins", 1_000_000_000), "y")]))),
} as const;

const structuralPass = (n: number, edit: (d: Doc, mid: number) => Doc) => {
  const reads = { n: 0, yielded: 0 };
  let asked = 0;
  const p = projector({ ...kitSchema, canContain: (parent, child) => { asked++; return kitSchema.canContain(parent, child); } });
  let d = buildAgedRecord(n);
  p.project({ ...d, store: countingChunks(d.store, reads) });
  const blocks = projectorStats(p).assembledBlocks().length;
  d = edit(d, n >> 1);
  reads.n = 0; reads.yielded = 0; asked = 0;
  const collected = fallbackCollector();
  const restore = debugSetFallbackSinkForTest(collected.sink);
  try { p.project({ ...d, store: countingChunks(d.store, reads) }); } finally { restore(); }
  return {
    reasons: collected.all().map((f) => f.reason), yielded: reads.yielded, reads: reads.n,
    blockDelta: projectorStats(p).assembledBlocks().length - blocks, blockRecomputes: projectorStats(p).blockRecomputes(),
    forestVisits: projectorStats(p).forestVisits(), forestRecomputes: projectorStats(p).forestRecomputes(), asked,
  };
};

for (const [name, edit] of Object.entries(STRUCTURAL_EDITS)) {
  test(`${name}: no fallback, no chunk walk, and the same chunk reads, block rebuilds and forest work at every size`, () => {
    const passes = SIZES.map((n) => structuralPass(n, edit));
    for (const [i, pass] of passes.entries()) {
      expect(pass.reasons, `n=${SIZES[i]}`).toEqual([]);
      expect(pass.yielded, `n=${SIZES[i]}: chunks yielded by the whole-document walk`).toBe(0);
    }
    expect(passes[0]!.blockDelta, "fixture check: the edit adds, removes or keeps a block as named").toBe(name === "enter" ? 1 : name === "join" ? -1 : 0);
    const same = (label: string, of: (p: (typeof passes)[number]) => number): void => {
      expect(new Set(passes.map(of)).size, `${label} ${passes.map(of).join(",")}`).toBe(1);
    };
    same("chunk-content reads", (p) => p.reads);
    same("blocks rebuilt", (p) => p.blockRecomputes);
    same("forest nodes visited", (p) => p.forestVisits);
    same("corrected parents resolved", (p) => p.forestRecomputes);
    same("containment asks", (p) => p.asked);
  });
}

// A mark on one block's marker (turnInto, indent) dirties that marker's chunk, found through last
// pass's provenance; it used to place itself among every chunk of the store. Enter that takes the
// next block as its child is a splice and an indent in one transaction.
const MARKER_MARK_EDITS = {
  turnInto: (d: Doc, mid: number) => apply(d, tx(meta, turnInto(d, d.store.positionIdAt(agedRecordBlockOffset(mid) - 1), "heading", pid("ti", 1_000_000_000)))),
  "enter taking the next block": (d: Doc, mid: number) => {
    const E = pid("enter", 1_000_000_000);
    const next = d.store.positionIdAt(agedRecordBlockOffset(mid + 1) - 1);
    const split = spliceAt(d, agedRecordBlockOffset(mid) + 10, 0, [marker(E, "list-item")]);
    const after = apply(d, tx(meta, split));
    return apply(d, tx(meta, split, indent(after, next, E, pid("in", 1_000_000_000))));
  },
} as const;

for (const [name, edit] of Object.entries(MARKER_MARK_EDITS)) {
  test(`${name}: no chunk walk, and the same chunk reads and block rebuilds at every size`, () => {
    const passes = SIZES.map((n) => structuralPass(n, edit));
    for (const [i, pass] of passes.entries()) {
      expect(pass.reasons, `n=${SIZES[i]}`).toEqual([]);
      expect(pass.yielded, `n=${SIZES[i]}: chunks yielded by the whole-document walk`).toBe(0);
    }
    expect(new Set(passes.map((p) => p.reads)).size, `chunk-content reads ${passes.map((p) => p.reads).join(",")}`).toBe(1);
    expect(new Set(passes.map((p) => p.blockRecomputes)).size, `blocks rebuilt ${passes.map((p) => p.blockRecomputes).join(",")}`).toBe(1);
    expect(new Set(passes.map((p) => p.forestVisits)).size, `forest nodes visited ${passes.map((p) => p.forestVisits).join(",")}`).toBe(1);
  });
}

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
    expect(projectorStats(p).lastStructureDirty()).toBe(false);
    expect(asked, `n=${n}`).toBe(0);
  }
});

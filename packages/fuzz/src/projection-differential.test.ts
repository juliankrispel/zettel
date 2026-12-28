// The Task 6 gate: `projector()` (per-chunk memoized) must be bit-identical to
// `project(doc)` (the pure oracle) after EVERY op, on a real multi-chunk SumTree
// doc. Unlike differential.test.ts (splice-only — never touches the mark index /
// mark-delta / attrs path), this corpus interleaves mark ops (addMark, removeMark,
// turnInto, indent) with splices, so a stale-segment or missed-dirty-on-mark-change
// bug in the memo cache is actually exercised. See
// packages/fuzz/src/regressions/README.md.
import { test, expect } from "vitest";
import fc from "fast-check";
import {
  arrayStore, sumTree, pid, text, marker, spliceAt, turnInto, indent, revive,
  positionCount, applyOp, offsetOf, serializePositionId,
  type Doc, type MarkerRun, type Op, type PositionId, type Run,
} from "@zettel/model";
import type { ChildNode, Decoration, ProjTree } from "@zettel/projection";
import { placesOf } from "@zettel/projection/internal";
import { addMark, project, projector, removeMark } from "@zettel/test-islands/bound";
import { fallbackCollector } from "@zettel/model/testing";
import { debugSetFallbackSinkForTest, projectorStats } from "@zettel/projection/testing";
import { corrections } from "./repairs.js";
import { makeDoc, specToOp, stableStringify, type SpliceSpec, type StoreFactory } from "./conformance.js";

// One step in the corpus: either a plain splice (reuses conformance.ts's SpliceSpec
// + specToOp) or a mark-shaped op (addMark / removeMark / turnInto / indent).
// Offsets/indices are raw (unclamped) integers, resolved against the CURRENT doc
// state at apply time — same "meaningful however long the doc has grown/shrunk"
// design as conformance.ts's SpliceSpec.
type OpSpec =
  | ({ readonly kind: "splice" } & SpliceSpec)
  | { readonly kind: "addMark"; readonly from: number; readonly span: number; readonly type: string }
  | { readonly kind: "removeMark"; readonly from: number; readonly span: number; readonly type: string }
  | { readonly kind: "turnInto"; readonly markerIdx: number; readonly blockType: string }
  | { readonly kind: "indent"; readonly markerIdx: number; readonly parentIdx: number }
  // Enter: a block marker spliced in at `at`. `parent` 0 puts it at the top level, 1 makes it a
  // sibling of the block it lands in (that block's raw parent), 2 makes it that block's child.
  | { readonly kind: "enter"; readonly at: number; readonly blockType: string; readonly parent: 0 | 1 | 2 }
  // Join: exactly one live marker deleted, so its text runs on into the block before it.
  | { readonly kind: "join"; readonly markerIdx: number }
  // The first and last tombstone revived together: far apart, they decline sumTree's fast paths,
  // and its rebuild-first repack can retire chunk ids.
  | { readonly kind: "scatterRevive" }
  // Many roots in one pass: k blocks (a marker of each type with no parent and one character)
  // spliced in at `at`, so all of them enter the root list; and the range from one live marker up
  // to the `count`-th marker after it cut, so all of those leave it, tied at one collapse point.
  | { readonly kind: "paste"; readonly at: number; readonly types: readonly ("paragraph" | "list-item")[] }
  | { readonly kind: "cut"; readonly markerIdx: number; readonly count: number };

const isLiveMarker = (r: Run): r is MarkerRun => r.kind === "marker" && !r.deleted;
const mod = (n: number, m: number): number => ((n % m) + m) % m; // always in [0, m)

// Interpret an OpSpec against `planDoc` (an independent ArrayStore-backed doc
// advanced in lockstep, mirroring conformance.ts's specToOp seam) into a concrete
// Op — the SAME concrete op is then applied to both the sumTree/arrayStore doc
// under test and the projector, so op generation never depends on either backend.
const specToConcreteOp = (planDoc: Doc, spec: OpSpec, opIndex: number): Op => {
  if (spec.kind === "splice") return specToOp(planDoc, spec, opIndex);

  const n = positionCount(planDoc);
  if (spec.kind === "scatterRevive") {
    const dead = [...planDoc.store.runs()].filter((r) => r.deleted === true).map((r) => (r.kind === "text" ? r.startId : r.id));
    if (dead.length === 0) return spliceAt(planDoc, 0, 0, undefined); // nothing to revive: a no-op splice
    return revive(planDoc, dead.length === 1 ? [dead[0]!] : [dead[0]!, dead.at(-1)!], pid(`rev${opIndex}`, 0));
  }
  if (spec.kind === "enter") {
    const at = mod(spec.at, n + 1);
    const host = planDoc.store.blockAt(at);
    const hostRun = host === null ? undefined : planDoc.store.runsFrom(host)[Symbol.iterator]().next().value;
    const parent = spec.parent === 0 || host === null ? undefined
      : spec.parent === 2 ? host
      : hostRun?.kind === "marker" ? hostRun.parent : undefined;
    return spliceAt(planDoc, at, 0, [marker(pid(`op${opIndex}`, 1_000_000 + opIndex * 1_000), spec.blockType, undefined, parent)]);
  }
  if (spec.kind === "paste") {
    const c = 1_000_000 + opIndex * 1_000;
    return spliceAt(planDoc, mod(spec.at, n + 1), 0, spec.types.flatMap((t, j) => [marker(pid(`op${opIndex}`, c + 2 * j), t), text(pid(`op${opIndex}`, c + 2 * j + 1), "p")]));
  }
  const markId = pid(`op${opIndex}`, 0); // unique per step: one mark op per spec

  if (spec.kind === "addMark" || spec.kind === "removeMark") {
    const lo = n === 0 ? 0 : mod(spec.from, n + 1);
    const hi = Math.max(lo, Math.min(n, lo + spec.span));
    return spec.kind === "addMark"
      ? addMark(planDoc, lo, hi, spec.type, markId, spec.type === "link" ? "u" : true)
      : removeMark(planDoc, lo, hi, spec.type, markId);
  }

  // turnInto / indent need a live marker id to target — if none exists yet, degrade
  // to inserting one (a splice), which itself exercises the splice path and seeds
  // markers for later steps.
  const markerIds: PositionId[] = [...planDoc.store.runs()].filter(isLiveMarker).map((r) => r.id);
  if (markerIds.length === 0) return spliceAt(planDoc, 0, 0, [marker(pid(`op${opIndex}`, 1_000_000 + opIndex * 1_000), "paragraph")]); // ranks with specToOp's inserts
  const mid = markerIds[mod(spec.markerIdx, markerIds.length)]!;
  if (spec.kind === "join") return spliceAt(planDoc, offsetOf(planDoc, mid)!, 1, undefined, undefined, undefined, pid(`del${opIndex}`, 0));
  if (spec.kind === "cut") {
    const from = offsetOf(planDoc, mid)!;
    const end = markerIds[mod(spec.markerIdx, markerIds.length) + spec.count];
    return spliceAt(planDoc, from, (end === undefined ? n : offsetOf(planDoc, end)!) - from, undefined, undefined, undefined, pid(`del${opIndex}`, 0));
  }
  if (spec.kind === "turnInto") return turnInto(planDoc, mid, spec.blockType, markId);
  const parent = spec.parentIdx < 0 ? "root" : markerIds[mod(spec.parentIdx, markerIds.length)]!;
  return indent(planDoc, mid, parent, markId);
};

const arbOpSpec = (maxOffset: number, maxSpan: number, maxDel: number, maxIns: number): fc.Arbitrary<OpSpec> =>
  fc.oneof(
    fc.record({
      kind: fc.constant("splice" as const),
      at: fc.integer({ min: 0, max: maxOffset }),
      del: fc.integer({ min: 0, max: maxDel }),
      insText: fc.stringMatching(new RegExp(`^[A-Z]{0,${maxIns}}$`)),
      reviveCount: fc.nat({ max: 3 }), // Task 6: interleave revives so the projector's revive-dirtying is exercised
    }),
    fc.record({
      kind: fc.constant("addMark" as const),
      from: fc.integer({ min: 0, max: maxOffset }),
      span: fc.integer({ min: 0, max: maxSpan }),
      type: fc.constantFrom("bold", "link", "italic"),
    }),
    fc.record({
      kind: fc.constant("removeMark" as const),
      from: fc.integer({ min: 0, max: maxOffset }),
      span: fc.integer({ min: 0, max: maxSpan }),
      type: fc.constantFrom("bold", "link", "italic"),
    }),
    fc.record({
      kind: fc.constant("turnInto" as const),
      markerIdx: fc.integer({ min: 0, max: 8 }),
      blockType: fc.constantFrom("paragraph", "heading", "list-item"),
    }),
    fc.record({
      kind: fc.constant("indent" as const),
      markerIdx: fc.integer({ min: 0, max: 8 }),
      parentIdx: fc.integer({ min: -1, max: 8 }),
    }),
    fc.record({
      kind: fc.constant("enter" as const),
      at: fc.integer({ min: 0, max: maxOffset }),
      blockType: fc.constantFrom("paragraph", "list-item", "list"),
      parent: fc.constantFrom(0 as const, 1 as const, 2 as const),
    }),
    fc.record({
      kind: fc.constant("join" as const),
      markerIdx: fc.integer({ min: 0, max: 64 }),
    }),
    fc.record({ kind: fc.constant("scatterRevive" as const) }),
    fc.record({
      kind: fc.constant("paste" as const),
      at: fc.integer({ min: 0, max: maxOffset }),
      types: fc.array(fc.constantFrom("paragraph" as const, "list-item" as const), { minLength: 2, maxLength: 6 }),
    }),
    fc.record({
      kind: fc.constant("cut" as const),
      markerIdx: fc.integer({ min: 0, max: 64 }),
      count: fc.integer({ min: 2, max: 6 }),
    }),
  );

// Small base: alternating paragraph markers and short text runs, ids from peer
// "base" (mirrors differential.test.ts's arbBaseRuns).
const arbBaseRuns: fc.Arbitrary<Run[]> = fc
  .array(fc.record({ isMarker: fc.boolean(), s: fc.stringMatching(/^[a-z]{0,4}$/) }), { minLength: 0, maxLength: 8 })
  .map((parts) => {
    const runs: Run[] = [];
    let c = 0;
    for (const p of parts) {
      if (p.isMarker) runs.push(marker(pid("base", c++), "paragraph"));
      else if (p.s.length) { runs.push(text(pid("base", c), p.s)); c += p.s.length; }
    }
    return runs;
  });
const arbSpecs = fc.array(arbOpSpec(40, 20, 5, 4), { minLength: 0, maxLength: 20 });

// Large base — long text runs with markers scattered through — forces SumTree's
// LEAF_TARGET=64 to build multi-leaf, FANOUT-grouped trees, so marks that resolve
// across a chunk seam (the whole point) are actually reached (mirrors
// differential.test.ts's arbBigBaseRuns).
const arbBigBaseRuns: fc.Arbitrary<Run[]> = fc
  .array(fc.record({ isMarker: fc.boolean(), s: fc.stringMatching(/^[a-z]{20,120}$/) }), { minLength: 16, maxLength: 40 })
  .map((parts) => {
    const runs: Run[] = [];
    let c = 0;
    for (const p of parts) {
      if (p.isMarker) runs.push(marker(pid("base", c++), "paragraph"));
      else { runs.push(text(pid("base", c), p.s)); c += p.s.length; }
    }
    return runs;
  });
const arbBigSpecs = fc.array(arbOpSpec(5000, 500, 12, 8), { minLength: 0, maxLength: 20 });

// Drive ONE projector() across the whole sequence (never rebuilt) against a fresh
// `d` advanced in lockstep on `storeFactory`, asserting bit-identity after every op.
// `hits`, when given, counts the passes that took no projector fallback while the block sequence
// or the chunk set changed shape: a block came or went (`blocks`), the store retired a chunk id
// (`removed`), or it minted one (`split`). Those are the passes the structural-incremental path
// exists for, so a count of zero means the corpus never reached it.
type Hits = { blocks: number; removed: number; split: number };
// `placesOf` must say, for every block drawn in the tree the projector returned last, exactly what
// a walk of that tree says: the block it is drawn inside (none at the top level and inside a
// shadow) and the blocks drawn inside it. It says nothing of an id the tree does not draw (a
// tombstoned marker, a text atom), and nothing of any earlier tree.
const checkPlaces = (p: ReturnType<typeof projector>, tree: ProjTree, d: Doc, earlier: ProjTree | undefined): void => {
  const places = placesOf(p, tree);
  expect(places, "placesOf answers for the tree the projector returned last").toBeDefined();
  if (earlier !== undefined && earlier !== tree) expect(placesOf(p, earlier), "placesOf answers nothing for an earlier tree").toBeUndefined();
  const drawn = new Set<string>();
  const visit = (nodes: readonly ChildNode[], parent: PositionId | undefined): void => {
    for (const n of nodes) {
      if (n.kind === "block") {
        drawn.add(serializePositionId(n.id));
        expect(places!(n.id), `place of ${serializePositionId(n.id)}`).toEqual({ parent, children: n.children.map((c) => c.id) });
      }
      visit(n.children, n.kind === "block" ? n.id : parent);
    }
  };
  visit(tree.children, undefined);
  for (const r of d.store.runs()) {
    const id = r.kind === "text" ? r.startId : r.id;
    if (!drawn.has(serializePositionId(id))) expect(places!(id), `place of undrawn ${serializePositionId(id)}`).toBeUndefined();
  }
};

// A decoration over the first `span` positions, or none: the places of a decorated tree are its base's.
const decorationsFor = (d: Doc, i: number): readonly Decoration[] | undefined =>
  i % 3 === 0 ? undefined : [{ from: 0, to: Math.min(positionCount(d), 1 + (i % 7)), className: `d${i % 2}` }];

const runSequence = (storeFactory: StoreFactory, base: readonly Run[], specs: readonly OpSpec[], hits?: Hits): void => {
  const p = projector();
  let plan = makeDoc(base, arrayStore); // op-generation oracle, never under test
  let d = makeDoc(base, storeFactory);
  let last = p.project(d);
  expect(stableStringify(last)).toBe(stableStringify(project(d)));
  checkPlaces(p, last, d, undefined);
  specs.forEach((spec, i) => {
    const op = specToConcreteOp(plan, spec, i);
    plan = applyOp(plan, op);
    const blocksBefore = projectorStats(p).assembledBlocks().length;
    const idsBefore = new Set([...d.store.chunks()].map((c) => c.id));
    const storeBefore = d.store;
    d = applyOp(d, op);
    const reported = fallbackCollector();
    const restore = debugSetFallbackSinkForTest(reported.sink);
    let tree;
    try { tree = p.project(d); } finally { restore(); }
    expect(stableStringify(tree)).toBe(stableStringify(project(d)));
    checkPlaces(p, tree, d, last);
    last = tree;
    // The same document again, decorated: a new tree, whose places are the same blocks'.
    const decorations = decorationsFor(d, i);
    if (decorations !== undefined) {
      const decorated = p.project(d, decorations);
      checkPlaces(p, decorated, d, last);
      last = decorated;
    }
    if (hits && reported.all().length === 0) {
      if (projectorStats(p).assembledBlocks().length !== blocksBefore) hits.blocks++;
      // A mark op reuses the store object, whose deltas still describe the splice that made it.
      if (d.store !== storeBefore && d.store.removedChunks().length > 0) hits.removed++;
      if (d.store !== storeBefore && d.store.changedChunks().some((id) => !idsBefore.has(id))) hits.split++;
    }
  });
};

// Nested base: list, list-item and paragraph markers whose raw parents point at earlier markers
// (sometimes at a type that cannot hold them, so corrections and shadows are reached too).
const arbNestedBaseRuns: fc.Arbitrary<Run[]> = fc
  .array(fc.record({ type: fc.constantFrom("list", "list-item", "paragraph"), parent: fc.integer({ min: -1, max: 12 }), s: fc.stringMatching(/^[a-z]{0,40}$/) }), { minLength: 1, maxLength: 24 })
  .map((parts) => {
    const runs: Run[] = [];
    const ids: PositionId[] = [];
    let c = 0;
    for (const p of parts) {
      const id = pid("base", c++);
      const parent = p.parent < 0 || p.parent >= ids.length ? undefined : ids[p.parent];
      runs.push(marker(id, p.type, undefined, parent));
      ids.push(id);
      if (p.s.length) { runs.push(text(pid("base", c), p.s)); c += p.s.length; }
    }
    return runs;
  });
const arbNestedSpecs = fc.array(arbOpSpec(800, 60, 6, 6), { minLength: 0, maxLength: 24 });

// Leaf-size base: every block is a marker and 63 characters, exactly SumTree's LEAF_TARGET of 64,
// so any insert splits a leaf and a repack can retire chunk ids; or a marker and 64 characters,
// which do not fit together, so every marker is alone in its chunk.
const arbLeafBaseRuns: fc.Arbitrary<Run[]> = fc.tuple(fc.integer({ min: 2, max: 30 }), fc.constantFrom(63, 64)).map(([n, len]) => alternatingBlocks(n, len));
const arbLeafSpecs = fc.array(arbOpSpec(2000, 200, 70, 12), { minLength: 1, maxLength: 20 });

test("incremental projector == fresh project after every op (sumTree, marks + splices interleaved)", () => {
  fc.assert(
    fc.property(arbBaseRuns, arbSpecs, (base, specs) => runSequence(sumTree, base, specs)),
    { numRuns: 300 },
  );
});

test("incremental projector == fresh project after every op (sumTree, deep multi-chunk trees, marks + splices)", () => {
  fc.assert(
    fc.property(arbBigBaseRuns, arbBigSpecs, (base, specs) => runSequence(sumTree, base, specs)),
    { numRuns: 120 },
  );
});

// Near-vacuous (arrayStore is always a single chunk, so the memo/eviction path is
// barely exercised), but a cheap sanity check that the single-chunk path is correct
// on its own before blaming the multi-chunk SumTree legs above.
test("incremental projector == fresh project after every op (arrayStore, sanity)", () => {
  fc.assert(
    fc.property(arbBaseRuns, arbSpecs, (base, specs) => runSequence(arrayStore, base, specs)),
    { numRuns: 300 },
  );
});

test("incremental projector == fresh project after every op (sumTree, nested lists, enter + join)", () => {
  fc.assert(
    fc.property(arbNestedBaseRuns, arbNestedSpecs, (base, specs) => runSequence(sumTree, base, specs)),
    { numRuns: 300 },
  );
});

test("incremental projector == fresh project after every op (sumTree, leaf-size blocks: splits and repacks)", () => {
  fc.assert(
    fc.property(arbLeafBaseRuns, arbLeafSpecs, (base, specs) => runSequence(sumTree, base, specs)),
    { numRuns: 200 },
  );
});

// The arms above prove the incremental path agrees with the oracle only on passes that reach it.
// This counts those passes, over fixed seeds, so the gate cannot go vacuous: each shape the
// structural-incremental path handles (a block added or removed, a chunk id retired, a chunk id
// minted by a leaf split) must have been projected at least 20 times without a fallback.
test("the differential reaches the structural-incremental path: block add/remove, chunk retire, leaf split", () => {
  const hits: Hits = { blocks: 0, removed: 0, split: 0 };
  fc.assert(fc.property(arbBaseRuns, arbSpecs, (base, specs) => runSequence(sumTree, base, specs, hits)), { numRuns: 300, seed: 20261210 });
  fc.assert(fc.property(arbBigBaseRuns, arbBigSpecs, (base, specs) => runSequence(sumTree, base, specs, hits)), { numRuns: 120, seed: 20261210 });
  fc.assert(fc.property(arbNestedBaseRuns, arbNestedSpecs, (base, specs) => runSequence(sumTree, base, specs, hits)), { numRuns: 300, seed: 20261210 });
  fc.assert(fc.property(arbLeafBaseRuns, arbLeafSpecs, (base, specs) => runSequence(sumTree, base, specs, hits)), { numRuns: 200, seed: 20261210 });
  expect(hits.blocks, `hits ${JSON.stringify(hits)}`).toBeGreaterThanOrEqual(20);
  expect(hits.removed, `hits ${JSON.stringify(hits)}`).toBeGreaterThanOrEqual(20);
  expect(hits.split, `hits ${JSON.stringify(hits)}`).toBeGreaterThanOrEqual(20);
});

// Proof the gate is genuine, not vacuously green: a "projector" that memoizes on
// store version alone (ignoring the mark delta) must diverge from
// fresh `project` after a mark-only op — a splice bumps a chunk's store version,
// but applyOp for a MarkChange only appends to doc.markOps, so a version-only
// cache never re-derives. Without this, "projector === project always" would be
// indistinguishable from a corpus that never actually reaches the mark path.
const brokenVersionOnlyProjector = () => {
  let cachedKey: string | null = null;
  let cachedResult: unknown = null;
  return {
    project: (doc: Doc): unknown => {
      const key = [...doc.store.chunks()].map((c) => `${c.id}:${c.version}`).join("|");
      if (key !== cachedKey) { cachedResult = project(doc); cachedKey = key; }
      return cachedResult;
    },
  };
};

test("the gate catches a deliberately broken projector (memoizes on store version only, ignores mark changes)", () => {
  const base = [marker(pid("b", 0), "paragraph"), text(pid("b", 1), "hello world")];
  let d: Doc = makeDoc(base, arrayStore);
  const broken = brokenVersionOnlyProjector();

  expect(stableStringify(broken.project(d))).toBe(stableStringify(project(d))); // first call: cache miss, correct

  d = applyOp(d, addMark(d, 0, 5, "bold", pid("a", 0), true)); // mark op: store version unchanged
  // The broken projector serves the STALE (pre-mark) tree — exactly the divergence
  // that runSequence's per-op `p.project(d) === project(d)` assertion would catch
  // if `broken` were substituted for the real `projector()`.
  expect(stableStringify(broken.project(d))).not.toBe(stableStringify(project(d)));
});

// A SECOND, strictly-more-broken mode: dirtying disabled entirely — reuse the FIRST
// pass's result forever, ignoring both version AND mark changes. Complements
// brokenVersionOnlyProjector above (which does respect version, just not
// mark changes): together they prove the gate catches a "never invalidate" cache as
// well as a "invalidate on version but not on mark changes" cache.
const brokenProjector = () => {
  let cached: unknown = null;
  return {
    project: (doc: Doc): unknown => {
      if (cached === null) cached = project(doc);
      return cached;
    },
  };
};

test("differential catches a broken projector (dirtying disabled)", () => {
  const bp = brokenProjector();
  let d: Doc = makeDoc([text(pid("b", 0), "abc")], arrayStore);
  bp.project(d);
  d = applyOp(d, spliceAt(d, 1, 0, [text(pid("a", 3), "Z")]));
  expect(stableStringify(bp.project(d))).not.toBe(stableStringify(project(d))); // stale -> diverges
});

// ── Identity, bounded dirty set, and named regressions (Task 7) ────────────────
//
// marker + fixed-width text, alternating: keeps `spliceRuns`' recompress from
// merging runs across block boundaries (a marker always breaks a text run's merge
// chain, since recompress only coalesces adjacent TEXT atoms — see ops.ts), so a
// delete's fallout stays localized to the chunks it actually touches instead of
// cascading through the whole doc. With textLen=30, each block is 31 full
// positions; SumTree's LEAF_TARGET=64 packs ~2 blocks (62 positions) per leaf.
const alternatingBlocks = (nBlocks: number, textLen: number): Run[] => {
  const runs: Run[] = [];
  let c = 0;
  for (let i = 0; i < nBlocks; i++) {
    runs.push(marker(pid("base", c), "paragraph"));
    c += 1;
    runs.push(text(pid("base", c), "x".repeat(textLen)));
    c += textLen;
  }
  return runs;
};

// { id, version, live-offset [lo, hi) } per chunk, computed the same way the
// projector's own loop does (cumulative live length in doc order) — used to prove
// fixtures genuinely span multiple chunks before asserting on them.
const chunkBounds = (d: Doc): { id: string; v: number; lo: number; hi: number }[] => {
  let lo = 0;
  const out: { id: string; v: number; lo: number; hi: number }[] = [];
  for (const c of d.store.chunks()) {
    const live = [...c.runs].reduce((n: number, r: Run) => n + (r.deleted ? 0 : r.kind === "text" ? r.text.length : 1), 0);
    out.push({ id: c.id, v: c.version, lo, hi: lo + live });
    lo += live;
  }
  return out;
};

test("identity: re-projecting an unchanged doc recomputes 0 chunks", () => {
  const p = projector();
  const d: Doc = makeDoc(alternatingBlocks(10, 30), sumTree); // 310 live positions, 5 chunks
  expect(positionCount(d)).toBeGreaterThan(200);
  expect(chunkBounds(d).length).toBeGreaterThan(1);

  p.project(d);
  p.project(d); // 0 changes -> 0 chunks recomputed
  expect(projectorStats(p).recomputes()).toBe(0);
});

test("single splice dirties <= 3 chunks (chunk-id stability, ADR 007)", () => {
  const p = projector();
  let d: Doc = makeDoc(alternatingBlocks(65, 30), sumTree); // ~2015 live positions, many leaves
  expect(positionCount(d)).toBeGreaterThan(1900);
  expect(chunkBounds(d).length).toBeGreaterThan(10);

  p.project(d);
  d = applyOp(d, spliceAt(d, 900, 0, [text(pid("ins", 1_000_000), "X")]));
  p.project(d);
  expect(projectorStats(p).recomputes()).toBeLessThanOrEqual(3);
});

// ── End-to-end keystroke locality (Piece 1) — RED first ────────────────────────
//
// The mid-doc single-splice test above passes today because SumTree's rebuild-first
// chunking (`chunkRuns`' greedy bin-packing, reset per leaf) happens to RESYNC after
// only 1-2 leaves for a block size that doesn't tightly fill LEAF_TARGET (=64):
// a front insert perturbs the packing phase briefly, but the greedy pack falls back
// into the same periodic grouping a couple of leaves later, so most of the document
// keeps its old chunk *content* at the same array index and no version bump fires.
// (Verified empirically: alternatingBlocks(220, 20) — block length 21 — dirties only
// 2/74 chunks on an insert@0; NOT a useful RED reproduction here.)
//
// The genuinely adversarial shape is a block size that packs EXACTLY to
// LEAF_TARGET (63-char text + 1-char marker = 64 = LEAF_TARGET): every leaf is
// completely full, so inserting even one character at the front forces leaf 0 to
// SPLIT into two leaves. That inserts a new leaf into the `leaves` array, shifting
// every subsequent leaf's ARRAY INDEX by one — and SumTree's leaf identity is
// positional (`buildTree`'s `prevLeaves?.[i]` reuse, see sumtree.ts), so from that
// point on every leaf is compared against the WRONG previous leaf and re-versions.
// This is the "positional matching cascades all chunks" failure mode the design
// spec's Piece 1 names (see design spec, Finding 1): it must FAIL against today's
// rebuild-first store and pass ONLY once leaf identity becomes structural (path-copy
// touches just the edited leaf's path, sharing every untouched sibling BY REFERENCE,
// so untouched leaves keep both id and version regardless of a sibling's split).
// `test.fails` marked this as an intentionally-red acceptance gate while SumTree was
// still rebuild-first/positionally-matched. Task 3 (path-copy leaf split with
// stable ids — left keeps id, right fresh, untouched siblings shared by reference)
// makes it pass for real, so the marker is removed here and this assertion (kept
// EXACT, unmodified) is now a permanent green gate for structural leaf identity.
test("insert@0 dirties <= 3 chunks (structural leaf identity, Task 3 split)", () => {
  const p = projector();
  let d = makeDoc(alternatingBlocks(220, 63), sumTree); // >2000 positions, many leaves, each block == LEAF_TARGET
  p.project(d);
  d = applyOp(d, spliceAt(d, 0, 0, [text(pid("z", 0), "Z")]));
  p.project(d);
  expect(projectorStats(p).recomputes()).toBeLessThanOrEqual(3); // structural identity: split leaf + new leaf only
});

// ── Task 4: bounded-dirty FUZZ PROPERTY — the milestone's real gate ────────────
//
// The differential harness (differential.test.ts) only checks OBSERVABLE
// behavior (materialize/offsetOf/positionIdAt/blockAt/project) — it is, BY
// DESIGN, grouping- and identity-insensitive, so it can never catch a
// regression back to positional/rebuild-first chunk matching: a correct-but-
// global rebuild is indistinguishable from a local path-copy to that harness,
// since it never looks at chunk ids/versions. The hand-built unit tests above
// pin specific shapes (front insert, mid-doc insert); this property instead
// fuzzes BOTH the offset and the edit size over a real multi-chunk doc and
// asserts the path-copy fast paths (single-leaf `tryFastSplice` + Task 4's
// `tryFastRangeDelete`) keep `recomputes()` — the count of chunks whose
// id/version changed since the last `project()` call, see projector.ts's
// `dirty` set — bounded, regardless of WHERE the edit lands. This is the gate
// the brief calls out explicitly: without it, the whole milestone's "bounded
// dirty set" value is asserted only by inspection, never actually verified.
//
// Bound = 8, derived empirically (not guessed): an offline sweep of 8000
// random (at, del, insLen) triples over this exact fixture — del in [0,200],
// insLen in [0,150] — never exceeded 8, and the maximum recurred repeatedly
// near the top of that range (e.g. del=194-198, insLen=139-150; also
// del=198/insLen=150 exactly). The fan-out that produces it: LEAF_TARGET=64
// packs ~1 block (marker+63 chars) per leaf on this fixture, so a ~350-atom
// single-region edit's DELETE side can span several range leaves (each
// independently re-tombstoned in place, no merge — tryFastRangeDelete), and
// its INSERT side can push the ONE leaf that actually receives the content
// well past LEAF_TARGET, needing splitBalanced's ceil(len/target) pieces
// (several, for content this large) instead of a plain 2-way split. These two
// contributions don't simply add (the split pieces REPLACE the one content
// leaf's single chunk-count contribution, they don't add to the range-leaf
// count), which is exactly why 8 had to be measured rather than derived by
// hand-waving arithmetic. This test is the permanent regression gate for that
// number: a reversion to rebuild-first (or any bug that widens the
// replaced-leaf set beyond what the edit actually touches) makes
// `recomputes()` jump toward a large fraction of the doc's ~220 chunks, and
// this test goes red immediately — do NOT raise the bound to silence a
// failure without first confirming (as here) it's the genuine path-copy
// fan-out and not a locality regression.
// THE SLOWEST TEST IN THE REPO (~14.4s idle), and deliberately so (M2 Task 3): each of the
// 300 fc.assert iterations below calls `makeDoc(base, sumTree)` FRESH over this fixture's
// ~14080 atoms — 300 full `idIndex` builds, not 300 incremental edits. Since Task 3 wired
// `idIndex` to a persistent HAMT (id-hamt.ts), each fresh build now path-copies+freezes a
// node per `.set` instead of a native `Map.set`, which is a real, expected constant-factor
// cost for bulk construction (the incremental EDIT path this property also exercises once
// per iteration stays cheap — see sumtree.ts's `indexLeavesIncremental`). The <= 8 bound
// itself is completely unaffected; only wall-clock time grew.
//
// It used to carry a local `}, 30000)`, which was NOT enough: under full-suite CPU
// contention this test still blew past 30s and timed out. The timeout now lives once, in
// vitest.config.ts — do not reintroduce a local one here; anything tighter than the root
// default just recreates that flake.
test("bounded-dirty PROPERTY: a single-region edit anywhere in the doc dirties <= 8 chunks", () => {
  const base = alternatingBlocks(220, 63); // ~14080 live positions, ~220 leaves, each block == LEAF_TARGET
  const n = positionCount(makeDoc(base, sumTree));
  fc.assert(
    fc.property(
      fc.integer({ min: 0, max: n }), // covers every offset, incl. 0 (front) and n (end)
      fc.integer({ min: 0, max: 200 }),
      fc.integer({ min: 0, max: 150 }),
      (at, del, insLen) => {
        const p = projector();
        let d: Doc = makeDoc(base, sumTree);
        p.project(d);
        const clampedDel = Math.min(del, n - at);
        const content = insLen > 0 ? [text(pid("ins", 1_000_000), "Y".repeat(insLen))] : undefined;
        d = applyOp(d, spliceAt(d, at, clampedDel, content, undefined, undefined, pid("del", 0)));
        p.project(d);
        expect(projectorStats(p).recomputes()).toBeLessThanOrEqual(8);
      },
    ),
    { numRuns: 300, examples: [[2874, 199, 129]] },
  );
});

// Front-edit and end-edit are the two positions most likely to hit a special-
// cased off-by-one (no prev leaf / no next leaf in tryFastSplice's window, or
// no prev/next range in tryFastRangeDelete) — pinned explicitly, across the
// same del/insLen range the property above uses, so these specific boundary
// shapes are ALWAYS exercised on every run, not just probabilistically.
test("bounded-dirty: front-edit (at=0) and end-edit (at=doc end) stay <= 8 chunks", () => {
  const base = alternatingBlocks(220, 63);
  const sizes: readonly [number, number][] = [[0, 0], [1, 0], [0, 1], [20, 10], [200, 150]]; // [del, insLen]
  for (const edge of ["front", "end"] as const) {
    for (const [del, insLen] of sizes) {
      const p = projector();
      let d: Doc = makeDoc(base, sumTree);
      p.project(d);
      const n = positionCount(d);
      const at = edge === "front" ? 0 : Math.max(0, n - del);
      const content = insLen > 0 ? [text(pid("ins", 1_000_000), "Y".repeat(insLen))] : undefined;
      d = applyOp(d, spliceAt(d, at, del, content, undefined, undefined, pid("del", 0)));
      p.project(d);
      expect(projectorStats(p).recomputes()).toBeLessThanOrEqual(8);
    }
  }
});

// ── Task 10: block-incremental assembly — block-level identity + bounded-dirty ─
//
// Mirrors the chunk-level identity/bounded-dirty tests above, one layer up:
// `assembleForest`'s old full rebuild touched every block every call (O(blocks));
// the block cache (Mechanism 3) must instead touch 0 blocks when nothing changed,
// and only the FEW blocks a single edit's dirty chunks actually overlap — never
// the whole document. `blockRecomputes()` is the Task 10 accessor (added
// alongside `recomputes()`, same "count of units re-derived on the last
// project() call" shape, one level up: blocks instead of chunks).
test("identity: re-projecting an unchanged doc recomputes 0 blocks", () => {
  const p = projector();
  const d: Doc = makeDoc(alternatingBlocks(10, 30), sumTree); // 310 live positions, 5 chunks, 10 blocks
  expect(positionCount(d)).toBeGreaterThan(200);
  expect(chunkBounds(d).length).toBeGreaterThan(1);

  p.project(d);
  p.project(d); // 0 changes -> 0 blocks re-assembled
  expect(projectorStats(p).blockRecomputes()).toBe(0);
});

test("single splice re-assembles <= 6 blocks, not the whole document (block-incremental assembly, Task 10)", () => {
  const p = projector();
  let d: Doc = makeDoc(alternatingBlocks(65, 30), sumTree); // ~2015 live positions, 65 blocks, many leaves
  expect(positionCount(d)).toBeGreaterThan(1900);
  expect(chunkBounds(d).length).toBeGreaterThan(10);

  p.project(d);
  d = applyOp(d, spliceAt(d, 900, 0, [text(pid("ins", 1_000_000), "X")]));
  p.project(d);
  // Chunk-id stability bounds this edit to <=3 dirty chunks, and SumTree's
  // LEAF_TARGET=64 packs ~2 of these 31-position blocks per chunk — so <=3 dirty
  // chunks can touch at most ~6 blocks. 65 blocks total: a full-forest-rebuild
  // regression (touching all 65) would blow this bound immediately.
  expect(projectorStats(p).blockRecomputes()).toBeLessThanOrEqual(6);
  expect(projectorStats(p).blockRecomputes()).toBeGreaterThan(0); // sanity: the edit DID touch something
});

// NOTE on these two regressions: the brief's original framing asked for an EXISTING
// mark's END anchor to collapse — via a LATER delete — into an earlier,
// version-untouched chunk. That specific shape turned out to be unreachable in this
// SumTree: any anchor resolution (live OR tombstone-collapsed) for a position
// physically homed at-or-after chunk index k is bounded below by the cumulative
// live length of every chunk strictly before k (a monotonic prefix-sum invariant).
// Confirmed three ways during investigation: (1) analytically — the collapse-point
// formula in sumtree.ts's offsetOf is `live start of own chunk + acc`, and that start
// already includes every earlier chunk's full live contribution; (2) empirically — a
// maximal single-splice deletion (annihilating everything between an earlier chunk
// B and a dead end-ref) floors the collapse point EXACTLY at B's own boundary, never
// past it; (3) an exhaustive ~15,000-trial random search (varying base docs, mark
// placement, and up to 8 chained delete-only splices) that directly compared
// PER-POSITION rendered attrs (not just chunk versions) before/after and found ZERO
// cases of a version-unchanged chunk's rendering differing. Full derivation in
// task-7-report.md.
//
// The regressions below instead exercise the ACHIEVABLE, and equally real, form of
// the same hazard: a mark ADDED (not moved) to a doc that already has tombstones
// from a prior delete, so its resolved boundary crosses several real chunk seams —
// including chunks the delete fully annihilated — while every chunk it crosses
// (other than the ones the delete itself touched) keeps its EXACT prior version.
// This is precisely the case a version-only cache cannot detect: applyOp for a mark
// op only ever appends to doc.markOps, never touching doc.store, so NO chunk's
// version changes and a version-keyed cache's key is unchanged — brokenVersionOnlyProjector
// is used below as the RED proof for both.

test("regression: a mark added across tombstoned/unedited chunks (version-unchanged) is caught by delta-dirtying", () => {
  // 12 alternating marker+30-char-text blocks -> 6 sumTree chunks:
  // c0[0,63) c1[63,125) c2[125,187) c3[187,249) c4[249,311) c5[311,372).
  let d: Doc = makeDoc(alternatingBlocks(12, 30), sumTree);
  const initial = chunkBounds(d);
  expect(initial.length).toBeGreaterThan(2);

  // Annihilate c1 and c2 entirely (live positions [63,187)) — a real tombstone-
  // producing delete. Per chunk-id stability, c1/c2 survive as zero-width
  // (but still present) chunks, and c3/c4/c5 shift their live windows left by 124
  // WITHOUT their own version bumping (their own runs are untouched).
  d = applyOp(d, spliceAt(d, 63, 187 - 63, undefined, undefined, undefined, pid("del", 0)));
  const afterDelete = chunkBounds(d);
  expect(afterDelete.length).toBeGreaterThan(2); // still genuinely multi-chunk
  expect(afterDelete.filter((c) => c.lo === c.hi).length).toBeGreaterThanOrEqual(2); // c1, c2 collapsed to zero-width, still present

  const p = projector();
  const bp = brokenVersionOnlyProjector();
  expect(stableStringify(p.project(d))).toBe(stableStringify(project(d))); // baseline, primes both caches
  expect(stableStringify(bp.project(d))).toBe(stableStringify(project(d)));

  // Bold mark whose end is deep in the LAST chunk — crossing every seam in between,
  // including the two annihilated (tombstone-only) chunks.
  const layout = chunkBounds(d);
  const D = layout[layout.length - 1]!;
  const lo = 5, hi = D.hi - 5;
  const startChunk = layout.find((c) => lo >= c.lo && lo < c.hi)!;
  console.log(
    "tombstone-collapse fixture: chunks=", layout.map((c) => `${c.id}[${c.lo},${c.hi})v${c.v}`).join(" "),
    `mark=[${lo},${hi}) start-chunk=${startChunk.id} end-chunk=${D.id}`,
  );
  expect(startChunk.id).not.toBe(D.id); // genuinely crosses: start and end are in DIFFERENT chunks

  const preVersions = new Map(layout.map((c) => [c.id, c.v]));
  d = applyOp(d, addMark(d, lo, hi, "bold", pid("m", 0), true));
  const postVersions = new Map(chunkBounds(d).map((c) => [c.id, c.v]));
  for (const [id, v] of preVersions) expect(postVersions.get(id)).toBe(v); // addMark bumps NO chunk's version

  expect(stableStringify(p.project(d))).toBe(stableStringify(project(d))); // GREEN: delta-dirtying catches the mark-add
  expect(stableStringify(bp.project(d))).not.toBe(stableStringify(project(d))); // RED: version-only cache never saw the mark
});

test("regression: a mark whose biased start anchor lands a neighbor across a shifted seam (version-unchanged chunks) is caught", () => {
  let d: Doc = makeDoc(alternatingBlocks(12, 30), sumTree);
  const before = chunkBounds(d);
  expect(before.length).toBeGreaterThan(2);

  // Delete c0's own LAST live character (offset 62, boundary-adjacent to the c0/c1
  // seam) — shifts the seam itself by exactly one position; c1 is not touched.
  d = applyOp(d, spliceAt(d, 62, 1, undefined, undefined, undefined, pid("del", 0)));
  const afterDelete = chunkBounds(d);
  expect(afterDelete[0]!.v).not.toBe(before[0]!.v); // c0 (directly edited) bumps
  expect(afterDelete[1]!.v).toBe(before[1]!.v); // c1 (the boundary neighbor) stays untouched

  const p = projector();
  const bp = brokenVersionOnlyProjector();
  expect(stableStringify(p.project(d))).toBe(stableStringify(project(d))); // baseline, primes both caches
  expect(stableStringify(bp.project(d))).toBe(stableStringify(project(d)));

  // Mark whose START anchor (bias "after") references the position immediately
  // before the freshly-shifted seam — anchorAt(doc, lo, "after") resolves to
  // positionIdAt(doc, lo - 1), landing exactly on c0's new last live character.
  const layout = chunkBounds(d);
  const seam = layout[0]!.hi; // exactly the new c0/c1 boundary
  const lo = seam, hi = layout[layout.length - 1]!.hi - 5;
  const startNeighborChunk = layout.find((c) => lo - 1 >= c.lo && lo - 1 < c.hi)!;
  const endChunk = layout.find((c) => hi >= c.lo && hi < c.hi)!;
  console.log(
    "bias-neighbor fixture: chunks=", layout.map((c) => `${c.id}[${c.lo},${c.hi})v${c.v}`).join(" "),
    `mark=[${lo},${hi}) start-neighbor-chunk=${startNeighborChunk.id} end-chunk=${endChunk.id}`,
  );
  expect(startNeighborChunk.id).not.toBe(endChunk.id); // genuinely spans a chunk boundary

  const preVersions = new Map(layout.map((c) => [c.id, c.v]));
  d = applyOp(d, addMark(d, lo, hi, "bold", pid("m2", 0), true));
  const postVersions = new Map(chunkBounds(d).map((c) => [c.id, c.v]));
  for (const [id, v] of preVersions) expect(postVersions.get(id)).toBe(v); // addMark bumps NO chunk's version

  expect(stableStringify(p.project(d))).toBe(stableStringify(project(d))); // GREEN
  expect(stableStringify(bp.project(d))).not.toBe(stableStringify(project(d))); // RED
});

// ── Cycle / orphan-chain forest regressions (Task 7's incremental valve) ───────
//
// `resolveParent` (packages/projection/src/corrections.ts) reparents
// a block to ROOT the instant its ancestor chain either revisits itself (cycle) or
// references a dead/unknown id (orphan). Design spec Finding 3: this reparenting is
// NOT bounded to "the dirty chunk's own blocks" — a single `indent` that closes a
// cycle, or orphans a block partway up a parent chain, can flatten blocks living in
// chunks that never changed at all (mark ops only ever append to `doc.markOps` —
// they never touch `doc.store`, exactly like the tombstone/bias regressions above).
// These two regressions pin that: today's projector does a full forest rebuild
// every call, so both trivially match fresh `project` — but they give Task 7's
// incremental valve (dirty-blocks + direct children, falling back to a full rebuild
// whenever that's not provably sound) a concrete acceptance gate to stay green
// against once it lands.

// Chunk index containing a live offset, via chunkBounds — used below to prove two
// markers genuinely live in DIFFERENT (and, after their indent ops, still
// version-unchanged) chunks, not just assumed from the fixture's block count.
const chunkIndexOf = (bounds: { id: string; v: number; lo: number; hi: number }[], offset: number): number =>
  bounds.findIndex((b) => offset >= b.lo && offset < b.hi);

test("regression: a cycle-forming indent (A->B, then B->A) on markers in unedited chunks matches fresh project", () => {
  const p = projector();
  let d: Doc = makeDoc(alternatingBlocks(12, 30), sumTree); // 6 chunks, several markers per chunk
  expect(stableStringify(p.project(d))).toBe(stableStringify(project(d)));

  const markerIds = [...d.store.runs()].filter(isLiveMarker).map((r) => r.id);
  expect(markerIds.length).toBeGreaterThanOrEqual(2);
  const A = markerIds[0]!, B = markerIds[markerIds.length - 1]!; // first and last marker

  const bounds = chunkBounds(d);
  const chunkA = chunkIndexOf(bounds, offsetOf(d, A)!), chunkB = chunkIndexOf(bounds, offsetOf(d, B)!);
  expect(chunkA).not.toBe(chunkB); // genuinely different chunks, not just different markers

  const preVersions = new Map(bounds.map((c) => [c.id, c.v]));
  d = applyOp(d, indent(d, A, B, pid("m", 0))); // A -> B
  expect(stableStringify(p.project(d))).toBe(stableStringify(project(d)));

  d = applyOp(d, indent(d, B, A, pid("m", 1))); // B -> A: closes the cycle
  const postVersions = new Map(chunkBounds(d).map((c) => [c.id, c.v]));
  for (const [id, v] of preVersions) expect(postVersions.get(id)).toBe(v); // both are pure mark ops — NO chunk's version changed

  // Fresh `project` reparents BOTH A and B to root (cycle detected walking each
  // one's own ancestor chain), even though neither marker's chunk — nor any other
  // chunk in the doc — was ever edited.
  expect(stableStringify(p.project(d))).toBe(stableStringify(project(d)));
});

// A chunk with no live content feeds no block, so reviving the marker it holds changes a chunk
// that last pass's block index says nothing about. The block that owned the text after it (here
// the implicit one before the first marker) must still be re-walked: the revived marker takes that
// text. Found by the deep differential arm (a scatter revive) on 2026-12-10.
test("regression: reviving a marker alone in its chunk takes the clean text after it", () => {
  const M = pid("b", 0);
  // A 64-position text run does not fit beside the marker, so the marker gets a leaf to itself.
  let d: Doc = makeDoc([marker(M, "paragraph"), text(pid("b", 1), "x".repeat(64)), marker(pid("b", 65), "paragraph"), text(pid("b", 66), "y".repeat(10))], sumTree);
  expect([...d.store.chunks()][0]!.runs, "fixture check: the marker is alone in its chunk").toEqual([marker(M, "paragraph")]);
  const p = projector();
  p.project(d);
  d = applyOp(d, spliceAt(d, 0, 1, undefined, undefined, undefined, pid("del", 0))); // its text joins the implicit block
  expect(stableStringify(p.project(d))).toBe(stableStringify(project(d)));
  d = applyOp(d, revive(d, [M], pid("rev", 0)));
  expect([...d.store.chunks()][0]!.liveLength, "fixture check: the revived chunk holds only the marker").toBe(1);
  expect(stableStringify(p.project(d))).toBe(stableStringify(project(d)));
});

// The dual: deleting a marker alone in its chunk leaves that chunk with no segment at all, and the
// text after it goes to the block before, whose piece lies outside the chunks that changed. Found
// by the typing bench's Backspace join (bench-typing-doc.ts at 2,000 blocks) on 2026-12-10.
test("regression: deleting a marker alone in its chunk gives the clean text after it to the block before", () => {
  const M = pid("b", 64);
  // The first block fills a leaf, and a 64-position text run does not fit beside the next marker.
  let d: Doc = makeDoc([
    marker(pid("b", 0), "paragraph"), text(pid("b", 1), "w".repeat(63)),
    marker(M, "paragraph"), text(pid("b", 65), "x".repeat(64)), marker(pid("b", 129), "paragraph"), text(pid("b", 130), "y".repeat(10)),
  ], sumTree);
  expect([...d.store.chunks()][1]!.runs, "fixture check: the marker is alone in its chunk").toEqual([marker(M, "paragraph")]);
  const p = projector();
  p.project(d);
  d = applyOp(d, spliceAt(d, 64, 1, undefined, undefined, undefined, pid("del", 0)));
  expect(stableStringify(p.project(d))).toBe(stableStringify(project(d)));
});

test("regression: an orphan-chain (A->B->ghost) matches fresh project", () => {
  const p = projector();
  let d: Doc = makeDoc(alternatingBlocks(12, 30), sumTree);
  expect(stableStringify(p.project(d))).toBe(stableStringify(project(d)));

  const markerIds = [...d.store.runs()].filter(isLiveMarker).map((r) => r.id);
  expect(markerIds.length).toBeGreaterThanOrEqual(2);
  const A = markerIds[0]!, B = markerIds[markerIds.length - 1]!;

  const bounds = chunkBounds(d);
  const chunkA = chunkIndexOf(bounds, offsetOf(d, A)!), chunkB = chunkIndexOf(bounds, offsetOf(d, B)!);
  expect(chunkA).not.toBe(chunkB);

  const preVersions = new Map(bounds.map((c) => [c.id, c.v]));
  d = applyOp(d, indent(d, A, B, pid("m", 2))); // A -> B (still valid)
  expect(stableStringify(p.project(d))).toBe(stableStringify(project(d)));

  d = applyOp(d, indent(d, B, pid("ghost", 999), pid("m", 3))); // B -> an id that never existed: orphans B
  const postVersions = new Map(chunkBounds(d).map((c) => [c.id, c.v]));
  for (const [id, v] of preVersions) expect(postVersions.get(id)).toBe(v); // pure mark ops — no chunk touched

  // B reparents to root (orphaned-parent). A's OWN corrected-parent value (B) never
  // changes, but A must still relocate WITH B's subtree to root in the assembled
  // tree — the chain-ripple this regression is named for.
  expect(stableStringify(p.project(d))).toBe(stableStringify(project(d)));
});

// Confirm the corpus itself is capable of reaching the cycle-closing case above —
// otherwise "the incremental projector matches fresh project on every op" would be
// vacuously true w.r.t. cycles if `arbOpSpec`'s `indent` never actually closed one.
// Fixed seed for determinism (this asserts something ABOUT the generator, not a
// property over it — one representative sample set is the point).
test("sanity: arbOpSpec generates cycle-closing indents over a fixed seed (non-vacuity for the cycle valve)", () => {
  const samples = fc.sample(fc.tuple(arbBaseRuns, arbSpecs), { seed: 20260719, numRuns: 300 });
  let cycleClosingSequences = 0;
  for (const [base, specs] of samples) {
    let plan = makeDoc(base, arrayStore);
    let sawCycle = false;
    for (let i = 0; i < specs.length; i++) {
      const spec = specs[i]!;
      const op = specToConcreteOp(plan, spec, i);
      plan = applyOp(plan, op);
      if (spec.kind === "indent" && corrections(plan).some((r) => r.reason === "cycle")) sawCycle = true;
    }
    if (sawCycle) cycleClosingSequences++;
  }
  console.log(`arbOpSpec: ${cycleClosingSequences}/${samples.length} sampled sequences close at least one cycle (seed 20260719)`);
  expect(cycleClosingSequences).toBeGreaterThan(0);
});

// ── Block-forest identity (Task 7's incremental forest assembly) ──────────────
//
// `forestRecomputes()` is Task 7's accessor: how many blocks had `resolveParent`
// invoked on the last `project()` call (0 on the fast path; the predicted-set size
// on the valve's local-patch path; every block on a full-rebuild fallback). A plain
// text edit contains no indent/turnInto mark op, so no block's blockType/parent can
// have changed — the fast path applies and `resolveParent` must not run at all.

test("identity: re-projecting an unchanged doc recomputes 0 forest entries", () => {
  const p = projector();
  const d: Doc = makeDoc(alternatingBlocks(10, 30), sumTree);
  p.project(d);
  p.project(d); // 0 changes -> 0 corrected parents re-derived
  expect(projectorStats(p).forestRecomputes()).toBe(0);
});

test("identity: a plain text edit (no indent/turnInto) recomputes 0 forest entries — fast path, no parent recompute", () => {
  const p = projector();
  let d: Doc = makeDoc(alternatingBlocks(65, 30), sumTree); // 65 blocks, many chunks
  p.project(d);
  d = applyOp(d, spliceAt(d, 900, 0, [text(pid("ins", 1_000_000), "X")])); // pure text insert
  expect(stableStringify(p.project(d))).toBe(stableStringify(project(d))); // still correct...
  expect(projectorStats(p).forestRecomputes()).toBe(0); // ...and the forest layer did ZERO resolveParent work
});

test("identity: an addMark/removeMark edit (not parent/blockType) recomputes 0 forest entries", () => {
  const p = projector();
  let d: Doc = makeDoc(alternatingBlocks(65, 30), sumTree);
  p.project(d);
  d = applyOp(d, addMark(d, 10, 400, "bold", pid("m", 0), true));
  expect(stableStringify(p.project(d))).toBe(stableStringify(project(d)));
  expect(projectorStats(p).forestRecomputes()).toBe(0); // bold isn't "parent"/"blockType" — no block's corrected parent can move
});

test("valve: a single non-cycle indent recomputes only the predicted set (target + its direct children), not the whole forest", () => {
  const p = projector();
  let d: Doc = makeDoc(alternatingBlocks(65, 30), sumTree); // 65 blocks
  p.project(d);

  const markerIds = [...d.store.runs()].filter(isLiveMarker).map((r) => r.id);
  const target = markerIds[0]!, parent = markerIds[1]!;
  d = applyOp(d, indent(d, target, parent, pid("m", 0)));
  expect(stableStringify(p.project(d))).toBe(stableStringify(project(d)));
  // Bounded: the target itself + (at most) its direct children — nowhere near all 65.
  expect(projectorStats(p).forestRecomputes()).toBeGreaterThan(0);
  expect(projectorStats(p).forestRecomputes()).toBeLessThan(65);
});

test("valve: a cycle-forming indent falls back to a full rebuild (forestRecomputes == block count) and still matches fresh project", () => {
  const p = projector();
  let d: Doc = makeDoc(alternatingBlocks(12, 30), sumTree);
  p.project(d);

  const markerIds = [...d.store.runs()].filter(isLiveMarker).map((r) => r.id);
  const A = markerIds[0]!, B = markerIds[markerIds.length - 1]!;
  d = applyOp(d, indent(d, A, B, pid("m", 0))); // A -> B
  p.project(d);
  d = applyOp(d, indent(d, B, A, pid("m", 1))); // B -> A: closes the cycle
  expect(stableStringify(p.project(d))).toBe(stableStringify(project(d)));
  expect(projectorStats(p).forestRecomputes()).toBe(markerIds.length); // fallback recomputed every block, not just the predicted set
});

// ── Cycle-BREAK regression (the incremental valve's blind spot) ───────────────
//
// The valve above only ever checks whether resolving the PREDICTED set (the
// changed/new blocks + their direct raw children) itself resolves with reason
// "cycle" — that catches cycle FORMATION. But when an op instead BREAKS an
// existing cycle (redirects a cycle member's raw parent so the loop opens), no
// block in that pass's predicted set resolves via "cycle" anymore (the cycle is
// gone), so the valve takes the local-patch path. Any block that sat OUTSIDE the
// predicted set but was cycle-promoted to root on a PRIOR pass (e.g. because its
// ancestor chain passed through the cyclic pair, per corrections.ts) keeps
// its stale cached corrected-parent (root) forever — it never gets a chance to
// re-attach, even though fresh `project` would nest it correctly again. Silent,
// permanent divergence from the pure oracle.
//
// Trigger: three blocks with valid containment — A (list-item), B (list), W
// (list-item). indent(W->B), indent(B->A), indent(A->B) forms a cycle between A
// and B; W's ancestor chain (W->B->A->B...) passes through it, so ALL THREE get
// cycle-promoted to root on that pass. Then indent(A->root) breaks the cycle: A
// and B resolve cleanly again, but W is never revisited by the valve's predicted
// set (W's raw parent is B, not A — the block whose raw info actually changed).
test("regression: an indent that BREAKS an existing cycle must full-rebuild — a block outside the predicted set can't be left stranded at a stale root", () => {
  const p = projector();
  const A = pid("blk", 0), B = pid("blk", 1), W = pid("blk", 2);
  let d: Doc = makeDoc(
    [
      marker(A, "list-item"),
      text(pid("t", 0), "aaaa"),
      marker(B, "list"),
      text(pid("t", 10), "bbbb"),
      marker(W, "list-item"),
      text(pid("t", 20), "wwww"),
    ],
    sumTree,
  );
  expect(stableStringify(p.project(d))).toBe(stableStringify(project(d)));

  d = applyOp(d, indent(d, W, B, pid("m", 0))); // W -> B (valid: list contains list-item)
  expect(stableStringify(p.project(d))).toBe(stableStringify(project(d)));

  d = applyOp(d, indent(d, B, A, pid("m", 1))); // B -> A (valid: list-item contains list)
  expect(stableStringify(p.project(d))).toBe(stableStringify(project(d)));

  d = applyOp(d, indent(d, A, B, pid("m", 2))); // A -> B: forms the cycle A<->B; W's chain passes through it
  expect(stableStringify(p.project(d))).toBe(stableStringify(project(d)));

  d = applyOp(d, indent(d, A, "root", pid("m", 3))); // A -> root: BREAKS the cycle
  // Fresh `project`: root -> A -> B -> W (A no longer cyclic, B nests under A again,
  // W nests under B again — none of them stay stranded at root).
  expect(stableStringify(p.project(d))).toBe(stableStringify(project(d)));
  // The break can't be proven local (the shrinking set of formerly-cycle-promoted
  // blocks is exactly the unbounded ripple the valve must guard against) — must
  // force a full rebuild: every block re-derived, not just {A, B}.
  expect(projectorStats(p).forestRecomputes()).toBe(3);
});

// ── Epoch-gap fallback (Piece D — changedChunks) ──────────────────────────────
//
// The projector's splice-dirty fast path trusts `store.changedChunks()` (the
// single-step delta) ONLY when the store it's handed is the immediate epoch
// successor of the one it last projected (`epoch === lastEpoch + 1`). When a
// version is SKIPPED — the caller applies two ops but projects only the first and
// the last — the delta on that later store describes the change from S1→S2, NOT
// the S0→S2 change the projector's cache needs, so trusting it would leave the
// chunks that changed in the SKIPPED S0→S1 step stale. This test proves the
// non-contiguous epoch (S2.epoch !== lastEpoch + 1) correctly routes to the
// O(chunks) version-diff fallback and stays bit-identical to a fresh project(S2).
test("epoch-gap: projecting a store two ops later (skipping one) falls back to the version diff and stays correct", () => {
  const p = projector();
  let d: Doc = makeDoc(alternatingBlocks(65, 30), sumTree); // many chunks
  const s0Epoch = d.store.epoch();
  p.project(d); // project S0 — establishes lastEpoch = S0.epoch

  // Op A → S1: edit early in the doc (a chunk the projector will NOT see change,
  // since we skip S1). Then op B → S2: edit elsewhere.
  d = applyOp(d, spliceAt(d, 5, 0, [text(pid("insA", 1_000_000), "AAA")])); // → S1 (NOT projected)
  d = applyOp(d, spliceAt(d, 900, 0, [text(pid("insB", 1_000_003), "BBB")])); // → S2
  const s2Epoch = d.store.epoch();

  // Precondition: the epoch genuinely jumped by 2, so the fast path's `=== lastEpoch+1`
  // guard is false and the fallback must fire (otherwise the S0→S1 chunk edit is missed).
  expect(s2Epoch).toBe(s0Epoch + 2);

  // Bit-identical to a fresh pure project of S2 — the skipped-step chunk edit is
  // caught by the version diff, not lost.
  expect(stableStringify(p.project(d))).toBe(stableStringify(project(d)));
});

// --- cross-lineage: the projector must key its fast path on LINEAGE IDENTITY, not
// epoch arithmetic. Two INDEPENDENT documents (separate sumTree lineages) share the
// same epoch counter (both one splice from base epoch 0), and their chunk ids collide
// (`buildTree` mints `c0,c1,…` from 0 for each). An epoch check (`epoch === lastEpoch`)
// would treat the second doc's store as "the same store, nothing changed" → splice-dirty
// ∅ → project it entirely against the FIRST doc's cache → a silently stale tree. The
// lineage-identity check (`prevLineage === lastStore.lineage`) can't be fooled: the
// unrelated store's `prevLineage` differs, so it correctly routes to the version-diff
// fallback, which — because the two docs edited DIFFERENT chunks — catches every mismatch.
// This is RED against the old epoch check and GREEN with the lineage token.
test("cross-lineage: an unrelated same-epoch doc is NOT reused from cache (lineage identity beats epoch arithmetic)", () => {
  const base = alternatingBlocks(65, 6); // several chunks, shared shape ⇒ colliding chunk ids
  let a: Doc = makeDoc(base, sumTree);
  let b: Doc = makeDoc(base, sumTree); // independent lineage, SAME base ⇒ same chunk ids/versions
  // Edit DIFFERENT regions so the version diff can distinguish them (the realistic
  // non-lineal case; the pathological same-chunk-same-version collision is documented,
  // not tested — it's pre-existing on main).
  a = applyOp(a, spliceAt(a, 10, 0, [text(pid("aEdit", 1_000_000), "AAAAA")]));
  b = applyOp(b, spliceAt(b, 400, 0, [text(pid("bEdit", 1_000_000), "BBBBB")]));
  // Preconditions: same epoch, DIFFERENT lineage identity (the exact trap).
  expect(b.store.epoch()).toBe(a.store.epoch());
  expect(b.store.lineage).not.toBe(a.store.lineage);
  const p = projector();
  p.project(a); // establishes lastLineage = A's lineage; caches A's chunks
  // Projecting B (unrelated, same epoch) must equal a FRESH pure project of B — never
  // A's stale cache. Epoch arithmetic returns A's tree here; lineage identity does not.
  expect(stableStringify(p.project(b))).toBe(stableStringify(project(b)));
});

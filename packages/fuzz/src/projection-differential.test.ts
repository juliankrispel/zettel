// The Task 6 gate: `projector()` (per-chunk memoized) must be bit-identical to
// `project(doc)` (the pure oracle) after EVERY op, on a real multi-chunk SumTree
// doc. Unlike differential.test.ts (splice-only — never touches the mark index /
// fingerprint / attrs path), this corpus interleaves mark ops (addMark, removeMark,
// turnInto, indent) with splices, so a stale-segment or missed-dirty-on-mark-change
// bug in the memo cache is actually exercised. See docs/decisions and
// packages/fuzz/src/regressions/README.md.
import { test, expect } from "vitest";
import fc from "fast-check";
import {
  arrayStore, sumTree, pid, text, marker, spliceAt, addMark, removeMark, turnInto, indent,
  positionCount, applyOp,
  type Doc, type MarkerRun, type Op, type PositionId, type Run,
} from "@zettel/model";
import { project, projector } from "@zettel/projection";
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
  | { readonly kind: "indent"; readonly markerIdx: number; readonly parentIdx: number };

const isLiveMarker = (r: Run): r is MarkerRun => r.kind === "marker" && !r.deleted;
const mod = (n: number, m: number): number => ((n % m) + m) % m; // always in [0, m)

// Interpret an OpSpec against `planDoc` (an independent ArrayStore-backed doc
// advanced in lockstep, mirroring conformance.ts's specToOp seam) into a concrete
// Op — the SAME concrete op is then applied to both the sumTree/arrayStore doc
// under test and the projector, so op generation never depends on either backend.
const specToConcreteOp = (planDoc: Doc, spec: OpSpec, opIndex: number): Op => {
  if (spec.kind === "splice") return specToOp(planDoc, spec, opIndex);

  const n = positionCount(planDoc);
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
  if (markerIds.length === 0) return spliceAt(planDoc, 0, 0, [marker(markId, "paragraph")]);
  const mid = markerIds[mod(spec.markerIdx, markerIds.length)]!;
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
  );

// Small base: alternating paragraph markers and short text runs, ids from agent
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
const runSequence = (storeFactory: StoreFactory, base: readonly Run[], specs: readonly OpSpec[]): void => {
  const p = projector();
  let plan = makeDoc(base, arrayStore); // op-generation oracle, never under test
  let d = makeDoc(base, storeFactory);
  expect(stableStringify(p.project(d))).toBe(stableStringify(project(d)));
  specs.forEach((spec, i) => {
    const op = specToConcreteOp(plan, spec, i);
    plan = applyOp(plan, op);
    d = applyOp(d, op);
    expect(stableStringify(p.project(d))).toBe(stableStringify(project(d)));
  });
};

test("incremental projector == fresh project after every op (sumTree, marks + splices interleaved)", () => {
  fc.assert(
    fc.property(arbBaseRuns, arbSpecs, (base, specs) => runSequence(sumTree, base, specs)),
    { numRuns: 300 },
  );
});

test("incremental projector == fresh project after every op (sumTree, deep multi-chunk trees, marks + splices)", () => {
  fc.assert(
    fc.property(arbBigBaseRuns, arbBigSpecs, (base, specs) => runSequence(sumTree, base, specs)),
    { numRuns: 60 },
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

// Proof the gate is genuine, not vacuously green: a "projector" that memoizes on
// store version alone (ignoring the mark index / fingerprint) must diverge from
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

import fc from "fast-check";
import { expect, test } from "vitest";
import {
  pid, text, marker, doc, addMark, removeMark, tx, apply, attributesAt, positionCount,
  arrayStore, sumTree, spliceAt, applyOp, type Doc, type Run, type Op, type RunStore,
} from "@zettel/model";
import { buildMarkIndex, createIncrementalMarkIndex } from "./mark-index.js";

test("mark index attrsAt == attributesAt at every offset (overlapping marks)", () => {
  let d = doc(text(pid("b", 0), "abcdef"));
  d = apply(d, tx({ origin: "t", agent: "a" }, addMark(d, 1, 5, "bold", pid("a", 0), true)));
  d = apply(d, tx({ origin: "t", agent: "b" }, addMark(d, 3, 6, "italic", pid("b", 0), true)));
  const idx = buildMarkIndex(d);
  for (let o = 0; o < positionCount(d); o++) expect(idx.attrsAt(o)).toEqual(attributesAt(d, o));
});

test("overlap returns only marks whose resolved [s,e) intersects [lo,hi)", () => {
  let d = doc(text(pid("b", 0), "abcdef"));
  d = apply(d, tx({ origin: "t", agent: "a" }, addMark(d, 1, 5, "bold", pid("a", 0), true)));
  d = apply(d, tx({ origin: "t", agent: "b" }, addMark(d, 3, 6, "italic", pid("b", 0), true)));
  const idx = buildMarkIndex(d);

  // bold: [1,5), italic: [3,6)
  const inBoth = idx.overlap(3, 4);
  expect(inBoth.map((m) => m.op.type).sort()).toEqual(["bold", "italic"]);

  const onlyBold = idx.overlap(1, 2);
  expect(onlyBold.map((m) => m.op.type)).toEqual(["bold"]);

  const none = idx.overlap(6, 10); // past italic's end (half-open, e=6 excluded)
  expect(none).toEqual([]);

  const touchingBoundary = idx.overlap(5, 6); // bold ends at 5 (excluded), italic covers [3,6)
  expect(touchingBoundary.map((m) => m.op.type)).toEqual(["italic"]);
});

// Regression (found by the property test below): two mark ops sharing the SAME id but
// different spans. attributesAt's LWW fold only replaces the winner when pidCompare > 0, so on
// a tie it keeps whichever op it reaches FIRST in doc.markOps order — buildMarkIndex must fold
// in that same original order (not e.g. start-offset-sorted order) or it can pick a different
// winner.
test("attrsAt matches attributesAt when two mark ops share the same id (LWW tie -> first-in-markOps wins)", () => {
  let d = doc(text(pid("base", 0), "abcdefghij"));
  const dupId = pid("m1", 4);
  d = apply(d, tx({ origin: "m1", agent: "m1" }, addMark(d, 2, 3, "link", dupId, "x")));
  d = apply(d, tx({ origin: "m1", agent: "m1" }, addMark(d, 1, 3, "link", dupId, true)));
  const idx = buildMarkIndex(d);
  for (let o = 0; o < positionCount(d); o++) expect(idx.attrsAt(o)).toEqual(attributesAt(d, o));
});

// --- property: attrsAt(o) === attributesAt(d, o) for ALL offsets, over random docs with
// overlapping marks, removes, and coincident boundaries. ---

const arbBaseDoc: fc.Arbitrary<Doc> = fc
  .array(fc.record({ isMarker: fc.boolean(), s: fc.stringMatching(/^[a-z]{0,4}$/) }), { minLength: 1, maxLength: 6 })
  .map((parts) => {
    const runs: Run[] = [];
    let c = 0;
    for (const p of parts) {
      if (p.isMarker) runs.push(marker(pid("base", c++), "paragraph"));
      else if (p.s.length) { runs.push(text(pid("base", c), p.s)); c += p.s.length; }
    }
    return doc(...runs);
  })
  .filter((d) => positionCount(d) > 0);

const MARK_TYPES = ["bold", "italic", "link"] as const;

const arbMarkSpec = fc.record({
  agent: fc.constantFrom("m1", "m2", "m3"),
  counter: fc.nat({ max: 20 }),
  from: fc.nat({ max: 20 }),
  span: fc.nat({ max: 6 }), // 0 allowed -> coincident from===to (empty range) and coincident boundaries with other specs
  type: fc.constantFrom(...MARK_TYPES),
  remove: fc.boolean(),
  value: fc.constantFrom("x", "y", true),
});

test("property: attrsAt(o) deep-equals attributesAt(d,o) for all offsets over random docs+marks", () => {
  fc.assert(
    fc.property(arbBaseDoc, fc.array(arbMarkSpec, { minLength: 0, maxLength: 10 }), (base, specs) => {
      let d = base;
      for (const s of specs) {
        const n = positionCount(d);
        if (n === 0) continue;
        const a = Math.min(s.from, n);
        const b = Math.min(s.from + s.span, n);
        const lo = Math.min(a, b), hi = Math.max(a, b);
        const id = pid(s.agent, s.counter);
        const change = s.remove
          ? removeMark(d, lo, hi, s.type, id)
          : addMark(d, lo, hi, s.type, id, s.value);
        d = apply(d, tx({ origin: s.agent, agent: s.agent }, change));
      }
      const idx = buildMarkIndex(d);
      for (let o = 0; o < positionCount(d); o++) {
        expect(idx.attrsAt(o)).toEqual(attributesAt(d, o));
      }
    }),
    { numRuns: 500 },
  );
});

// --- property: the INCREMENTAL mark index (Task 9), driven directly through a
// random sequence of splices (insert/delete) + mark add/remove applied to a real
// doc, stays == attributesAt(currentDoc, o) at every offset after EACH step. This
// is the direct oracle for `createIncrementalMarkIndex`'s `sync` — separate from
// (and a precondition for) the projector's own differential gate, since it
// exercises the index in isolation with no projector/chunk-rebuild machinery in
// the way. ---

// Mirrors projector.ts's own per-chunk lo/version bookkeeping just enough to
// derive the SAME `splicedFrom` conservative lower bound the projector derives —
// the incremental index takes that as an input, so this test drives it exactly
// the way its one real caller does, rather than inventing a different contract.
const chunkLoVersions = (d: Doc): { id: string; version: number; lo: number }[] => {
  let lo = 0;
  const out: { id: string; version: number; lo: number }[] = [];
  for (const c of d.store.chunks()) {
    out.push({ id: c.id, version: c.version, lo });
    lo += [...c.runs].reduce((n, r) => n + (r.deleted ? 0 : r.kind === "text" ? r.text.length : 1), 0);
  }
  return out;
};

type IncOpSpec =
  | { readonly kind: "insert"; readonly at: number; readonly ch: string }
  | { readonly kind: "delete"; readonly at: number; readonly len: number }
  | { readonly kind: "addMark"; readonly from: number; readonly span: number; readonly type: string; readonly value: string | boolean }
  | { readonly kind: "removeMark"; readonly from: number; readonly span: number; readonly type: string };

const arbIncOpSpec: fc.Arbitrary<IncOpSpec> = fc.oneof(
  fc.record({ kind: fc.constant("insert" as const), at: fc.nat({ max: 30 }), ch: fc.constantFrom("a", "b", "c") }),
  fc.record({ kind: fc.constant("delete" as const), at: fc.nat({ max: 30 }), len: fc.nat({ max: 5 }) }),
  fc.record({
    kind: fc.constant("addMark" as const), from: fc.nat({ max: 30 }), span: fc.nat({ max: 8 }),
    type: fc.constantFrom("bold", "italic", "link"), value: fc.constantFrom("x", "y", true),
  }),
  fc.record({
    kind: fc.constant("removeMark" as const), from: fc.nat({ max: 30 }), span: fc.nat({ max: 8 }),
    type: fc.constantFrom("bold", "italic", "link"),
  }),
);

// null means "skip this step" (e.g. delete on an empty doc) — the caller just
// moves on to the next spec rather than asserting nothing happened.
const incSpecToOp = (d: Doc, spec: IncOpSpec, opIndex: number): Op | null => {
  const n = positionCount(d);
  if (spec.kind === "insert") return spliceAt(d, Math.min(spec.at, n), 0, [text(pid(`ins${opIndex}`, 0), spec.ch)]);
  if (spec.kind === "delete") {
    if (n === 0) return null;
    const at = Math.min(spec.at, n - 1);
    const len = Math.min(spec.len, n - at);
    return len === 0 ? null : spliceAt(d, at, len);
  }
  const lo = n === 0 ? 0 : Math.min(spec.from, n);
  const hi = Math.min(n, lo + spec.span);
  const id = pid(`op${opIndex}`, 0);
  return spec.kind === "addMark" ? addMark(d, lo, hi, spec.type, id, spec.value) : removeMark(d, lo, hi, spec.type, id);
};

const arbIncBaseRuns: fc.Arbitrary<Run[]> = fc
  .array(fc.record({ isMarker: fc.boolean(), s: fc.stringMatching(/^[a-z]{0,5}$/) }), { minLength: 0, maxLength: 8 })
  .map((parts) => {
    const runs: Run[] = [];
    let c = 0;
    for (const p of parts) {
      if (p.isMarker) runs.push(marker(pid("base", c++), "paragraph"));
      else if (p.s.length) { runs.push(text(pid("base", c), p.s)); c += p.s.length; }
    }
    return runs;
  });

// Drives the incremental index through `specs`, one op + one `sync` per step,
// asserting attrsAt == attributesAt at every offset after each step. `storeFactory`
// lets the same op sequence exercise both the coarsest possible chunking
// (arrayStore: always exactly one chunk, `splicedFrom` is always 0) and
// SumTree's finer per-leaf chunking (`splicedFrom` can be > 0), since the two
// backends give the incremental index very different `splicedFrom` inputs for
// the same edits.
const runIncSequence = (storeFactory: (runs: readonly Run[]) => RunStore, base: readonly Run[], specs: readonly IncOpSpec[]): void => {
  let d: Doc = { store: storeFactory(base), markOps: [] };
  const idx = createIncrementalMarkIndex(d);
  let prevMarkOpCount = 0;
  let prevChunks = chunkLoVersions(d);

  specs.forEach((spec, i) => {
    const op = incSpecToOp(d, spec, i);
    if (op === null) return;
    d = applyOp(d, op);

    const chunks = chunkLoVersions(d);
    const prevById = new Map(prevChunks.map((c) => [c.id, c.version]));
    let splicedFrom: number | null = null;
    for (const c of chunks) {
      const prevVersion = prevById.get(c.id);
      if (prevVersion === undefined || prevVersion !== c.version) { splicedFrom = c.lo; break; }
    }
    const newOps = d.markOps.slice(prevMarkOpCount);
    idx.sync(d, { newOps, splicedFrom });

    for (let o = 0; o < positionCount(d); o++) expect(idx.attrsAt(o)).toEqual(attributesAt(d, o));

    prevMarkOpCount = d.markOps.length;
    prevChunks = chunks;
  });
};

test("property: incremental mark index attrsAt == attributesAt after every splice/mark step (arrayStore)", () => {
  fc.assert(
    fc.property(arbIncBaseRuns, fc.array(arbIncOpSpec, { minLength: 0, maxLength: 25 }), (base, specs) =>
      runIncSequence(arrayStore, base, specs)),
    { numRuns: 300 },
  );
});

test("property: incremental mark index attrsAt == attributesAt after every splice/mark step (sumTree, multi-chunk)", () => {
  fc.assert(
    fc.property(arbIncBaseRuns, fc.array(arbIncOpSpec, { minLength: 0, maxLength: 25 }), (base, specs) =>
      runIncSequence(sumTree, base, specs)),
    { numRuns: 300 },
  );
});

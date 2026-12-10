import fc from "fast-check";
import { expect, test } from "vitest";
import {
  pid, text, marker, doc, tx, apply, attributesAt, positionCount,
  arrayStore, sumTree, spliceAt, applyOp, resolveAnchor, type Doc, type Run, type Op, type RunStore,
} from "@zettel/model";
import { addMark, removeMark } from "@zettel/test-islands/bound";
import { buildMarkIndex, createPositionIndexedMarkIndex } from "./mark-index.js";

test("mark index attrsAt == attributesAt at every offset (overlapping marks)", () => {
  let d = doc(text(pid("b", 0), "abcdef"));
  d = apply(d, tx({ origin: "t", peer: "a" }, addMark(d, 1, 5, "bold", pid("a", 0), true)));
  d = apply(d, tx({ origin: "t", peer: "b" }, addMark(d, 3, 6, "italic", pid("b", 0), true)));
  const idx = buildMarkIndex(d);
  for (let o = 0; o < positionCount(d); o++) expect(idx.attrsAt(o)).toEqual(attributesAt(d, o));
});

test("overlap returns only marks whose resolved [s,e) intersects [lo,hi)", () => {
  let d = doc(text(pid("b", 0), "abcdef"));
  d = apply(d, tx({ origin: "t", peer: "a" }, addMark(d, 1, 5, "bold", pid("a", 0), true)));
  d = apply(d, tx({ origin: "t", peer: "b" }, addMark(d, 3, 6, "italic", pid("b", 0), true)));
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
  d = apply(d, tx({ origin: "m1", peer: "m1" }, addMark(d, 2, 3, "link", dupId, "x")));
  d = apply(d, tx({ origin: "m1", peer: "m1" }, addMark(d, 1, 3, "link", dupId, true)));
  const idx = buildMarkIndex(d);
  for (let o = 0; o < positionCount(d); o++) expect(idx.attrsAt(o)).toEqual(attributesAt(d, o));
});

// Dead anchors tie on their collapse point. Marks indexed while their anchors are dead must still
// sit in document order, so a revive (here with text inserted between the anchors) that splits
// the tie leaves the index sorted. Ten marks over one dead run, arriving in and against document
// order; then every offset is checked against attributesAt.
test.each([false, true])("position-indexed: a split tie of dead anchors keeps every mark (arrive in document order: %s)", (inOrder) => {
  const meta = { origin: "t", peer: "a" } as const;
  const d0 = doc(marker(pid("m", 0), "paragraph"), text(pid("x", 0), "xxxx"), text(pid("b", 0), "b".repeat(40)), text(pid("y", 0), "yyyy"));
  const at = (k: number): number => d0.store.offsetOf(pid("b", k))!;
  const marks = Array.from({ length: 10 }, (_, i) => addMark(d0, at(i * 4), at(i * 4 + 2), i % 2 ? "bold" : "italic", pid("k", i), true));
  const bIds = Array.from({ length: 40 }, (_, i) => pid("b", i));
  const dead = apply(d0, tx(meta, { op: "splice", deleteIds: bIds, livenessId: pid("del", 0) }));
  const idx = createPositionIndexedMarkIndex(dead);
  const marked = apply(dead, tx(meta, ...(inOrder ? marks : [...marks].reverse())));
  idx.addOps(marked, marked.markOps.slice(dead.markOps.length));
  const d = apply(marked, tx(meta, {
    op: "splice", deleteIds: [], reviveIds: bIds, livenessId: pid("rev", 0),
    insert: { after: pid("b", 17), content: [text(pid("z", 0), "zzzzz")] },
  }));
  idx.addOps(d, []);
  for (let o = 0; o < positionCount(d); o++) expect(idx.attrsAt(o), `offset ${o}`).toEqual(attributesAt(d, o));
});

// --- the position-indexed structure — same
// oracle-equivalence checks as buildMarkIndex above, but driven through
// createPositionIndexedMarkIndex's `addOps`-then-query lifecycle instead of a
// one-shot build, since that's how the projector actually drives it. ---

test("position-indexed: attrsAt == attributesAt at every offset (overlapping marks)", () => {
  let d = doc(text(pid("b", 0), "abcdef"));
  d = apply(d, tx({ origin: "t", peer: "a" }, addMark(d, 1, 5, "bold", pid("a", 0), true)));
  d = apply(d, tx({ origin: "t", peer: "b" }, addMark(d, 3, 6, "italic", pid("b", 0), true)));
  const idx = createPositionIndexedMarkIndex(d);
  for (let o = 0; o < positionCount(d); o++) expect(idx.attrsAt(o)).toEqual(attributesAt(d, o));
});

test("position-indexed: overlap returns only marks whose resolved [s,e) intersects [lo,hi)", () => {
  let d = doc(text(pid("b", 0), "abcdef"));
  d = apply(d, tx({ origin: "t", peer: "a" }, addMark(d, 1, 5, "bold", pid("a", 0), true)));
  d = apply(d, tx({ origin: "t", peer: "b" }, addMark(d, 3, 6, "italic", pid("b", 0), true)));
  const idx = createPositionIndexedMarkIndex(d);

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

// Same regression as the buildMarkIndex test above, but for the position-indexed
// structure: `overlap()` gathers candidates in coarse document-order (via
// `orderKey`/`offsetOf`), NOT doc.markOps order, so if it failed to restore
// markOps order (its `seq`-sort) before `foldAttrsAt` folds, this would pick the
// WRONG winner on the id tie. A property test built only from fc.nat/peer-string
// ids essentially never produces a genuine duplicate id by chance, so this
// explicit case is the only thing that actually exercises the fold-order
// contract end to end.
test("position-indexed: attrsAt matches attributesAt when two mark ops share the same id (LWW tie -> first-in-markOps wins)", () => {
  let d = doc(text(pid("base", 0), "abcdefghij"));
  const dupId = pid("m1", 4);
  d = apply(d, tx({ origin: "m1", peer: "m1" }, addMark(d, 2, 3, "link", dupId, "x")));
  d = apply(d, tx({ origin: "m1", peer: "m1" }, addMark(d, 1, 3, "link", dupId, true)));
  const idx = createPositionIndexedMarkIndex(d);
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
  peer: fc.constantFrom("m1", "m2", "m3"),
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
        const id = pid(s.peer, s.counter);
        const change = s.remove
          ? removeMark(d, lo, hi, s.type, id)
          : addMark(d, lo, hi, s.type, id, s.value);
        d = apply(d, tx({ origin: s.peer, peer: s.peer }, change));
      }
      const idx = buildMarkIndex(d);
      for (let o = 0; o < positionCount(d); o++) {
        expect(idx.attrsAt(o)).toEqual(attributesAt(d, o));
      }
    }),
    { numRuns: 500 },
  );
});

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
  if (spec.kind === "insert") return spliceAt(d, Math.min(spec.at, n), 0, [text(pid(`ins${opIndex}`, 1_000_000 + opIndex), spec.ch)]);
  if (spec.kind === "delete") {
    if (n === 0) return null;
    const at = Math.min(spec.at, n - 1);
    const len = Math.min(spec.len, n - at);
    return len === 0 ? null : spliceAt(d, at, len, undefined, undefined, undefined, pid(`del${opIndex}`, 0));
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

// --- property: the POSITION-INDEXED structure, driven through
// the SAME random splice/mark sequences the shared arbitraries generate, stays
// attrsAt == attributesAt(currentDoc, o) at every offset after EACH step —
// INCLUDING steps that delete/tombstone a mark's startId or endId (deletes are
// a normal part of `incSpecToOp`'s splice branch; no `splicedFrom`/re-resolve
// step exists for this structure at all, so this is really testing that
// document order alone — full-space, via `orderKey`'s `offsetOf` collapse-point
// for dead ids — stays a correct boundary key across arbitrary splice/tombstone
// sequences, exactly the open question the design spec flags for Piece 4).
// Reuses `arbIncBaseRuns`/`arbIncOpSpec`/`incSpecToOp` from the section above —
// same corpus, different structure under test, so a divergence between the two
// mechanisms shows up as ONE of the two suites failing, not both silently
// agreeing on a shared bug.
const runPositionIndexedSequence = (storeFactory: (runs: readonly Run[]) => RunStore, base: readonly Run[], specs: readonly IncOpSpec[]): void => {
  let d: Doc = { store: storeFactory(base), markOps: [] };
  const idx = createPositionIndexedMarkIndex(d);
  let prevMarkOpCount = 0;

  specs.forEach((spec, i) => {
    const op = incSpecToOp(d, spec, i);
    if (op === null) return;
    d = applyOp(d, op);

    const newOps = d.markOps.slice(prevMarkOpCount);
    idx.addOps(d, newOps); // no splicedFrom — document order needs no re-resolve on a splice (see mark-index.ts)

    for (let o = 0; o < positionCount(d); o++) expect(idx.attrsAt(o)).toEqual(attributesAt(d, o));

    prevMarkOpCount = d.markOps.length;
  });
};

test("property: position-indexed mark index attrsAt == attributesAt after every splice/mark step (arrayStore)", () => {
  fc.assert(
    fc.property(arbIncBaseRuns, fc.array(arbIncOpSpec, { minLength: 0, maxLength: 25 }), (base, specs) =>
      runPositionIndexedSequence(arrayStore, base, specs)),
    { numRuns: 300 },
  );
});

test("property: position-indexed mark index attrsAt == attributesAt after every splice/mark step (sumTree, multi-chunk)", () => {
  fc.assert(
    fc.property(arbIncBaseRuns, fc.array(arbIncOpSpec, { minLength: 0, maxLength: 25 }), (base, specs) =>
      runPositionIndexedSequence(sumTree, base, specs)),
    { numRuns: 300 },
  );
});

// Same-id ties again, but random and interleaved with a splice (not just the
// one hand-picked static doc above) — the coincident-id case that matters
// specifically: a property test built from per-step-unique ids (like the
// two suites above) essentially never produces a genuine duplicate id by
// chance, so it can't catch a fold-order bug on its own. This forces a real
// collision: two `addMark` ops sharing ONE id, random spans/values/types,
// with a splice (which may tombstone part of either span) in between —
// `foldAttrsAt` must still break the tie by doc.markOps order (first wins),
// matching `attributesAt` exactly, not by `overlap`'s internal coarse
// document-order (which need not agree with markOps order at all).
test("property: position-indexed attrsAt matches attributesAt with a genuine duplicate-id mark pair", () => {
  fc.assert(
    fc.property(
      arbIncBaseRuns,
      fc.record({ from: fc.nat({ max: 15 }), span: fc.nat({ max: 5 }), type: fc.constantFrom("bold", "link"), value: fc.constantFrom("x", "y", true) }),
      fc.record({ from: fc.nat({ max: 15 }), span: fc.nat({ max: 5 }), type: fc.constantFrom("bold", "link"), value: fc.constantFrom("x", "y", true) }),
      fc.record({ at: fc.nat({ max: 15 }), len: fc.nat({ max: 3 }) }), // a splice between the two addMarks
      (base, first, second, splice) => {
        let d: Doc = { store: sumTree(base), markOps: [] };
        const idx = createPositionIndexedMarkIndex(d);
        const dupId = pid("dup", 0);

        const addDup = (spec: typeof first): void => {
          const n = positionCount(d);
          const lo = n === 0 ? 0 : Math.min(spec.from, n);
          const hi = Math.min(n, lo + spec.span);
          d = applyOp(d, addMark(d, lo, hi, spec.type, dupId, spec.value));
          idx.addOps(d, d.markOps.slice(-1));
          for (let o = 0; o < positionCount(d); o++) expect(idx.attrsAt(o)).toEqual(attributesAt(d, o));
        };

        addDup(first);

        const n = positionCount(d);
        if (n > 0) {
          const at = Math.min(splice.at, n - 1);
          const len = Math.min(splice.len, n - at);
          if (len > 0) {
            d = applyOp(d, spliceAt(d, at, len, undefined, undefined, undefined, pid("del", 0)));
            // No new markOps, but `addOps` is also how the index learns the CURRENT
            // doc for resolution (see its doc comment) — a splice-only step still
            // needs this call (with an empty newOps) so `attrsAt`/`overlap` resolve
            // against the post-splice doc, not a stale pre-splice one.
            idx.addOps(d, []);
            for (let o = 0; o < positionCount(d); o++) expect(idx.attrsAt(o)).toEqual(attributesAt(d, o));
          }
        }

        addDup(second); // same id as `first` — the genuine tie
      },
    ),
    { numRuns: 300 },
  );
});

// Deterministic RED-first witness for the resolved-value non-monotonicity the
// strict-boundary overlap increment assumed away. `byStart` is ordered by
// `orderKey` (= offsetOf, the document-order collapse-point), NOT by resolved
// value. Within one orderKey TIE GROUP (two anchors on the same position) an
// "after"-biased start resolves to offsetOf+1 while a "before"-biased start
// resolves to offsetOf — a resolved-value INVERSION under a common key. A binary
// search that assumes byStart is sorted by *resolved* start therefore probes the
// larger (after) value, moves left, and drops the valid smaller-start (before)
// mark sitting at a higher index — an OMISSION. Inclusion-rounded, orderKey-based
// bounds fix it: a whole resolved-tie group lands on one side of the
// query, so the step-4 exact filter — not a mis-sorted binary search — decides
// membership. (Dead refs resolve to offsetOf with bias IGNORED, so a pure
// tombstone-collapse can only make two ends EQUAL, never inverted; the inversion
// requires the live +1 "after" bias, which is what this witness pins.)
test("overlap: resolved-value inversion inside an orderKey tie group (after/before bias neighbors) is not omitted", () => {
  // Base a,b,c,d,e,f (base:0..5).
  let d: Doc = { store: sumTree([text(pid("base", 0), "abcdef")]), markOps: [] };
  const idx = createPositionIndexedMarkIndex(d);
  // mx: a leading mark (orderKey 0) whose only job is to shift indices so the strict
  //     binary search's mid lands on the after-biased start and moves LEFT past mb.
  //     link [0,1) — before-biased start on base:0, ends before offset 1 (covers only offset 0).
  d = applyOp(d, addMark(d, 0, 1, "link", pid("mx", 0), true));  idx.addOps(d, d.markOps.slice(-1));
  // ma: bold [2,5) — DEFAULT startBias "after" ⇒ start anchor = base:1, resolved = offsetOf(base:1)+1 = 2.
  d = applyOp(d, addMark(d, 2, 5, "bold", pid("ma", 0), true));  idx.addOps(d, d.markOps.slice(-1));
  // mb: link [1,4) — startBias "before" ⇒ start anchor = base:1, resolved = offsetOf(base:1) = 1.
  //     Appended AFTER ma, so within the shared orderKey tie it sits at the HIGHER byStart index.
  d = applyOp(d, addMark(d, 1, 4, "link", pid("mb", 0), true));  idx.addOps(d, d.markOps.slice(-1));
  // PRECONDITIONS (self-validating — assert the inversion actually exists, else the doc needs adjusting):
  const ma = d.markOps.find((o) => o.id.peer === "ma")!, mb = d.markOps.find((o) => o.id.peer === "mb")!;
  expect(ma.start.ref).toEqual(mb.start.ref); // SAME anchor ref ⇒ identical orderKey ⇒ one tie group
  expect(resolveAnchor(d, ma.start)).toBeGreaterThan(resolveAnchor(d, mb.start)); // …but resolved starts INVERTED (after/before bias)
  // Assert overlap is EXACT at every offset via the oracle. At offset 1, mb=link[1,4) must appear;
  // the strict binary search drops it (mid lands on ma's start=2 >= hi=2, moves left, prefix excludes mb).
  for (let o = 0; o < positionCount(d); o++) expect(idx.attrsAt(o)).toEqual(attributesAt(d, o));
});

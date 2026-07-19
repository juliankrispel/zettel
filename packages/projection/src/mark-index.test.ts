import fc from "fast-check";
import { expect, test } from "vitest";
import {
  pid, text, marker, doc, addMark, removeMark, tx, apply, attributesAt, positionCount,
  type Doc, type Run,
} from "@zettel/model";
import { buildMarkIndex } from "./mark-index.js";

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

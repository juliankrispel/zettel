// SCALING GATE for `segment`'s per-offset attribute lookup (ADR 022's enforcement rule:
// pin a CALL COUNT, never wall time, so a regression cannot hide behind a fast machine).
//
// `segment` emits one SegItem per character, and for each one it needs that offset's folded
// mark attributes. Asking `attributesAt(doc, offset)` per character re-resolves EVERY mark
// op's two anchors at EVERY offset — O(chars x markOps) anchor resolutions, each one a
// sumtree/HAMT walk. On the newsprint-lifetime record that made one comment body of 12,845
// chars x 76 marks cost 956 ms inside a single click (docs measured 2026-08-13).
//
// The mark index (mark-index.ts) exists precisely to pay those resolutions ONCE per doc, and
// `projector.ts`'s own main-doc text path already uses it (`foldAttrsAt`). This gate holds
// `segment` to the same standard, and it sweeps SIZES because a bound proven at one small
// fixture is one point on a curve nobody swept (keypress-scaling.test.ts's argument).
//
// What is counted: `store.offsetOf` calls, which is what `resolveAnchor` bottoms out in
// (doc.ts:17). The bound is stated in terms of MARKS ONLY — if the count grows with `chars`,
// the per-offset re-resolution is back.
import { expect, test } from "vitest";
import {
  pid, text, marker, doc, addMark, tx, apply, type Doc, type RunStore,
} from "@zettel/model";
import { project } from "./project.js";

// Count `offsetOf` calls without perturbing anything else about the store: a Proxy forwards
// every other member (including `lineage`, which the projector's succession check reads by
// identity) straight through.
// The store is a FROZEN object of closures, so a Proxy trips the invariant check on its
// non-configurable members. A spread clone with one member replaced is both simpler and
// faithful: every other member is the same closure, keeping `lineage` identity (which the
// projector's succession check reads) and all behaviour intact.
const countingDoc = (d: Doc): { doc: Doc; calls: () => number } => {
  let n = 0;
  const inner = d.store.offsetOf.bind(d.store);
  const store: RunStore = {
    ...d.store,
    offsetOf: (id) => { n++; return inner(id); },
  };
  return { doc: { ...d, store }, calls: () => n };
};

// One paragraph of `chars` characters carrying `marks` overlapping marks.
const fixture = (chars: number, marks: number): Doc => {
  let d = doc(marker(pid("m", 0), "paragraph"), text(pid("t", 0), "x".repeat(chars)));
  for (let i = 0; i < marks; i++) {
    // Spans deliberately overlap and span most of the text, so every offset is covered by
    // many marks — the worst case for a per-offset fold, and the shape a long comment
    // thread actually has (author/timestamp/code marks layered over the whole body).
    const from = 1 + Math.floor((i / marks) * (chars / 2));
    const to = chars - Math.floor((i / marks) * (chars / 4));
    d = apply(d, tx({ origin: "t", agent: "a" }, addMark(d, from, to, `m${i}`, pid("a", i), true)));
  }
  return d;
};

const MARKS = 16;
const SIZES = [64, 640, 6_400] as const;

test("project() resolves mark anchors O(markOps) times, INDEPENDENT of document length", () => {
  const counts: number[] = [];
  for (const chars of SIZES) {
    const { doc: d, calls } = countingDoc(fixture(chars, MARKS));
    project(d);
    counts.push(calls());
  }

  // The whole point: growing the text 100x must not grow anchor resolution at all. A
  // per-offset `attributesAt` makes `counts` grow ~linearly with `chars` (measured before the
  // fix: 2,080 -> 20,800 -> 208,000); the mark index makes it flat.
  const [small, , large] = counts as unknown as [number, number, number];
  expect(large, `anchor resolutions must not grow with document length (got ${counts.join(" -> ")} for chars=${SIZES.join("/")})`)
    .toBeLessThanOrEqual(small * 2);

  // And the absolute bound: two anchors per mark op, plus a small constant of slack for the
  // other resolutions a project pass legitimately makes.
  for (const [i, c] of counts.entries()) {
    expect(c, `chars=${SIZES[i]}: resolutions must stay within a small multiple of markOps (${MARKS})`)
      .toBeLessThanOrEqual(MARKS * 4 + 64);
  }
});

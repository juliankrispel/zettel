// Many mark ops handed to the position-indexed mark index in ONE `addOps` call (a paste, or a fresh
// index over a document that already carries marks) are placed in one merge, with each anchor's
// document position looked up once, instead of one binary search per op with a lookup per
// comparison. Held here: the index answers as the oracle does whichever way its marks arrive, and
// the lookups a batch costs, and a single mark costs.
import fc from "fast-check";
import { expect, test } from "vitest";
import {
  pid, text, marker, apply, applyOp, attributesAt, positionCount, sumTree, tx,
  type Doc, type MarkOp, type PositionId, type RunStore,
} from "@zettel/model";
import { addMark } from "@zettel/test-islands/bound";
import { buildMarkIndex, createPositionIndexedMarkIndex, type MarkIndex } from "./mark-index.js";

const meta = { origin: "batch", peer: "r" } as const;

// What an index reports, in a form two indexes can be compared by: every offset's attributes, and
// every window inside the document's overlapping marks as a sorted set.
const reading = (idx: MarkIndex, d: Doc): unknown => {
  const n = positionCount(d);
  const attrs = Array.from({ length: n }, (_, o) => idx.attrsAt(o));
  const windows: string[] = [];
  for (let lo = 0; lo < n; lo++)
    for (let hi = lo + 1; hi <= n; hi++)
      windows.push(`${lo},${hi}: ${idx.overlap(lo, hi).map((m) => `${m.op.id.peer}:${m.op.id.counter}[${m.s},${m.e})`).sort().join(" ")}`);
  return { attrs, windows };
};

const oracle = (d: Doc): unknown => {
  expect(Array.from({ length: positionCount(d) }, (_, o) => buildMarkIndex(d).attrsAt(o)))
    .toEqual(Array.from({ length: positionCount(d) }, (_, o) => attributesAt(d, o)));
  return reading(buildMarkIndex(d), d);
};

type MarkSpec = { readonly from: number; readonly span: number; readonly type: "bold" | "link" | "checked" };
const arbMark: fc.Arbitrary<MarkSpec> = fc.record({
  from: fc.nat({ max: 24 }), span: fc.nat({ max: 8 }), type: fc.constantFrom("bold" as const, "link" as const, "checked" as const),
});

// A paragraph of 24 characters with `pre` marks already on it; then a batch of marks written
// against that text, a run of it deleted, and the batch applied (so some anchors are dead and tie
// at one collapse point, in arrival order against document order); then the deleted run revived,
// maybe with text inserted inside it, which splits those ties.
test("property: a batch of marks in one addOps reads as the oracle does, and as the same marks one at a time", () => {
  fc.assert(
    fc.property(
      fc.array(arbMark, { maxLength: 4 }), fc.array(arbMark, { minLength: 2, maxLength: 12 }),
      fc.nat({ max: 20 }), fc.integer({ min: 1, max: 10 }), fc.boolean(),
      (pre, batch, cutAt, cutLen, insertInside) => {
        const chars: PositionId[] = Array.from({ length: 24 }, (_, i) => pid("b", i));
        let d: Doc = { store: sumTree([marker(pid("m", 0), "paragraph"), text(pid("b", 0), "abcdefghijklmnopqrstuvwx")]), markOps: [] };
        const markOn = (doc: Doc, s: MarkSpec, id: PositionId) => {
          const n = positionCount(doc);
          const from = Math.min(1 + s.from, n);
          return addMark(doc, from, Math.min(n, from + s.span), s.type, id, s.type === "link" ? "x" : true);
        };
        pre.forEach((s, i) => { d = apply(d, tx(meta, markOn(d, s, pid("p", i)))); });
        const ops = batch.map((s, i) => markOn(d, s, pid("q", i)));
        const dead = chars.slice(cutAt, cutAt + cutLen);
        d = apply(d, tx(meta, { op: "splice", deleteIds: dead, livenessId: pid("del", 0) }));
        const whole = createPositionIndexedMarkIndex(d);       // the pre marks, as a fresh index
        const single = createPositionIndexedMarkIndex(d);
        const before = d.markOps.length;
        d = apply(d, tx(meta, ...ops));
        const added: readonly MarkOp[] = d.markOps.slice(before);
        whole.addOps(d, added);                                  // the batch in one call
        added.forEach((op) => single.addOps(d, [op]));           // and one at a time
        expect(reading(whole, d)).toEqual(oracle(d));
        expect(reading(single, d)).toEqual(oracle(d));
        // A fresh index over the whole document indexes every mark at once.
        expect(reading(createPositionIndexedMarkIndex(d), d)).toEqual(oracle(d));
        d = apply(d, tx(meta, {
          op: "splice", deleteIds: [], reviveIds: dead, livenessId: pid("rev", 0),
          ...(insertInside && dead.length > 1 ? { insert: { after: dead[0]!, content: [text(pid("z", 0), "zz")] } } : {}),
        }));
        whole.addOps(d, []);
        single.addOps(d, []);
        expect(reading(whole, d)).toEqual(oracle(d));
        expect(reading(single, d)).toEqual(oracle(d));
      }),
    { numRuns: 300 },
  );
});

// A store that counts its `offsetOf` calls: the lookup each ordering comparison makes. The store
// is frozen, so the count sits on an object that has it as prototype.
const counted = (store: RunStore): { store: RunStore; calls: () => number } => {
  let calls = 0;
  const offsetOf = (id: PositionId) => { calls++; return store.offsetOf(id); };
  return { store: Object.create(store, { offsetOf: { value: offsetOf } }) as RunStore, calls: () => calls };
};

// 4,000 paragraphs of "ab", with `held` bold marks already on the first characters and `added`
// more to index, one per paragraph after them.
const marked = (held: number, added: number) => {
  const runs = Array.from({ length: 4_000 }, (_, i) => [marker(pid("m", i), "paragraph"), text(pid("t", 2 * i), "ab")]).flat();
  let d: Doc = { store: sumTree(runs), markOps: [] };
  const markAt = (i: number, id: PositionId) => addMark(d, 3 * i + 1, 3 * i + 2, "bold", id, true);
  d = apply(d, tx(meta, ...Array.from({ length: held }, (_, i) => markAt(i, pid("h", i)))));
  const index = createPositionIndexedMarkIndex(d);
  const ops = Array.from({ length: added }, (_, i) => markAt(held + i, pid("a", i)));
  d = ops.reduce((doc, op) => applyOp(doc, op), d);
  const c = counted(d.store);
  return { index, doc: { ...d, store: c.store }, added: d.markOps.slice(held), calls: c.calls };
};

// Two arrays (by start, by end), each entry's position looked up once: 2 x (held + added).
for (const held of [0, 2_000]) {
  test.fails(`2,000 marks added in one call to an index holding ${held} look each position up once per array`, () => {
    const { index, doc, added, calls } = marked(held, 2_000);
    index.addOps(doc, added);
    expect(calls()).toBeLessThanOrEqual(2 * (held + 2_000));
  });
}

// One mark (a bold toggle) into an index of 2,000 stays a binary search: about 2 x log2(2,001).
test("one mark added to an index holding 2,000 makes a binary search's lookups, not one per mark held", () => {
  const { index, doc, added, calls } = marked(2_000, 1);
  index.addOps(doc, added);
  expect(calls()).toBeLessThanOrEqual(2 * (1 + Math.ceil(Math.log2(2_001)) + 1));
});

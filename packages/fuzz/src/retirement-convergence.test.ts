import fc from "fast-check";
import { expect, test } from "vitest";
import {
  createDoc, pid, text, doc, retireMark, attributesAt, retiredSet,
  serialize, deserialize, positionCount, type Doc, type MarkOp,
} from "@zettel/model";
import { addMark, removeMark } from "@zettel/test-islands/bound";

// The retirement convergence gate: "random interleavings of add /
// id-remove / re-add across peers converge to identical docs regardless of delivery order; a
// retired op stays retired under every order."
//
// Written as a self-contained property rather than bolted onto arbConcurrentPair, because that
// generator CANNOT reach this case: its bases (arbBaseDoc) carry no markOps, so a
// retire-an-existing-op branch there fires zero times — measured at 0 retirements across 5000
// runs before this file replaced that approach. A generator that never generates the case is
// worse than no generator: the suite goes green and reads like coverage.

const PEERS = ["aaa", "import/html", "cc/migrate", "zzz"] as const; // spans the pidCompare range
const base = doc(text(pid("base", 0), "abcdefgh"));
const N = positionCount(base);

// A pool of mark ops over `base`: some adds, some legacy key-form removes. Retirements are
// drawn against this pool by index, so every retirement names an op that really exists.
const arbPool = fc.array(
  fc.record({
    peer: fc.constantFrom(...PEERS),
    counter: fc.nat({ max: 50 }),
    from: fc.nat({ max: N }),
    span: fc.nat({ max: N }),
    type: fc.constantFrom("bold", "link"),
    keyRemove: fc.boolean(),
    value: fc.constantFrom("v1", "v2", "v3"),
  }),
  { minLength: 1, maxLength: 6 },
).map((specs) =>
  specs.map(({ peer, counter, from, span, type, keyRemove, value }, i): MarkOp => {
    const lo = Math.min(from, N), hi = Math.min(from + span, N);
    const id = pid(peer, counter * 10 + i); // unique per entry, peer-spread for pidCompare
    return keyRemove
      ? removeMark(base, Math.min(lo, hi), Math.max(lo, hi), type, id).markOp
      : addMark(base, Math.min(lo, hi), Math.max(lo, hi), type, id, value).markOp;
  }),
);

// The pool plus a set of retirements naming ops IN that pool (by index, so always valid).
const arbOps = arbPool.chain((pool) =>
  fc.array(fc.record({ idx: fc.nat({ max: pool.length - 1 }), peer: fc.constantFrom(...PEERS), counter: fc.nat({ max: 50 }) }),
    { maxLength: 4 })
    .map((rets) => [
      ...pool,
      ...rets.map(({ idx, peer, counter }, i) => retireMark(pool[idx]!, pid(peer, 900 + counter * 10 + i)).markOp),
    ]),
);

const readingOf = (ops: readonly MarkOp[]): (Record<string, unknown> | undefined)[] => {
  const d: Doc = createDoc(base.store, ops);
  return Array.from({ length: N }, (_, off) => ({ ...attributesAt(d, off) }));
};

test("fixture: the generator really does produce retirements that name real ops", () => {
  // The check the arbConcurrentPair approach failed. Without this, everything below is vacuous.
  let withRetirements = 0, totalRetirements = 0, samples = 0;
  fc.assert(fc.property(arbOps, (ops) => {
    samples++;
    const retired = retiredSet(ops);
    if (retired.size > 0) withRetirements++;
    totalRetirements += retired.size;
    // every retirement must name an op that is actually present in the pool
    const ids = new Set(ops.map((o) => `${o.id.peer}|${o.id.counter}`));
    for (const op of ops) {
      if (op.action === "remove" && op.target !== undefined) {
        expect(ids.has(`${op.target.peer}|${op.target.counter}`)).toBe(true);
      }
    }
    return true;
  }), { numRuns: 500 });
  expect(withRetirements, "at least half the samples must carry a retirement").toBeGreaterThan(samples / 2);
  expect(totalRetirements).toBeGreaterThan(500);
});

test("convergence: every delivery order of the same op set yields the identical reading", () => {
  fc.assert(fc.property(arbOps, fc.array(fc.nat(), { minLength: 3, maxLength: 3 }), (ops, seeds) => {
    const expected = readingOf(ops);
    // Three independent shuffles, plus the canonical (pidCompare) order every render path
    // produces via serialize — that last one is the order that actually broke the migration.
    for (const seed of seeds) {
      const shuffled = [...ops];
      for (let i = shuffled.length - 1; i > 0; i--) {
        const j = (seed * (i + 7)) % (i + 1); // deterministic in `seed`, no Math.random
        [shuffled[i], shuffled[j]] = [shuffled[j]!, shuffled[i]!];
      }
      expect(readingOf(shuffled)).toEqual(expected);
    }
    const canonical = deserialize(serialize(createDoc(base.store, ops)));
    expect(Array.from({ length: N }, (_, off) => ({ ...attributesAt(canonical, off) }))).toEqual(expected);
    return true;
  }), { numRuns: 300 });
});

// Retirement's DEFINITION, as a differential: retiring an op by name must be indistinguishable
// from that op having never been written. This is a stronger and more honest statement than
// "the retired value doesn't appear" — it catches a retirement that also, wrongly, suppresses
// something else (which is exactly what a key-form remove does, and what retirement must not).
const isRetirementOf = (r: MarkOp, o: MarkOp): boolean =>
  r.action === "remove" && r.target !== undefined
  && r.target.peer === o.id.peer && r.target.counter === o.id.counter;

test("retiring an op by name is indistinguishable from it never having been written", () => {
  fc.assert(fc.property(arbOps, (ops) => {
    if (retiredSet(ops).size === 0) return true;
    const physicallyAbsent = ops.filter((o) =>
      !(o.action === "remove" && o.target !== undefined)          // drop the retirements themselves
      && !ops.some((r) => isRetirementOf(r, o)));                 // and everything they name
    expect(readingOf(ops)).toEqual(readingOf(physicallyAbsent));
    return true;
  }), { numRuns: 300 });
});

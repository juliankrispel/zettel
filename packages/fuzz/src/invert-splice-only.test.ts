// The inverse of a transaction with no mark op is its splices' inverses, in reverse order, and
// nothing else. `invertWith` takes that as a shortcut: it no longer applies the transaction and the
// splice inverses to trial documents only to base-diff marks. This holds the shortcut to the path it
// skips, on random documents carrying marks and tombstones and random splice-only transactions:
// the old path's mark diff, run on the trial documents the shortcut no longer builds, emits nothing,
// and the inverse undoes the transaction, text and marks alike.
import { expect, test } from "vitest";
import fc from "fast-check";
import {
  apply, applyOp, attributesAt, createAllocator, marker, materialize, pid, positionCount, revive, spliceAt, sumTree, text, tx,
  type Doc, type Op, type PositionId,
} from "@zettel/model";
import { addMark, diffMarks, invertWith } from "@zettel/test-islands/bound";

type Step =
  | { readonly kind: "insert"; readonly at: number; readonly s: string }
  | { readonly kind: "block"; readonly at: number }
  | { readonly kind: "delete"; readonly at: number; readonly width: number }
  | { readonly kind: "revive"; readonly pick: number; readonly width: number };

const arbStep: fc.Arbitrary<Step> = fc.oneof(
  fc.record({ kind: fc.constant("insert" as const), at: fc.nat({ max: 40 }), s: fc.stringMatching(/^[a-z]{1,4}$/) }),
  fc.record({ kind: fc.constant("block" as const), at: fc.nat({ max: 40 }) }),
  fc.record({ kind: fc.constant("delete" as const), at: fc.nat({ max: 40 }), width: fc.integer({ min: 1, max: 6 }) }),
  fc.record({ kind: fc.constant("revive" as const), pick: fc.nat({ max: 40 }), width: fc.integer({ min: 1, max: 4 }) }),
);
const arbMark = fc.record({ from: fc.nat({ max: 30 }), width: fc.integer({ min: 1, max: 8 }), type: fc.constantFrom("bold", "italic") });

// Two paragraphs of text with marks over them, and a range already deleted so a revive has
// tombstones to bring back.
const startOf = (marks: readonly { from: number; width: number; type: string }[], cutAt: number): Doc => {
  let d: Doc = { store: sumTree([marker(pid("a", 0), "paragraph"), text(pid("a", 1), "abcdefghijklmn"), marker(pid("a", 20), "paragraph"), text(pid("a", 21), "opqrstuvwxyz")]), markOps: [] };
  marks.forEach((m, i) => {
    const n = positionCount(d);
    const from = 1 + (m.from % (n - 1));
    d = applyOp(d, addMark(d, from, Math.min(n, from + m.width), m.type, pid("m", i), true));
  });
  const n = positionCount(d);
  const at = 1 + (cutAt % (n - 3));
  return applyOp(d, spliceAt(d, at, 2, undefined, undefined, undefined, pid("m", 100)));
};

// The ids of the tombstoned characters, in document order.
const deadIds = (d: Doc): PositionId[] => [...d.store.runs()].flatMap((r) =>
  r.kind === "text" && r.deleted ? Array.from(r.text, (_, i) => ({ peer: r.startId.peer, counter: r.startId.counter + i })) : []);

// Each step as an op against the document the earlier ones made.
const opsOf = (before: Doc, steps: readonly Step[]): Op[] => {
  const ops: Op[] = [];
  let d = before;
  steps.forEach((s, i) => {
    const n = positionCount(d);
    const at = 1 + (("at" in s ? s.at : 0) % n);
    const id = pid("t", 1_000 * (i + 1));
    const op: Op | undefined =
      s.kind === "insert" ? spliceAt(d, at, 0, [text(id, s.s)])
      : s.kind === "block" ? spliceAt(d, at, 0, [marker(id, "paragraph")])
      : s.kind === "delete" ? (at + s.width <= n ? spliceAt(d, at, s.width, undefined, undefined, undefined, id) : undefined)
      : (() => { const dead = deadIds(d); return dead.length === 0 ? undefined : revive(d, dead.slice(s.pick % dead.length, (s.pick % dead.length) + s.width), id); })();
    if (op === undefined) return;
    ops.push(op);
    d = applyOp(d, op);
  });
  return ops;
};

const attrsAll = (d: Doc): unknown[] => Array.from({ length: positionCount(d) }, (_, o) => attributesAt(d, o));

test("a splice-only transaction's inverse equals the trial-apply path's, and undoes it", () => {
  fc.assert(
    fc.property(fc.array(arbMark, { maxLength: 5 }), fc.nat({ max: 20 }), fc.array(arbStep, { minLength: 1, maxLength: 5 }), fc.constantFrom("full" as const, "restricted" as const),
      (marks, cutAt, steps, mode) => {
        const before = startOf(marks, cutAt);
        const ops = opsOf(before, steps);
        if (ops.length === 0) return;
        const t =tx({ origin: "test", peer: "t", clock: 5 }, ...ops);
        const inverse = invertWith(t, before, createAllocator("u", 1_000_000), mode);
        expect(inverse.ops.every((op) => op.op === "splice")).toBe(true);
        // The path the shortcut skips: `t` applied, then the splice inverses, then marks base-diffed.
        const after = t.ops.reduce((d, op) => applyOp(d, op, undefined, 5), before);
        const D = inverse.ops.reduce((d, op) => applyOp(d, op, undefined, 5), after);
        expect(diffMarks(before, D, t.ops, createAllocator("u", 2_000_000), mode)).toEqual([]);
        // And the inverse undoes it.
        const undone = apply(apply(before, t), inverse);
        expect(materialize(undone)).toBe(materialize(before));
        expect(attrsAll(undone)).toEqual(attrsAll(before));
      }),
    { numRuns: 300 },
  );
});

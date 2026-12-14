// A transaction whose every mark op is anchored, both ends, inside the content ONE of its own
// splices inserted (and retires nothing by name) needs no mark op to undo it: the inverse deletes
// that content, so each such mark covers no live position afterwards, and every mark the document
// held before resolves as it did. This holds the rule to the trial-apply path `invertWith` runs,
// on random documents carrying marks and tombstones and random transactions of inserts, pastes
// with marks inside them, deletes, revives, marks anywhere and retirements: where the rule holds,
// the trial path's mark diff emits nothing, and the inverse undoes the transaction, text and marks.
import { expect, test } from "vitest";
import fc from "fast-check";
import {
  apply, applyOp, attributesAt, createAllocator, marker, materialize, pid, positionCount, retireMark, revive, spliceAt, sumTree, text, tx,
  type Doc, type MarkOp, type Op, type PositionId, type Transaction,
} from "@zettel/model";
import { addMark, diffMarks, invertWith } from "@zettel/test-islands/bound";

// bold expands (its anchors name the positions just outside it); link and checked are fixed
// (their anchors name the first and last positions inside).
const TYPES = ["bold", "link", "checked"] as const;
type MarkSpec = { readonly from: number; readonly width: number; readonly type: (typeof TYPES)[number] };
type Step =
  | { readonly kind: "insert"; readonly at: number; readonly s: string }
  | { readonly kind: "paste"; readonly at: number; readonly blocks: number; readonly marks: readonly MarkSpec[] }
  | { readonly kind: "delete"; readonly at: number; readonly width: number }
  | { readonly kind: "revive"; readonly pick: number; readonly width: number }
  | { readonly kind: "mark"; readonly mark: MarkSpec }
  | { readonly kind: "retire"; readonly pick: number }
  | { readonly kind: "bridge"; readonly a: number; readonly b: number; readonly type: (typeof TYPES)[number] };

const arbMark: fc.Arbitrary<MarkSpec> = fc.record({ from: fc.nat({ max: 30 }), width: fc.integer({ min: 1, max: 8 }), type: fc.constantFrom(...TYPES) });
const arbStep: fc.Arbitrary<Step> = fc.oneof(
  fc.record({ kind: fc.constant("insert" as const), at: fc.nat({ max: 40 }), s: fc.stringMatching(/^[a-z]{1,4}$/) }),
  { arbitrary: fc.record({ kind: fc.constant("paste" as const), at: fc.nat({ max: 40 }), blocks: fc.integer({ min: 1, max: 3 }), marks: fc.array(arbMark, { minLength: 1, maxLength: 3 }) }), weight: 4 },
  fc.record({ kind: fc.constant("delete" as const), at: fc.nat({ max: 40 }), width: fc.integer({ min: 1, max: 6 }) }),
  fc.record({ kind: fc.constant("revive" as const), pick: fc.nat({ max: 40 }), width: fc.integer({ min: 1, max: 4 }) }),
  fc.record({ kind: fc.constant("mark" as const), mark: arbMark }),
  fc.record({ kind: fc.constant("retire" as const), pick: fc.nat({ max: 40 }) }),
  fc.record({ kind: fc.constant("bridge" as const), a: fc.nat({ max: 40 }), b: fc.nat({ max: 40 }), type: fc.constantFrom(...TYPES) }),
);

const valueOf = (type: MarkSpec["type"]): unknown => (type === "link" ? "https://x" : true);

// Two paragraphs of text with marks over them, and a range already deleted so a revive has
// tombstones to bring back.
const startOf = (marks: readonly MarkSpec[], cutAt: number): Doc => {
  let d: Doc = { store: sumTree([marker(pid("a", 0), "paragraph"), text(pid("a", 1), "abcdefghijklmn"), marker(pid("a", 20), "paragraph"), text(pid("a", 21), "opqrstuvwxyz")]), markOps: [] };
  marks.forEach((m, i) => {
    const n = positionCount(d);
    const from = 1 + (m.from % (n - 1));
    d = applyOp(d, addMark(d, from, Math.min(n, from + m.width), m.type, pid("m", i), valueOf(m.type)));
  });
  const n = positionCount(d);
  const at = 1 + (cutAt % (n - 3));
  return applyOp(d, spliceAt(d, at, 2, undefined, undefined, undefined, pid("m", 100)));
};

const deadIds = (d: Doc): PositionId[] => [...d.store.runs()].flatMap((r) =>
  r.kind === "text" && r.deleted ? Array.from(r.text, (_, i) => ({ peer: r.startId.peer, counter: r.startId.counter + i })) : []);

// The offsets of the live positions the transaction inserted (its ids are peer "t").
const ownOffsets = (d: Doc): number[] => {
  const out: number[] = [];
  let o = 0;
  for (const r of d.store.runs()) {
    if (r.deleted) continue;
    const n = r.kind === "text" ? r.text.length : 1;
    const peer = r.kind === "text" ? r.startId.peer : r.id.peer;
    if (peer === "t") for (let i = 0; i < n; i++) out.push(o + i);
    o += n;
  }
  return out;
};

// Each step as ops against the document the earlier ones made. A paste is one splice of `blocks`
// paragraphs, then marks over offsets inside or at the edge of what it inserted.
const opsOf = (before: Doc, steps: readonly Step[]): Op[] => {
  const ops: Op[] = [];
  let d = before;
  const push = (op: Op): void => { ops.push(op); d = applyOp(d, op, undefined, 5); };
  steps.forEach((s, i) => {
    const n = positionCount(d);
    const at = 1 + (("at" in s ? s.at : 0) % n);
    const base = 1_000 * (i + 1);
    const id = pid("t", base);
    if (s.kind === "insert") push(spliceAt(d, at, 0, [text(id, s.s)]));
    else if (s.kind === "paste") {
      const content = Array.from({ length: s.blocks }, (_, b) => [marker(pid("t", base + 10 * b), "paragraph"), text(pid("t", base + 10 * b + 1), "xyz")]).flat();
      push(spliceAt(d, at, 0, content));
      const len = 4 * s.blocks;
      s.marks.forEach((m, j) => {
        const from = at + (m.from % len);
        push(addMark(d, from, Math.min(at + len, from + m.width), m.type, pid("t", base + 500 + j), valueOf(m.type)));
      });
    } else if (s.kind === "delete") { if (at + s.width <= n) push(spliceAt(d, at, s.width, undefined, undefined, undefined, id)); }
    else if (s.kind === "revive") {
      const dead = deadIds(d);
      if (dead.length > 0) push(revive(d, dead.slice(s.pick % dead.length, (s.pick % dead.length) + s.width), id));
    } else if (s.kind === "mark") {
      const from = 1 + (s.mark.from % (n - 1));
      push(addMark(d, from, Math.min(n, from + s.mark.width), s.mark.type, id, valueOf(s.mark.type)));
    } else if (s.kind === "bridge") {
      // A mark between two live positions this transaction inserted, often in two of its splices
      // with older text between them.
      const own = ownOffsets(d);
      if (own.length < 2) return;
      const [p, q] = [own[s.a % own.length]!, own[s.b % own.length]!].sort((x, y) => x - y) as [number, number];
      push(addMark(d, p, q + 1, s.type, id, valueOf(s.type)));
    } else {
      const live = d.markOps.filter((op) => op.target === undefined);
      if (live.length === 0) return;
      const target = live[s.pick % live.length]!;
      // Odd picks retire by the target's own anchors (as retireMark writes it); even ones by a
      // retirement anchored on a position this transaction inserted, which names an older mark all
      // the same, so its anchors alone would pass the rule.
      const own = ownOffsets(d);
      const ref = own.length > 0 && s.pick % 2 === 0 ? addMark(d, own[0]!, own[0]! + 1, "link", id, "x").markOp : undefined;
      push(ref === undefined ? retireMark(target, id) : { op: "mark", markOp: { ...retireMark(target, id).markOp, start: ref.start, end: ref.end } });
    }
  });
  return ops;
};

// THE RULE: no mark op retires by name, and each has both anchor refs among the ids one splice of
// the transaction inserted.
const ownMarksOnly = (t: Transaction): boolean => {
  const inserts = t.ops.flatMap((op) => op.op === "splice" && op.insert
    ? [new Set(op.insert.content.flatMap((r) => r.kind === "text" ? Array.from(r.text, (_, i) => `${r.startId.peer}:${r.startId.counter + i}`) : [`${r.id.peer}:${r.id.counter}`]))]
    : []);
  const key = (a: MarkOp["start"]): string | undefined => (typeof a.ref === "string" ? undefined : `${a.ref.peer}:${a.ref.counter}`);
  return t.ops.every((op) => {
    if (op.op !== "mark") return true;
    const { start, end, target } = op.markOp;
    const s = key(start);
    const e = key(end);
    return target === undefined && s !== undefined && e !== undefined && inserts.some((ids) => ids.has(s) && ids.has(e));
  });
};

const attrsAll = (d: Doc): unknown[] => Array.from({ length: positionCount(d) }, (_, o) => attributesAt(d, o));

test("a transaction marking only what one of its own splices inserted needs no mark op to undo", () => {
  let held = 0;
  let notHeld = 0;
  fc.assert(
    fc.property(fc.array(arbMark, { maxLength: 5 }), fc.nat({ max: 20 }), fc.array(arbStep, { minLength: 1, maxLength: 5 }), fc.constantFrom("full" as const, "restricted" as const),
      (marks, cutAt, steps, mode) => {
        const before = startOf(marks, cutAt);
        const ops = opsOf(before, steps);
        if (!ops.some((op) => op.op === "mark")) return;
        const t = tx({ origin: "test", peer: "t", clock: 5 }, ...ops);
        if (!ownMarksOnly(t)) { notHeld++; return; }
        held++;
        const inverse = invertWith(t, before, createAllocator("u", 1_000_000), mode);
        expect(inverse.ops.every((op) => op.op === "splice")).toBe(true);
        // The trial-apply path: `t` applied, then the splice inverses, then marks base-diffed.
        const after = t.ops.reduce((d, op) => applyOp(d, op, undefined, 5), before);
        const D = inverse.ops.reduce((d, op) => applyOp(d, op, undefined, 5), after);
        expect(diffMarks(before, D, t.ops, createAllocator("u", 2_000_000), mode)).toEqual([]);
        const undone = apply(apply(before, t), inverse);
        expect(materialize(undone)).toBe(materialize(before));
        expect(attrsAll(undone)).toEqual(attrsAll(before));
      }),
    { numRuns: 600 },
  );
  // Both sides of the rule were reached, so neither half of the property passed empty.
  expect(held).toBeGreaterThan(100);
  expect(notHeld).toBeGreaterThan(100);
});

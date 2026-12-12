// An edit to the store pays for the root-to-leaf paths it touches, never for the whole tree. The
// sumtree counts every node a walk or a descent enters (`debugTreeNodeVisits`); this file sweeps
// `buildAgedRecord` from 8 to 8,000 blocks and holds each edit shape to a bound set by the tree's
// depth: a few paths, each of at most FANOUT children per level. A walk over every leaf (a flat
// leaf list or index rebuilt per edit) enters about one node per leaf and breaks the bound from
// 800 blocks on.
import { expect, test } from "vitest";
import { pid, text, marker, apply, tx, spliceAt, revive, type Doc, type PositionId } from "@zettel/model";
import { debugTreeNodeVisits, debugResetTreeNodeVisits, debugCheckTree } from "@zettel/model/testing";
import { buildAgedRecord, agedRecordBlockOffset } from "./aged-record.js";

const meta = { origin: "t", peer: "a" } as const;
const SIZES = [8, 80, 800, 8_000] as const;
const FANOUT = 32;
const BIG = 1_000_000_000;

const idsAt = (d: Doc, from: number, count: number): PositionId[] =>
  Array.from({ length: count }, (_, i) => d.store.positionIdAt(from + i));

// Each shape prepares outside the count and returns the work to count.
const SHAPES: Record<string, (d: Doc, mid: number) => () => unknown> = {
  backspace: (d, mid) => {
    const t = tx(meta, spliceAt(d, agedRecordBlockOffset(mid) + 5, 1, undefined, undefined, undefined, pid("del", BIG)));
    return () => apply(d, t);
  },
  "insert that splits a full leaf": (d, mid) => {
    const t = tx(meta, spliceAt(d, agedRecordBlockOffset(mid) + 5, 0, [text(pid("ins", BIG), "y")]));
    return () => apply(d, t);
  },
  Enter: (d, mid) => {
    const t = tx(meta, spliceAt(d, agedRecordBlockOffset(mid) + 10, 0, [marker(pid("enter", BIG), "paragraph")]));
    return () => apply(d, t);
  },
  "insert at the document start": (d) => {
    const t = tx(meta, spliceAt(d, 0, 0, [text(pid("ins", BIG), "y")]));
    return () => apply(d, t);
  },
  "delete across four leaves": (d, mid) => {
    const t = tx(meta, spliceAt(d, agedRecordBlockOffset(mid), 200, undefined, undefined, undefined, pid("del", BIG)));
    return () => apply(d, t);
  },
  "revive across four leaves": (d, mid) => {
    const from = agedRecordBlockOffset(mid);
    const ids = idsAt(d, from, 200);
    const deleted = apply(d, tx(meta, spliceAt(d, from, 200, undefined, undefined, undefined, pid("del", BIG))));
    const t = tx(meta, revive(deleted, ids, pid("del", BIG + 1)));
    return () => {
      const back = apply(deleted, t);
      expect(back.store.liveLength(), "fixture check: the revive brings every position back").toBe(d.store.liveLength());
    };
  },
  "replaceRun on a block marker": (d, mid) => {
    const id = d.store.positionIdAt(agedRecordBlockOffset(mid) - 1);
    return () => d.store.replaceRun(id, marker(id, "heading"));
  },
  "runs() to the first live marker": (d) => () => {
    for (const r of d.store.runs()) if (r.kind === "marker" && !r.deleted) return r;
    return undefined;
  },
};

// Order keys grow only when a split finds no room between two keys. Inserting at one spot splits
// the same leaf again and again between the same two keys, the worst case for growth: with the
// caret advancing (typing) the new text moves away from the leaf's start; with the caret held
// (each insert lands before the last) it piles up against it. Measured 4 characters for both
// (cold keys for 800 leaves are 2); 13 when each split key stepped up from one key or down from the
// other, and 627 for the held caret when every split key stepped up from the left key.
const insertAtOneSpot = (chars: number, caretAdvances: boolean): number => {
  let d = buildAgedRecord(800);
  const at = agedRecordBlockOffset(400) + 30;
  for (let i = 0; i < chars; i++) d = apply(d, tx(meta, spliceAt(d, caretAdvances ? at + i : at, 0, [text(pid("typist", BIG + i), "y")])));
  return debugCheckTree(d.store)!.maxKeyLength;
};

test("20,000 inserts at one spot keep every order key at most 4 characters, caret advancing or held", () => {
  const lengths = { advancing: insertAtOneSpot(20_000, true), held: insertAtOneSpot(20_000, false) };
  expect(lengths.advancing, JSON.stringify(lengths)).toBeLessThanOrEqual(4);
  expect(lengths.held, JSON.stringify(lengths)).toBeLessThanOrEqual(4);
});

// Inserts of many characters at one spot: each splits a leaf into two or three pieces, and where
// the next insert lands decides which gap needs room. A held anchor puts it after the anchor's
// piece, an advancing caret after the last inserted position's piece. `next(i)` is the live offset
// of insert i, or null to place it after the previous insert (advancing).
const repeatedInserts = (count: number, length: number | (() => number), next: (i: number, d: Doc) => number | null): number => {
  let d = buildAgedRecord(800);
  let last = agedRecordBlockOffset(400) + 30;
  for (let i = 0; i < count; i++) {
    const at = next(i, d) ?? last;
    const len = typeof length === "number" ? length : length();
    d = apply(d, tx(meta, spliceAt(d, at, 0, [text(pid("paste", BIG + i * 1_000_000), "z".repeat(len))])));
    last = at + len;
  }
  return debugCheckTree(d.store)!.maxKeyLength;
};
const HELD = agedRecordBlockOffset(400) + 30;

// Measured 7 for the held anchor, the prepends and alternating, 3 for the appends, 6 for
// each-after-the-last; before keys were spaced, 2,002, 2,002, 1,002, 66 and 69.
test("2,000 inserts of 100 characters at one spot keep every order key short, however the next insert lands", () => {
  const lengths = {
    held: repeatedInserts(2_000, 100, () => HELD),
    prepend: repeatedInserts(2_000, 100, () => 0),
    append: repeatedInserts(2_000, 100, (_, d) => d.store.liveLength()),
    advancing: repeatedInserts(2_000, 100, () => null),
    alternating: repeatedInserts(2_000, 100, (i) => (i % 2 === 0 ? HELD : null)),
  };
  const why = JSON.stringify(lengths);
  expect(lengths.held, why).toBeLessThanOrEqual(16);
  expect(lengths.prepend, why).toBeLessThanOrEqual(16);
  expect(lengths.append, why).toBeLessThanOrEqual(8);
  expect(lengths.advancing, why).toBeLessThanOrEqual(16);
  expect(lengths.alternating, why).toBeLessThanOrEqual(16);
});

// One paste of many leaves: its pieces' keys are spaced in one gap, not stepped one from the next
// (4 characters for 100,000 characters; 29 when stepped).
test("a paste of 100,000 characters keeps every order key short", () => {
  expect(repeatedInserts(1, 100_000, () => HELD)).toBeLessThanOrEqual(8);
});

// Random inserts land in random gaps, so no rule's guess helps or hurts much: a guard against a
// rule that does worse, not a bound it was red against (main measures 14 to 17 on a plain store).
test("5,000 random inserts of 1 to 200 characters keep every order key at most 24 characters", () => {
  let seed = 1;
  const rnd = (n: number): number => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  expect(repeatedInserts(5_000, () => 1 + rnd(200), (_, d) => rnd(d.store.liveLength() + 1))).toBeLessThanOrEqual(24);
});

for (const [name, shape] of Object.entries(SHAPES)) {
  test(`${name}: enters a bounded number of tree nodes at every size`, () => {
    const counts = SIZES.map((n) => {
      const d = buildAgedRecord(n);
      let leaves = 0;
      for (const _ of d.store.chunks()) leaves++;
      const depth = Math.max(1, Math.ceil(Math.log(leaves) / Math.log(FANOUT)));
      const work = shape(d, n >> 1);
      debugResetTreeNodeVisits();
      work();
      return { n, visits: debugTreeNodeVisits(), bound: 4 * FANOUT * (depth + 1) };
    });
    for (const c of counts) expect(c.visits, `n=${c.n}: ${counts.map((x) => `${x.n}:${x.visits}`).join(" ")}`).toBeLessThanOrEqual(c.bound);
  });
}

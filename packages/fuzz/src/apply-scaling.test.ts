// An edit to the store pays for the root-to-leaf paths it touches, never for the whole tree. The
// sumtree counts every node a walk or a descent enters (`debugTreeNodeVisits`); this file sweeps
// `buildAgedRecord` from 8 to 8,000 blocks and holds each edit shape to a bound set by the tree's
// depth: a few paths, each of at most FANOUT children per level. A walk over every leaf (a flat
// leaf list or index rebuilt per edit) enters about one node per leaf and breaks the bound from
// 800 blocks on.
import { expect, test } from "vitest";
import { pid, text, marker, apply, tx, spliceAt, revive, type Doc, type PositionId } from "@zettel/model";
import { debugTreeNodeVisits, debugResetTreeNodeVisits } from "@zettel/model/testing";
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

// KNOWN GAP, removed by the next commit: every edit rebuilds the flat leaf list and its index maps,
// about two node visits per leaf (16,364 at 8,000 blocks for a backspace). `runs()` already reads
// the flat list without a walk.
const KNOWN_GAP = new Set(Object.keys(SHAPES).filter((name) => name !== "runs() to the first live marker"));

for (const [name, shape] of Object.entries(SHAPES)) {
  (KNOWN_GAP.has(name) ? test.fails : test)(`${name}: enters a bounded number of tree nodes at every size`, () => {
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

// Tier-2: the aged-record SCALING harness (ADR 022 — docs/decisions/022-keypress-derived-state-
// locality.md). Tier-1 gates (projection-incremental.test.ts, tools/newsprint/web/thread-
// cache.test.ts, keypress-replay.test.ts) each pin call counts at ONE fixed, small fixture — real
// and valuable, but a bound proven at N=8 is not evidence it holds at N=8,000; it is one point on
// a curve nobody swept. This file sweeps `buildAgedRecord` (aged-record.ts) across growing sizes
// and re-runs the same call-count assertion at each — spying on `projector()`'s own recompute
// counters, never wall time (per ADR 022's enforcement section), so a regression cannot hide
// behind a fast machine.
import { expect, test } from "vitest";
import { pid, text, apply, tx, spliceAt, type Doc } from "@zettel/model";
import { projector } from "@zettel/projection";
import { buildAgedRecord, agedRecordBlockOffset } from "./aged-record.js";

const meta = { origin: "t", agent: "a" } as const;
const backspace = (d: Doc, offset: number): Doc =>
  apply(d, tx(meta, spliceAt(d, offset, 1, undefined, undefined, undefined, pid("del", offset))));

const SIZES = [8, 80, 800, 8_000] as const;

test("a pure text keystroke recomputes O(1) chunks and blocks, independent of record size", () => {
  for (const n of SIZES) {
    // Built once per size and reused across targets below (Doc is immutable — `backspace`
    // returns a fresh value, never mutates `base`) so the O(blocks) SumTree build itself, which
    // this gate does not care about, isn't paid 3× per size.
    const base = buildAgedRecord(n);
    // front, middle, and last block — the ADR 009 cascade this repo has hit before was a
    // front-of-doc-specific tail, so locality must hold WHEREVER the keystroke lands, not just at
    // the position a single fixed-size fixture happened to exercise.
    const targets = [0, n >> 1, n - 1];
    for (const blockIndex of targets) {
      const p = projector();
      p.project(base); // cold start — builds every cache; not the pass under test

      const d = backspace(base, agedRecordBlockOffset(blockIndex) + 1);
      p.project(d);

      expect(p.lastStructureDirty(), `n=${n} block=${blockIndex}: a backspace must stay on the fast path`).toBe(false);
      expect(p.recomputes(), `n=${n} block=${blockIndex}: chunks recomputed`).toBe(1);
      expect(p.blockRecomputes(), `n=${n} block=${blockIndex}: blocks re-assembled`).toBe(1);
      expect(p.forestNodeAllocs(), `n=${n} block=${blockIndex}: forest nodes allocated`).toBe(1);
    }
  }
}, 30_000);

// THE DISCLOSED GAP (ADR 022's enforcement clause: a recompute-from-scratch path must name its
// known clients, not hide behind "no realistic op reaches here"). Every existing pass-4 regression
// (projection-incremental.test.ts) fixes its ROOT COUNT at 1–2 via a nested list/list-item chain —
// proof that `forestVisits()` is O(dirty+depth) THERE says nothing about a flat document, where
// every block is a projection-tree root (see packages/projection/src/projector.ts's
// `buildForestIncremental`: `rootKeys.map(buildNode)` visits every root every pass, dirty or not —
// the route-B skip only prunes RECURSION into a clean root's children, it does not skip the root
// visit itself). `buildAgedRecord` is exactly that flat shape — real prose with no lists/quotes,
// e.g. thesis.zettel — so this is not a contrived worst case, it is the common one.
//
// This test does not assert the O(dirty+depth) bound (it does not hold here); it PINS the actual
// O(roots) ceiling so a future regression that makes traversal worse (e.g. visiting the same root
// more than once, or recursing into a clean root's children) goes red, and so a future fix that
// closes the gap has a red/green target to flip rather than an unexamined assumption.
test("KNOWN GAP: forest traversal on a flat (unindented) record is O(blocks), not O(dirty+depth)", () => {
  for (const n of SIZES) {
    const p = projector();
    let d = buildAgedRecord(n);
    p.project(d);

    d = backspace(d, agedRecordBlockOffset(n - 1) + 1); // edit the LAST block — cheapest case for any O(record) walk from the front
    p.project(d);

    expect(p.lastStructureDirty()).toBe(false);
    expect(p.forestNodeAllocs(), "the deep allocation cost DOES stay O(dirty) — only the visit count is O(blocks)").toBe(1);
    // Root-visit ceiling: exactly one buildNode call per root block (every root is visited once,
    // none recursed into further since these blocks are childless) — never more.
    expect(p.forestVisits(), `n=${n}: every root block is visited once per keystroke`).toBe(n);
  }
});

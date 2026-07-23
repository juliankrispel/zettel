import { test, vi } from "vitest";
import fc from "fast-check";

// Same fuzz-timeout convention as sibling differential files: fast-check properties
// folding a multi-op transaction through nested-doc path resolution, at numRuns in the
// thousands, routinely exceed vitest's 5s default under parallel load.
vi.setConfig({ testTimeout: 30_000 });

import {
  pid, text, doc, docAtPath, spliceAt, addMark, removeMark, tx, apply, invert,
  positionCount, attributesAt, createAllocator,
  type Doc, type Path, type Op, type IslandRun,
} from "@zettel/model";
import { tableIsland, cellKey } from "@zettel/test-islands";
import { stableStringify } from "./properties.js";

// A single local agent for the whole burst — every op-id (insert content, delete
// livenessId, mark id) and the transaction's own meta.agent share this one agent, and the
// undo allocator below is seeded from the SAME agent at a counter strictly above anything
// the burst itself allocates. Ids never clash because each op index gets its own counter
// (0..4); LWW-correctness (both liveness registers AND mark winners resolve ties via
// pidCompare, which is agent-first — see ops.ts/marks.ts) needs the undoer to *dominate*
// every op it neutralizes, and pidCompare only guarantees that within one agent's
// monotonic counter space. A per-op *agent-name* scheme (`op${i}`) was tried first and is
// exactly what production code does NOT do: mark-invert.ts's own per-op undoAllocator
// fallback is documented as "only for direct, allocator-less invertMarkOp/invert calls"
// (mark-invert.test.ts), while the real entry point (`history.ts` undo/redo) requires
// `alloc.agent === h.agent` and threads one shared, same-agent allocator through invert().
// Giving each op its own agent silently defeated that guarantee: a later op under a
// lexicographically-greater synthetic agent (e.g. "op3" > "op0") could out-rank an earlier
// op's undo even though the undo's counter was numerically higher — a same-agent,
// high-seeded allocator (mirroring history.ts) is the only construction pidCompare
// actually promises dominance for.
const OP_AGENT = "z";
const UNDO_ALLOC_START = 1000; // comfortably above the burst's own 0..4 op counters

// ---- Seed: a 1-row x 2-col table, each cell pre-seeded with a short text run under its
// own agent (so ids never clash across cells), giving the corpus two DISTINCT cells to
// address via a Path. ----
const R = pid("r", 0), C0 = pid("c", 0), C1 = pid("c", 1), T = pid("t", 0);
const CELL_PATHS: readonly Path[] = [
  [{ islandId: T, slotId: cellKey(R, C0) }],
  [{ islandId: T, slotId: cellKey(R, C1) }],
];
const seed = (): Doc =>
  doc(tableIsland(T, [R], [C0, C1], {
    [cellKey(R, C0)]: doc(text(pid("a", 0), "hello")),
    [cellKey(R, C1)]: doc(text(pid("b", 0), "world")),
  }));

// ---- Independent structural dump ----
// Reads BOTH cells' LIVE run identity AND their effective per-offset mark attrs, straight
// off store.runs()/attributesAt for each slot doc — never via docAtPath/applyOp, the
// mechanism the transaction under test actually uses to reach a cell, and never scoped to
// only the path(s) an op happened to target (both cells are always walked).
//
// Deliberately LIVE-only, not full-space: undo-of-insert tombstones the SAME id in place
// (see invertSplice in transaction.ts) rather than erasing it from history, so a correct
// round-trip's `restored` doc legitimately carries MORE dead atoms than `before` ever had
// (before never contained that id at all). Comparing full-space (live+dead) identity would
// spuriously FAIL every correct insert-then-undo.
//
// Flattened to individual ATOMS (id + char), not runs: a tombstone left behind between two
// otherwise-adjacent live atoms (e.g. undo of an insert made in the middle of "hello")
// breaks recompress's run-merging (a dead atom can't coalesce with a live neighbor), so
// `before`'s single merged run and `restored`'s two fragments would differ at the RUN
// level despite being the exact same live atoms in the exact same order. Comparing the
// atom stream sidesteps that run-chunking artifact while still catching anything that
// actually matters: a botched revive (an atom that should be live stays dead, so it drops
// out of the stream), a mis-targeted delete (the wrong atom drops out / the right one
// doesn't), or reordering.
//
// Marks are compared via their EFFECTIVE value (attributesAt) rather than the raw markOps
// array for the analogous reason: markOps is append-only (invertMarkOp never removes
// entries, only appends a neutralizing op), so a raw-array comparison would spuriously
// FAIL a CORRECT undo whose markOps array is longer than the pre-transaction one but
// resolves to identical attrs everywhere.
const dump = (d: Doc): string => {
  const island = [...d.store.runs()].find((r): r is IslandRun => r.kind === "island");
  if (!island) throw new Error("dump: no island run found in doc");
  return Object.entries(island.slots)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([slotId, slot]) => {
      const atoms: string[] = [];
      for (const r of slot.store.runs()) {
        if (r.deleted || r.kind !== "text") continue;
        for (let i = 0; i < r.text.length; i++) atoms.push(`${r.startId.agent}:${r.startId.counter + i}:${r.text[i]}`);
      }
      const n = positionCount(slot);
      const attrs: string[] = [];
      for (let o = 0; o < n; o++) attrs.push(stableStringify(attributesAt(slot, o)));
      return `${slotId}[${atoms.join(",")}][${attrs.join(",")}]`;
    })
    .join("|");
};

// ---- Corpus: a small array of op-descriptors, folded into concrete ops imperatively ----
// (the load-bearing property is the round-trip below; this is just how the transaction
// gets built). `at` is a raw offset resolved against the cell's CURRENT live length at
// fold time, so it lands in-range about as often as it's clamped/skipped.
// Mark descriptors carry a TYPE (two distinct boolean marks — both fall through to
// marks.ts's DEFAULT_MARK_CONFIG, unlike link/blockType/parent which have non-expanding
// bias and non-boolean values), an ACTION (add vs. remove — removeMark as a FORWARD op,
// not just invert()'s internal neutralizer), and a WIDTH (>1, clamped to the cell's live
// length at fold time) so per-path mark bursts cover more than a single offset.
interface OpDesc {
  readonly cell: 0 | 1;
  readonly kind: "insert" | "delete" | "mark";
  readonly at: number;
  readonly markType: "bold" | "italic";
  readonly markAction: "add" | "remove";
  readonly width: number;
}
const arbOpDescRaw: fc.Arbitrary<OpDesc> = fc.record({
  cell: fc.constantFrom(0 as const, 1 as const),
  kind: fc.constantFrom("insert" as const, "delete" as const, "mark" as const),
  at: fc.nat({ max: 6 }),
  markType: fc.constantFrom("bold" as const, "italic" as const),
  markAction: fc.constantFrom("add" as const, "remove" as const),
  width: fc.integer({ min: 1, max: 3 }),
});

// Multi-mark bursts are now first-class: invert() uses base-diff mark inversion (a mark op that is a
// forward no-op still gets neutralized over its coverage in D), so mark(bold)+delete+mark(bold)
// interleavings round-trip. See docs/superpowers/specs/2026-07-23-invert-mark-basediff-design.md.
const arbOpDesc: fc.Arbitrary<readonly OpDesc[]> = fc.array(arbOpDescRaw, { minLength: 1, maxLength: 5 });

// Resolve one descriptor against the running probe doc: fetch the cell's CURRENT slot via
// docAtPath, build a concrete path-scoped op against it (skipping delete/mark when the
// cell is empty), and apply it immediately so the NEXT descriptor folds over updated
// state. Per-descriptor-index COUNTER (same OP_AGENT throughout — see above) so inserted/
// deleted/marked ids never clash within one multi-op transaction.
const foldOp = (probe: Doc, d: OpDesc, i: number): { op: Op; next: Doc } | null => {
  const path = CELL_PATHS[d.cell]!;
  const slot = docAtPath(probe, path);
  const n = positionCount(slot);
  const id = pid(OP_AGENT, i);
  const apply1 = (op: Op): Doc => apply(probe, tx({ origin: "op", agent: OP_AGENT }, op));

  if (d.kind === "insert") {
    const off = d.at % (n + 1);
    const ch = String.fromCharCode(65 + (i % 26)); // A, B, C... — distinguishable from seed's lowercase text
    const op = spliceAt(slot, off, 0, [text(id, ch)], undefined, path);
    return { op, next: apply1(op) };
  }
  if (n === 0) return null; // nothing to delete/mark in an empty cell
  const off = d.at % n;
  if (d.kind === "delete") {
    const op = spliceAt(slot, off, 1, undefined, undefined, path, id);
    return { op, next: apply1(op) };
  }
  const width = Math.max(1, Math.min(d.width, n - off));
  const op = d.markAction === "add"
    ? addMark(slot, off, off + width, d.markType, id, true, path)
    : removeMark(slot, off, off + width, d.markType, id, path);
  return { op, next: apply1(op) };
};

test("apply(after, invert(t).tx) round-trips to the exact prior doc, over random path-addressed cell edits (splice+mark, >=2 cells, multi-op)", () => {
  fc.assert(
    fc.property(arbOpDesc, (descs) => {
      const before = seed();
      let probe = before;
      const ops: Op[] = [];
      for (let i = 0; i < descs.length; i++) {
        const result = foldOp(probe, descs[i]!, i);
        if (result === null) continue;
        ops.push(result.op);
        probe = result.next;
      }
      if (ops.length === 0) return; // every descriptor this run happened to be a no-op skip

      const t = tx({ origin: "burst", agent: OP_AGENT }, ...ops);
      const after = apply(before, t);
      // Explicit same-agent, high-seeded allocator (see OP_AGENT/UNDO_ALLOC_START above) —
      // mirrors history.ts's undo()/redo(), which threads exactly this kind of shared
      // allocator through invert() rather than relying on its allocator-less fallback.
      const inv = invert(t, before, createAllocator(OP_AGENT, UNDO_ALLOC_START));
      if (inv.barrier !== false) throw new Error("path-scoped splice+mark transaction was reported as a barrier — the lift failed");
      const restored = apply(after, inv.tx);

      const dBefore = dump(before), dRestored = dump(restored);
      if (dRestored !== dBefore) {
        throw new Error(`round-trip mismatch:\n before  =${dBefore}\n after   =${dump(after)}\n restored=${dRestored}`);
      }
    }),
    { numRuns: 1500 },
  );
});

import fc from "fast-check";
import {
  pid, text, marker, doc, spliceAt, tx, positionCount, positionIdAt, offsetOf, addMark, removeMark,
  island,
  turnInto, indent, apply, emptyHistory, commit, undo, createAllocator, revive, isDeleted, attributesAt,
  type Doc, type Run, type Transaction, type Path, type PositionId, type IslandRun,
} from "@zettel/model";
import {
  tableIsland, addRow, addColumn, removeRow, removeColumn, mergeCells, unmergeCells, cellKey,
  reviveRow, reviveColumn, isRowDead, isColDead, pidKey, commentThreadIsland, setResolved,
  type TableProps, type CommentProps,
} from "@zettel/test-islands";
import type { RegisterProbe } from "./properties.js";

// Build a base doc: alternating paragraph markers and short text, ids from peer "base".
// Filtered to be non-empty so every generated pair exercises the delete/anchor paths
// with real content (an empty base collapses del ranges and skips the anchor check).
export const arbBaseDoc: fc.Arbitrary<Doc> = fc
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

// One past the highest atom counter in `d`, slots included. A peer that has seen `d` mints ids
// from here, so its inserts outrank every atom it saw and land next to their anchors.
export const counterAbove = (d: Doc): number => {
  let n = 0;
  for (const r of d.store.runs()) {
    n = Math.max(n, r.kind === "text" ? r.startId.counter + r.text.length : r.id.counter + 1);
    if (r.kind === "island") for (const s of Object.values(r.slots)) n = Math.max(n, counterAbove(s));
  }
  return n;
};

const MARK_TYPES = ["bold", "link"] as const;

// Splice-or-mark op generator: yields either a splice transaction or a mark
// (add/remove) transaction. Mark ops use pid(peer, 100) as the mark-op id,
// distinct from splice-inserted position ids, which start just above the base's counters.
export const arbEditFor = (base: Doc, peer: string): fc.Arbitrary<Transaction> => {
  const n = positionCount(base);
  const spliceArb = fc.record({
    at: fc.integer({ min: 0, max: n }),
    del: fc.integer({ min: 0, max: Math.min(3, n) }),
    ins: fc.stringMatching(/^[A-Z]{0,3}$/),
  }).map(({ at, del, ins }) => {
    const offset = Math.min(at, n);
    const delCount = Math.min(del, n - offset);
    const content = ins.length ? [text(pid(peer, counterAbove(base)), ins)] : undefined;
    // livenessId: the acting peer + a fresh counter (namespaced away from content/mark ids).
    return tx({ origin: peer, peer }, spliceAt(base, offset, delCount, content, undefined, undefined, pid(peer, 900)));
  });
  const markArb = fc.record({
    from: fc.integer({ min: 0, max: n }),
    span: fc.integer({ min: 0, max: n }),
    type: fc.constantFrom(...MARK_TYPES),
    remove: fc.boolean(),
  }).map(({ from, span, type, remove }) => {
    const a = Math.min(from, n), b = Math.min(from + span, n);
    const lo = Math.min(a, b), hi = Math.max(a, b);
    const id = pid(peer, 100); // distinct from any splice-inserted position id
    const change = remove
      ? removeMark(base, lo, hi, type, id)
      : addMark(base, lo, hi, type, id, type === "link" ? "u" : true);
    return tx({ origin: peer, peer }, change);
  });
  return n === 0 ? spliceArb : fc.oneof(spliceArb, markArb);
};

export const arbConcurrentPair = (base: Doc): fc.Arbitrary<[Transaction, Transaction]> =>
  fc.tuple(arbEditFor(base, "a"), arbEditFor(base, "b"));

// A base doc holding one editable-slot island and one small table island.
export const arbIslandBase: fc.Arbitrary<Doc> = fc.constant(
  doc(
    island(pid("base", 0), "figure", {}, { body: doc(text(pid("bodybase", 0), "abcd")) }),
    // 3 rows x 3 cols so remove/add-after can target a MIDDLE anchor (the id-list divergence
    // shape the 1x2 base could never reach — see the Slice 5 final review).
    tableIsland(pid("base", 1), [pid("row", 0), pid("row", 1), pid("row", 2)], [pid("col", 0), pid("col", 1), pid("col", 2)], {
      [cellKey(pid("row", 0), pid("col", 0))]: doc(text(pid("cell", 0), "A")),
      [cellKey(pid("row", 1), pid("col", 1))]: doc(text(pid("cell", 1), "B")),
    }),
  ),
);

const arbSlotEdit = (base: Doc, peer: string): fc.Arbitrary<Transaction> =>
  fc.record({ at: fc.integer({ min: 0, max: 4 }), ins: fc.stringMatching(/^[A-Z]{1,2}$/) }).map(({ at, ins }) => {
    const bodyGuess = doc(text(pid("bodybase", 0), "abcd"));
    const path: Path = [{ islandId: pid("base", 0), slotId: "body" }];
    return tx({ origin: peer, peer }, { ...spliceAt(bodyGuess, Math.min(at, 4), 0, [text(pid(peer, counterAbove(base)), ins)]), path });
  });

const arbTableEdit = (peer: string): fc.Arbitrary<Transaction> =>
  fc.oneof(
    fc.constant(tx({ origin: peer, peer }, addRow(pid("base", 1), pid(peer, 50), pid("row", 0)))),
    fc.constant(tx({ origin: peer, peer }, addColumn(pid("base", 1), pid(peer, 51), pid("col", 0)))),
    // livenessId: a per-peer counter namespaced away from the add ids above (52/53).
    fc.constant(tx({ origin: peer, peer }, removeColumn(pid("base", 1), pid("col", 1), pid(peer, 52)))),
    fc.constant(tx({ origin: peer, peer }, removeRow(pid("base", 1), pid("row", 0), pid(peer, 53)))),
  );

export const arbIslandPair = (base: Doc): fc.Arbitrary<[Transaction, Transaction]> =>
  fc.tuple(fc.oneof(arbSlotEdit(base, "a"), arbTableEdit("a")), fc.oneof(arbSlotEdit(base, "b"), arbTableEdit("b")));

// A base doc with a few markers whose parents are randomly wired (often weird: orphans,
// cycles, self-parents, or parents that violate containment) — the risk surface for
// projection's correction logic.
export const arbMarkerBase: fc.Arbitrary<Doc> = fc.array(
  fc.record({
    type: fc.constantFrom("paragraph", "heading", "list", "list-item", "blockquote"),
    parentIdx: fc.integer({ min: -1, max: 3 }),
    orphan: fc.integer({ min: 0, max: 4 }), // ~20% -> a dangling-id parent (stresses orphaned-parent)
    t: fc.stringMatching(/^[a-z]{0,3}$/),
  }),
  { minLength: 1, maxLength: 4 },
).map((specs) => {
  const runs: Run[] = [];
  let c = 0;
  const markerIds: PositionId[] = specs.map((_, i) => pid("m", i));
  specs.forEach((s, i) => {
    const wired = s.parentIdx >= 0 && s.parentIdx < specs.length && s.parentIdx !== i ? markerIds[s.parentIdx] : undefined;
    // occasionally point at a non-existent marker so the orphaned-parent correction is exercised
    const parent = s.orphan === 0 ? pid("ghost", 99) : wired;
    runs.push(marker(markerIds[i]!, s.type, {}, parent));
    if (s.t) { runs.push(text(pid("t", c), s.t)); c += s.t.length; }
  });
  return doc(...runs);
});

// Concurrent turnInto/indent edits from one peer against `base`'s markers. `indent`
// targets are allowed to be the marker's own current index or any other marker (or
// "root"), so self-parenting and cross-cycles are reachable via indent, not just via
// the base's random wiring.
const arbBlockEdit = (peer: string, base: Doc): fc.Arbitrary<Transaction> => {
  const markerIds = [...base.store.runs()].filter((r) => r.kind === "marker").map((r) => (r as { id: PositionId }).id);
  if (markerIds.length === 0) return fc.constant(tx({ origin: peer, peer }, spliceAt(base, 0, 0, [text(pid(peer, counterAbove(base)), "Z")])));
  return fc.record({
    mi: fc.nat({ max: markerIds.length - 1 }),
    kind: fc.constantFrom("turn", "indent"),
    bt: fc.constantFrom("paragraph", "heading", "list-item"),
    pi: fc.integer({ min: -1, max: markerIds.length - 1 }),
  }).map(({ mi, kind, bt, pi }) => {
    const mid = markerIds[mi]!;
    const change = kind === "turn"
      ? turnInto(base, mid, bt, pid(peer, 20))
      : indent(base, mid, pi < 0 ? "root" : markerIds[pi]!, pid(peer, 21));
    return tx({ origin: peer, peer }, change);
  });
};

export const arbMarkerPair = (base: Doc): fc.Arbitrary<[Transaction, Transaction]> =>
  fc.tuple(arbBlockEdit("a", base), arbBlockEdit("b", base));

// A base built by interleaving inserts from >=3 peers so positions from different
// peers are adjacent in document order (the cross-peer re-anchor risk surface).
export const arbMultiPeerBase: fc.Arbitrary<Doc> = fc.array(
  fc.record({ peer: fc.constantFrom("p", "q", "r"), ch: fc.stringMatching(/^[a-z]$/) }),
  { minLength: 1, maxLength: 8 },
).map((cells) => {
  const runs = cells.filter((c) => c.ch).map((c, i) => text(pid(c.peer, i), c.ch));
  return doc(...runs);
});

// Deletion-heavy edit: delete a range and/or insert after an arbitrary existing position.
const arbCrossEdit = (base: Doc, peer: string): fc.Arbitrary<Transaction> => {
  const n = positionCount(base);
  return fc.record({ at: fc.integer({ min: 0, max: n }), del: fc.integer({ min: 0, max: Math.min(4, n) }), ins: fc.stringMatching(/^[A-Z]{0,2}$/) })
    .map(({ at, del, ins }) => {
      const off = Math.min(at, n), delCount = Math.min(del, n - off);
      const content = ins.length ? [text(pid(peer, counterAbove(base)), ins)] : undefined;
      return tx({ origin: peer, peer }, spliceAt(base, off, delCount, content, undefined, undefined, pid(peer, 900)));
    });
};

export const arbCrossPair = (base: Doc): fc.Arbitrary<[Transaction, Transaction]> =>
  fc.tuple(arbCrossEdit(base, "s"), arbCrossEdit(base, "t"));

// Three peers each insert a distinct multi-char block at the SAME offset. Convergence alone
// only asserts all three orders agree; this is the shape that lets them agree on interleaved
// garbage ("HWeolrllod") — nonInterleaving in properties.ts asserts each block stays contiguous.
export const arbCoincidentInsertTriple = (base: Doc): fc.Arbitrary<[Transaction, Transaction, Transaction]> => {
  const n = positionCount(base);
  const c = counterAbove(base);
  return fc.record({ at: fc.integer({ min: 0, max: n }) }).map(({ at }) => {
    const off = Math.min(at, n);
    return [
      tx({ origin: "a", peer: "a" }, spliceAt(base, off, 0, [text(pid("a", c), "AAA")])),
      tx({ origin: "b", peer: "b" }, spliceAt(base, off, 0, [text(pid("b", c), "BBB")])),
      tx({ origin: "c", peer: "c" }, spliceAt(base, off, 0, [text(pid("c", c), "CCC")])),
    ];
  });
};

// Forces the two id-list structural-concurrency shapes at highest divergence risk:
// (a) both peers add a row/column after the SAME existing anchor; (b) one peer deletes the
// anchor while the other concurrently inserts after that same (now possibly-dead) anchor.
export const arbTableStressPair = (_base: Doc): fc.Arbitrary<[Transaction, Transaction]> => {
  // Anchor at a MIDDLE element (row:1 / col:1) so the removed anchor has a survivor after it,
  // and insert ids use peer "zz" (sorts AFTER "row"/"col") so insertOrdered stops right after
  // the anchor rather than appending — the exact shape that diverged pre-id-list-tombstones.
  const rowAfter = fc.constantFrom(pid("row", 0), pid("row", 1), pid("row", 2));
  const colAfter = fc.constantFrom(pid("col", 0), pid("col", 1), pid("col", 2));
  return fc.oneof(
    rowAfter.map((after): [Transaction, Transaction] => [
      tx({ origin: "a", peer: "a" }, addRow(pid("base", 1), pid("zz", 60), after)),
      tx({ origin: "b", peer: "b" }, addRow(pid("base", 1), pid("zz", 70), after)),
    ]),
    colAfter.map((after): [Transaction, Transaction] => [
      tx({ origin: "a", peer: "a" }, addColumn(pid("base", 1), pid("zz", 61), after)),
      tx({ origin: "b", peer: "b" }, addColumn(pid("base", 1), pid("zz", 71), after)),
    ]),
    fc.constant<[Transaction, Transaction]>([ // remove MIDDLE row anchor + concurrent add-after-it
      tx({ origin: "a", peer: "a" }, removeRow(pid("base", 1), pid("row", 1), pid("a", 64))),
      tx({ origin: "b", peer: "b" }, addRow(pid("base", 1), pid("zz", 62), pid("row", 1))),
    ]),
    fc.constant<[Transaction, Transaction]>([ // remove MIDDLE col anchor + concurrent add-after-it
      tx({ origin: "a", peer: "a" }, removeColumn(pid("base", 1), pid("col", 1), pid("a", 65))),
      tx({ origin: "b", peer: "b" }, addColumn(pid("base", 1), pid("zz", 63), pid("col", 1))),
    ]),
    fc.constant<[Transaction, Transaction]>([ // two peers remove DIFFERENT rows -> liveness register must converge
      tx({ origin: "a", peer: "a" }, removeRow(pid("base", 1), pid("row", 0), pid("a", 66))),
      tx({ origin: "b", peer: "b" }, removeRow(pid("base", 1), pid("row", 2), pid("b", 66))),
    ]),
    fc.constant<[Transaction, Transaction]>([ // two peers remove DIFFERENT columns
      tx({ origin: "a", peer: "a" }, removeColumn(pid("base", 1), pid("col", 0), pid("a", 67))),
      tx({ origin: "b", peer: "b" }, removeColumn(pid("base", 1), pid("col", 2), pid("b", 67))),
    ]),
  );
};

// Undo/redo op family for the delivery survey: [localEdit, undo-counter-tx, remoteEdit].
// The undo tx is obtained the REAL way — commit `localEdit` to a throwaway History for
// peer "a", then call `undo` on the post-edit doc — so it carries whatever counter-ids /
// re-inserted content the actual undo engine produces (not a hand-rolled inverse). This is
// the shape where rawDeliver's dep-buffering on the undo tx's ids (it deletes localEdit's
// inserted ids and/or re-inserts deleted content after a captured anchor) can bite: raw
// delivery must buffer the undo tx until `localEdit`'s ids are present, while a concurrent
// remoteEdit from peer "b" is free to interleave anywhere causal order allows.
export const arbUndoTriple = (base: Doc): fc.Arbitrary<[Transaction, Transaction, Transaction]> =>
  fc.tuple(arbEditFor(base, "a"), arbEditFor(base, "b")).map(([localEdit, remoteEdit]) => {
    const afterLocal = apply(base, localEdit);
    const h = commit(emptyHistory("a"), localEdit, base);
    const alloc = createAllocator("a", 1_000_000);
    const { history: h2 } = undo(h, afterLocal, alloc, 0);
    const undoEntry = h2.log[h2.log.length - 1]!; // the freshly-appended "undo" entry (or unchanged tail if a no-op)
    return [localEdit, undoEntry.tx, remoteEdit];
  });

// Revive family (Task 8): probes the liveness LWW register specifically. The register compares
// by `stampCompare` — clock first, then peer, then counter — and these chains are built
// CLOCKLESS (every stamp at clock 0), so the comparison falls through to the name: a same-peer
// chain is exact (monotonic counters), but a cross-peer race is decided by PEER NAME, not
// causal recency. (With engine clocks, causal recency decides; see clock-reachability.test.ts.)
// Both required chains build
// the revive op the REAL way: commit a delete to a throwaway per-peer History, apply it,
// then `undo` — the appended entry's `.tx` is the actual engine-produced revive splice
// (same ids, LWW livenessId from the History's own allocator), exactly like `arbUndoTriple`.
//
// Peer names are drawn from both sides of the alphabet so the cross-peer chain exercises
// BOTH orderings of the asymmetry: a cross-peer delete whose peer name outranks the
// revive's peer (e.g. "z" over "a") as well as one that is outranked by it (e.g. "a" over
// "z") — the latter is the case where a causally-later delete could lose the LWW race to an
// earlier revive purely because of peer-name ordering.
const REVIVE_PEER_PAIRS: readonly [string, string][] = [["a", "b"], ["b", "a"], ["a", "z"], ["z", "a"]];

// (a) SAME-PEER delete -> revive -> delete: one peer deletes position p, undoes (reviving p
// in place via the real engine), then deletes p again. All three ops share one peer, so their
// (peer, counter) ids are monotonically increasing and the name/counter tiebreak resolves the chain exactly
// regardless of delivery order — this is the control case (no cross-peer asymmetry possible).
export const arbSamePeerDeleteReviveDelete = (base: Doc): fc.Arbitrary<[Transaction, Transaction, Transaction]> => {
  const n = positionCount(base);
  return fc.record({ at: fc.integer({ min: 0, max: n - 1 }), peer: fc.constantFrom("a", "z") }).map(({ at, peer }) => {
    const targetId = positionIdAt(base, at);
    const t1 = tx({ origin: peer, peer }, spliceAt(base, at, 1, undefined, undefined, undefined, pid(peer, 900)));
    const afterT1 = apply(base, t1);
    const h = commit(emptyHistory(peer), t1, base);
    const alloc = createAllocator(peer, 1_000_000);
    const { history: h2 } = undo(h, afterT1, alloc, 0);
    const t2 = h2.log[h2.log.length - 1]!.tx; // the real revive tx (same peer, higher counter)
    const afterT2 = apply(afterT1, t2);
    const off2 = offsetOf(afterT2, targetId)!; // targetId is live again post-revive
    const t3 = tx({ origin: peer, peer }, spliceAt(afterT2, off2, 1, undefined, undefined, undefined, alloc.alloc(1)[0]!));
    return [t1, t2, t3];
  });
};

// (b) CROSS-PEER causally-later delete: peer A deletes p, undoes (revives p, real engine),
// then a DIFFERENT peer B deletes p, built against the post-revive doc — so B's delete
// observes the revived state and is causally LATER than the revive. `causalOrders` still
// treats A and B as freely interleavable (it only preserves PER-peer order), so the survey
// exercises delivery orders that nominally place B's delete before A's revive too; `rawDeliver`
// buffers strictly on id PRESENCE (not liveness), so B's delete is never actually blocked by
// A's revive — this is exactly the shape where the register's order-freeness (or lack of it)
// gets tested for real.
export const arbCrossPeerReviveThenDelete = (base: Doc): fc.Arbitrary<[Transaction, Transaction, Transaction]> => {
  const n = positionCount(base);
  return fc.record({ at: fc.integer({ min: 0, max: n - 1 }), pair: fc.constantFrom(...REVIVE_PEER_PAIRS) }).map(({ at, pair }) => {
    const [revivePeer, deletePeer] = pair;
    const targetId = positionIdAt(base, at);
    const t1 = tx({ origin: revivePeer, peer: revivePeer }, spliceAt(base, at, 1, undefined, undefined, undefined, pid(revivePeer, 900)));
    const afterT1 = apply(base, t1);
    const h = commit(emptyHistory(revivePeer), t1, base);
    const alloc = createAllocator(revivePeer, 1_000_000);
    const { history: h2 } = undo(h, afterT1, alloc, 0);
    const t2 = h2.log[h2.log.length - 1]!.tx; // the real revive tx (peer A)
    const afterT2 = apply(afterT1, t2);
    const off2 = offsetOf(afterT2, targetId)!;
    // DIFFERENT peer, causally later (built against the post-revive doc).
    const t3 = tx({ origin: deletePeer, peer: deletePeer }, spliceAt(afterT2, off2, 1, undefined, undefined, undefined, pid(deletePeer, 900)));
    return [t1, t2, t3];
  });
};

// --- Table-spans fuzz corpus (Task 4): merge/unmerge convergence + the tiling invariant.
//
// A 4x4 table island (ids fixed -- the base's SHAPE, not its ids, is what's under test) seeded
// with TWO merges in disjoint corners (a 2x1 at rows 0-1/col 0, a 1x2 at row 2/cols 2-3) via
// REAL mergeCells transactions (not applyTableChange directly, so the base goes through the
// same apply() path the concurrent ops below do). Seeding non-trivial merges up front means the
// concurrent-op corpus below must interact with EXISTING merges -- re-merge (overlap), cross a
// seeded span's boundary (overlap), remove a seeded anchor (anchor-promoted), remove a seeded
// merge's only row/col (dropped-empty), insert between a seeded span's rows/cols (dissolved-
// split) -- rather than only ever exercising the clean, degeneracy-free case.
const TS_ROWS = [pid("row", 0), pid("row", 1), pid("row", 2), pid("row", 3)] as const;
const TS_COLS = [pid("col", 0), pid("col", 1), pid("col", 2), pid("col", 3)] as const;
export const TABLE_SPANS_ISLAND: PositionId = pid("base", 1);
export const TABLE_SPANS_SEED_MERGE_IDS: readonly PositionId[] = [pid("seed", 1), pid("seed", 2)];

export const arbTableSpansBase: fc.Arbitrary<Doc> = fc.constant(
  (() => {
    const base = doc(
      tableIsland(TABLE_SPANS_ISLAND, [...TS_ROWS], [...TS_COLS], {
        [cellKey(TS_ROWS[0], TS_COLS[0])]: doc(text(pid("cellbase", 0), "A")),
        [cellKey(TS_ROWS[1], TS_COLS[1])]: doc(text(pid("cellbase", 1), "B")),
        [cellKey(TS_ROWS[2], TS_COLS[2])]: doc(text(pid("cellbase", 2), "C")),
      }),
    );
    const seed = (id: PositionId, anchorRow: PositionId, anchorCol: PositionId, rows: readonly PositionId[], cols: readonly PositionId[]): Transaction =>
      tx({ origin: "seed", peer: "seed" }, mergeCells(TABLE_SPANS_ISLAND, id, anchorRow, anchorCol, rows, cols));
    const withM1 = apply(base, seed(TABLE_SPANS_SEED_MERGE_IDS[0]!, TS_ROWS[0], TS_COLS[0], [TS_ROWS[0], TS_ROWS[1]], [TS_COLS[0]]));
    return apply(withM1, seed(TABLE_SPANS_SEED_MERGE_IDS[1]!, TS_ROWS[2], TS_COLS[2], [TS_ROWS[2]], [TS_COLS[2], TS_COLS[3]]));
  })(),
);

// Small sub-rectangle candidates for a concurrent mergeCells op, deliberately chosen to
// interact with the seeded merges above (exact re-merge, crossing a seeded span's boundary) as
// well as clean disjoint corners -- biases the corpus toward real degeneracies (overlaps) rather
// than relying on luck. Index 4 (rows 1-2 x cols 1-2) is ADDITIONALLY split-prone: a concurrent
// addRow-after-row1 or addColumn-after-col1 lands strictly INSIDE its span, which is exactly the
// dissolved-split shape (a live row/col landing between two merged rows/cols that are NOT part
// of the merge) -- weighted up below so that combination is reliably reached, not left to luck.
const TS_MERGE_RECTS: readonly { rows: readonly PositionId[]; cols: readonly PositionId[] }[] = [
  { rows: [TS_ROWS[0], TS_ROWS[1]], cols: [TS_COLS[0]] },              // == seed merge 1 (re-merge, different id -> overlap)
  { rows: [TS_ROWS[0]], cols: [TS_COLS[0], TS_COLS[1]] },              // crosses seed 1's anchor cell -> overlap
  { rows: [TS_ROWS[2]], cols: [TS_COLS[2], TS_COLS[3]] },              // == seed merge 2 -> overlap
  { rows: [TS_ROWS[2], TS_ROWS[3]], cols: [TS_COLS[2]] },              // crosses seed 2 -> overlap
  { rows: [TS_ROWS[1], TS_ROWS[2]], cols: [TS_COLS[1], TS_COLS[2]] },  // spans across both seeds' territory -- split-prone (see above)
  { rows: [TS_ROWS[1]], cols: [TS_COLS[1]] },                          // disjoint single cell
  { rows: [TS_ROWS[3]], cols: [TS_COLS[3]] },                          // disjoint corner
];
const TS_SPLIT_PRONE_RECT_IDX = 4;

// One peer's table-spans op, drawn from the full {mergeCells, unmergeCells, addRow,
// addColumn, removeRow, removeColumn} set. mergeCells/removeRow/removeColumn/unmergeCells ids
// are `pid(peer, ...)`: the PEER field alone keeps peer "a"'s and peer "b"'s ids distinct
// regardless of counter overlap (pidEquals compares both fields). addRow/addColumn ids instead
// use peer "zz" (with a per-caller counter offset to avoid a same-peer clash across the two
// concurrent calls below) -- insertOrdered breaks ties by ascending pidCompare, which
// is peer-first, so an inserted id must sort AFTER "row"/"col" or insertOrdered walks it past
// every subsequent row/col id and it lands at the END of the list instead of right after
// `after` (see arbTableStressPair above, same trick) -- without this, addRow-after-row1 could
// never actually land BETWEEN two merged rows, and dissolved-split would never fire.
//
// mergeCells/addRow/addColumn are weighted up (relative to unmerge/removeRow/removeColumn), and
// within them the split-prone rectangle / row1 / col1 choices are weighted up further: the
// dissolved-split degeneracy needs a SPECIFIC pair of concurrent choices (one peer merges rows
// 1-2 x cols 1-2, the other inserts right after row1 or col1) to land in the SAME run, and a flat
// uniform draw makes that joint event too rare to show up reliably across a bounded numRuns.
const arbTableSpansOp = (peer: string, insertCounterBase: number): fc.Arbitrary<Transaction> => {
  const mergeArb = fc.oneof(
    { weight: 3, arbitrary: fc.constant(TS_SPLIT_PRONE_RECT_IDX) },
    { weight: 4, arbitrary: fc.nat({ max: TS_MERGE_RECTS.length - 1 }) },
  ).map((i) => {
    const { rows, cols } = TS_MERGE_RECTS[i]!;
    return tx({ origin: peer, peer }, mergeCells(TABLE_SPANS_ISLAND, pid(peer, 500 + i), rows[0]!, cols[0]!, rows, cols));
  });
  // Targets an EXISTING seed merge id -- the only merge ids this peer knows about without
  // having seen the other peer's (concurrent) mergeCells -- so unmerge races against either a
  // concurrent re-merge of the same rectangle or a concurrent structural edit through it.
  // livenessId: per-call peer counters offset well past insertCounterBase/addRow/addColumn's
  // ids (600/601 or 700/701) so remove/unmerge livenessIds never collide with an insert id.
  const unmergeArb = fc.constantFrom(...TABLE_SPANS_SEED_MERGE_IDS).map((id) =>
    tx({ origin: peer, peer }, unmergeCells(TABLE_SPANS_ISLAND, id, pid(peer, insertCounterBase + 10))));
  const addRowArb = fc.oneof(
    { weight: 3, arbitrary: fc.constant<PositionId>(TS_ROWS[1]) },
    { weight: 2, arbitrary: fc.oneof(fc.constantFrom(...TS_ROWS), fc.constant("start" as const)) },
  ).map((after) => tx({ origin: peer, peer }, addRow(TABLE_SPANS_ISLAND, pid("zz", insertCounterBase), after)));
  const addColumnArb = fc.oneof(
    { weight: 3, arbitrary: fc.constant<PositionId>(TS_COLS[1]) },
    { weight: 2, arbitrary: fc.oneof(fc.constantFrom(...TS_COLS), fc.constant("start" as const)) },
  ).map((after) => tx({ origin: peer, peer }, addColumn(TABLE_SPANS_ISLAND, pid("zz", insertCounterBase + 1), after)));
  const removeRowArb = fc.constantFrom(...TS_ROWS).map((id) => tx({ origin: peer, peer }, removeRow(TABLE_SPANS_ISLAND, id, pid(peer, insertCounterBase + 11))));
  const removeColumnArb = fc.constantFrom(...TS_COLS).map((id) => tx({ origin: peer, peer }, removeColumn(TABLE_SPANS_ISLAND, id, pid(peer, insertCounterBase + 12))));
  return fc.oneof(
    { weight: 3, arbitrary: mergeArb },
    { weight: 1, arbitrary: unmergeArb },
    { weight: 2, arbitrary: addRowArb },
    { weight: 2, arbitrary: addColumnArb },
    { weight: 1, arbitrary: removeRowArb },
    { weight: 1, arbitrary: removeColumnArb },
  );
};

// A concurrent pair of table-spans ops from peers "a"/"b" against `arbTableSpansBase`. Insert
// counter bases (600 vs 700) keep the two calls' "zz"-peer addRow/addColumn ids from clashing.
export const arbTableSpansPair: fc.Arbitrary<[Transaction, Transaction]> =
  fc.tuple(arbTableSpansOp("a", 600), arbTableSpansOp("b", 700));

// --- Arbitrary clocks on concurrent transactions (causal clock, Task 8).
//
// Opt-in, so every existing corpus keeps drawing exactly the transactions it always drew. A
// clock is absent (the meta key left out), 0, or a small value, so equal clocks between the two
// sides of a pair are common and the name tiebreak is exercised as often as the clock itself.
// Only for transactions built against the SAME base: on a causal chain a later op carrying a
// lower clock legitimately loses, which is not a convergence question.
export const arbClock: fc.Arbitrary<number | undefined> = fc.option(fc.nat({ max: 3 }), { nil: undefined, freq: 3 });

export const withClockMeta = (t: Transaction, clock: number | undefined): Transaction =>
  clock === undefined ? t : { ...t, meta: { ...t.meta, clock } };

export const arbClockedPair = (pair: fc.Arbitrary<[Transaction, Transaction]>): fc.Arbitrary<[Transaction, Transaction]> =>
  fc.tuple(pair, arbClock, arbClock).map(([[t1, t2], c1, c2]) => [withClockMeta(t1, c1), withClockMeta(t2, c2)]);

// --- clockReachability scenario (causal clock, Task 8).
//
// One fixed base holding every target, so the generated transactions only WRITE registers over
// positions and islands that already exist: every delivery order is causally valid.
//   offsets 0..3  "mmmm"  mark targets (never deleted, so their live offsets never move)
//   offset  4     "|"     separator, never written
//   offsets 5..8  "llll"  text-liveness targets (delete / revive)
//   then a 2x2 table island (row/column liveness) and a comment-thread island (resolved).
// Islands sit last so they never shift a text offset.
const CR_MARKS = [0, 1, 2, 3] as const;
const CR_LIVE = [5, 6, 7, 8] as const;
const CR_TABLE: PositionId = pid("base", 9);
const CR_COMMENT: PositionId = pid("base", 10);
const CR_ROWS = [pid("row", 0), pid("row", 1)] as const;
const CR_COLS = [pid("col", 0), pid("col", 1)] as const;
const CR_MARK_TYPES = ["link", "bold"] as const;
type CrMarkType = (typeof CR_MARK_TYPES)[number];
// Peers the base's own ids are filed under — a writer may not share a name with them.
const CR_RESERVED = new Set(["base", "row", "col", "cbody"]);

export const clockReachabilityBase: Doc = doc(
  text(pid("base", 0), "mmmm|llll"),
  tableIsland(CR_TABLE, [...CR_ROWS], [...CR_COLS]),
  commentThreadIsland(CR_COMMENT, doc(text(pid("cbody", 0), "c"))),
);

// Peer names are arbitrary non-empty, well-formed strings. A tiny alphabet makes prefixes
// ("a" vs "ab"), case ("A" vs "a") and astral characters common; the wider draw keeps the
// space genuinely open. Unique, so "the lowest-named peer" is one peer.
const arbPeerName: fc.Arbitrary<string> = fc.oneof(
  fc.string({ unit: fc.constantFrom("a", "b", "A", "Z", "_", "é", "𝒳"), minLength: 1, maxLength: 3 }),
  fc.string({ unit: "grapheme", minLength: 1, maxLength: 6 }),
).filter((s) => !CR_RESERVED.has(s));

type CrWrite =
  | { readonly kind: "live"; readonly i: number; readonly dead: boolean }
  | { readonly kind: "mark"; readonly type: CrMarkType; readonly lo: number; readonly len: number; readonly remove: boolean }
  | { readonly kind: "row"; readonly i: number; readonly dead: boolean }
  | { readonly kind: "col"; readonly i: number; readonly dead: boolean }
  | { readonly kind: "resolved"; readonly value: boolean };

const arbCrWrite: fc.Arbitrary<CrWrite> = fc.oneof(
  fc.record({ kind: fc.constant("live" as const), i: fc.nat({ max: CR_LIVE.length - 1 }), dead: fc.boolean() }),
  fc.record({
    kind: fc.constant("mark" as const), type: fc.constantFrom(...CR_MARK_TYPES),
    lo: fc.nat({ max: CR_MARKS.length - 1 }), len: fc.integer({ min: 1, max: CR_MARKS.length }), remove: fc.boolean(),
  }),
  fc.record({ kind: fc.constant("row" as const), i: fc.nat({ max: CR_ROWS.length - 1 }), dead: fc.boolean() }),
  fc.record({ kind: fc.constant("col" as const), i: fc.nat({ max: CR_COLS.length - 1 }), dead: fc.boolean() }),
  fc.record({ kind: fc.constant("resolved" as const), value: fc.boolean() }),
);

const linkValue = (peer: string, counter: number): string => `${peer}#${counter}`;

// Every write's id is `pid(peer, counter)` with a counter unique across the scenario, so no two
// writes share an identity and the winner is decided by the register, never by a duplicate.
const buildCrWrite = (w: CrWrite, peer: string, counter: number, clock: number): Transaction => {
  const id = pid(peer, counter);
  const meta = { origin: peer, peer, clock };
  const b = clockReachabilityBase;
  switch (w.kind) {
    case "live": {
      const at = CR_LIVE[w.i]!;
      return tx(meta, w.dead ? spliceAt(b, at, 1, undefined, undefined, undefined, id) : revive(b, [pid("base", at)], id));
    }
    case "mark": {
      const hi = Math.min(w.lo + w.len, CR_MARKS.length);
      return tx(meta, w.remove
        ? removeMark(b, w.lo, hi, w.type, id)
        : addMark(b, w.lo, hi, w.type, id, w.type === "link" ? linkValue(peer, counter) : true));
    }
    case "row": return tx(meta, w.dead ? removeRow(CR_TABLE, CR_ROWS[w.i]!, id) : reviveRow(CR_TABLE, CR_ROWS[w.i]!, id));
    case "col": return tx(meta, w.dead ? removeColumn(CR_TABLE, CR_COLS[w.i]!, id) : reviveColumn(CR_TABLE, CR_COLS[w.i]!, id));
    case "resolved": return tx(meta, setResolved(CR_COMMENT, id, w.value));
  }
};

const islandIn = (d: Doc, id: PositionId): IslandRun => {
  const r = [...d.store.runs()].find((x): x is IslandRun => x.kind === "island" && x.id.peer === id.peer && x.id.counter === id.counter);
  if (!r) throw new Error(`clockReachability: island ${id.peer}:${id.counter} missing`);
  return r;
};

// The liveness stamp the store holds for base position `counter` (runs are RLE, so find the run
// whose id range covers it).
const livenessStampAt = (d: Doc, counter: number): unknown => {
  for (const r of d.store.runs()) {
    if (r.kind === "text" && r.startId.peer === "base" && counter >= r.startId.counter && counter < r.startId.counter + r.text.length)
      return r.livenessId ?? null;
  }
  throw new Error(`clockReachability: base position ${counter} missing`);
};

export interface ClockReachabilityScenario {
  readonly peers: readonly string[];
  readonly lowest: string;
  readonly causal: readonly Transaction[];
  readonly delivery: readonly Transaction[];
  readonly probes: readonly RegisterProbe[];
}

const crFinalsArb = fc.record({
  live: fc.array(fc.boolean(), { minLength: CR_LIVE.length, maxLength: CR_LIVE.length }),
  marks: fc.array(fc.boolean(), { minLength: CR_MARK_TYPES.length, maxLength: CR_MARK_TYPES.length }), // true = remove
  rows: fc.array(fc.boolean(), { minLength: CR_ROWS.length, maxLength: CR_ROWS.length }),
  cols: fc.array(fc.boolean(), { minLength: CR_COLS.length, maxLength: CR_COLS.length }),
  resolved: fc.boolean(),
});

// 2-4 peers, a causal sequence of clocked writes (strictly increasing clocks, gaps allowed),
// then the lowest-named peer's write to EVERY target at max clock + 1, then a delivery order
// drawn by fast-check over the whole set — finals included, so a final can arrive first.
export const arbClockReachability: fc.Arbitrary<ClockReachabilityScenario> = fc.record({
  peers: fc.uniqueArray(arbPeerName, { minLength: 2, maxLength: 4 }),
  writes: fc.array(fc.record({ who: fc.nat(), gap: fc.nat({ max: 2 }), w: arbCrWrite }), { minLength: 1, maxLength: 12 }),
  finals: crFinalsArb,
}).chain(({ peers, writes, finals }) => {
  const lowest = [...peers].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0))[0]!; // the same `<` pidCompare uses
  const causal: Transaction[] = [];
  let clock = 0, counter = 0;
  for (const { who, gap, w } of writes) {
    clock += 1 + gap;
    causal.push(buildCrWrite(w, peers[who % peers.length]!, counter++, clock));
  }
  const top = clock + 1;
  const probes: RegisterProbe[] = [];
  const final = (w: CrWrite): PositionId => {
    const id = pid(lowest, counter);
    causal.push(buildCrWrite(w, lowest, counter++, top));
    return id;
  };
  const stamp = (id: PositionId): unknown => ({ ...id, clock: top });

  CR_LIVE.forEach((at, i) => {
    const dead = finals.live[i]!;
    const id = final({ kind: "live", i, dead });
    probes.push({ name: `text liveness of base:${at}`, read: (d) => isDeleted(d, pid("base", at)), expected: dead });
    probes.push({ name: `text liveness stamp of base:${at}`, read: (d) => livenessStampAt(d, at), expected: stamp(id) });
  });
  CR_MARK_TYPES.forEach((type, i) => {
    const remove = finals.marks[i]!;
    const id = final({ kind: "mark", type, lo: 0, len: CR_MARKS.length, remove });
    const value = remove ? null : type === "link" ? linkValue(lowest, id.counter) : true;
    probes.push({
      name: `${type} over the mark targets`,
      read: (d) => CR_MARKS.map((m) => attributesAt(d, offsetOf(d, pid("base", m))!)[type] ?? null),
      expected: CR_MARKS.map(() => value),
    });
  });
  CR_ROWS.forEach((row, i) => {
    const dead = finals.rows[i]!;
    const id = final({ kind: "row", i, dead });
    probes.push({ name: `row ${row.counter} liveness`, read: (d) => isRowDead(islandIn(d, CR_TABLE), row), expected: dead });
    probes.push({
      name: `row ${row.counter} liveness stamp`,
      read: (d) => (islandIn(d, CR_TABLE).props as unknown as TableProps).rowLiveness?.[pidKey(row)]?.livenessId ?? null,
      expected: stamp(id),
    });
  });
  CR_COLS.forEach((col, i) => {
    const dead = finals.cols[i]!;
    const id = final({ kind: "col", i, dead });
    probes.push({ name: `column ${col.counter} liveness`, read: (d) => isColDead(islandIn(d, CR_TABLE), col), expected: dead });
    probes.push({
      name: `column ${col.counter} liveness stamp`,
      read: (d) => (islandIn(d, CR_TABLE).props as unknown as TableProps).colLiveness?.[pidKey(col)]?.livenessId ?? null,
      expected: stamp(id),
    });
  });
  {
    const value = finals.resolved;
    const id = final({ kind: "resolved", value });
    const props = (d: Doc) => islandIn(d, CR_COMMENT).props as CommentProps;
    probes.push({ name: "comment resolved", read: (d) => props(d).resolved ?? false, expected: value });
    probes.push({ name: "comment resolvedBy", read: (d) => props(d).resolvedBy ?? null, expected: stamp(id) });
  }

  return fc.shuffledSubarray(causal, { minLength: causal.length, maxLength: causal.length })
    .map((delivery): ClockReachabilityScenario => ({ peers, lowest, causal, delivery, probes }));
});

// A structural transaction folds into the reading index at the cost of what it touches, not of
// the document's marker count. Counted, not timed: `debugFoldEntryVisits` counts the index entries
// `foldTxn` copies, derives or writes, for one transaction on records of 8 to 8,000 paragraphs.
import { expect, test } from "vitest";
import {
  apply, foldTxn, indent, marker, offsetOf, pid, recomputeIndex, retireMark, spliceAt, turnInto, tx,
  type Doc, type MarkChange, type Transaction,
} from "@zettel/model";
import { debugFoldEntryVisits, debugResetFoldEntryVisits } from "@zettel/model/testing";
import { buildAgedRecord, agedRecordBlockOffset } from "./aged-record.js";

const meta = { origin: "t", peer: "a" } as const;
const SIZES = [8, 80, 800, 8_000] as const;
const BOUND = 32;
const BIG = 1_000_000_000;

// The middle block's marker, and the one after it, of an aged record.
const markerAt = (d: Doc, index: number) => d.store.blockAt(agedRecordBlockOffset(index))!;

// Each shape: the document the index is built on, and the one transaction folded onto it.
const SHAPES: Record<string, (d: Doc, mid: number) => { start: Doc; txn: Transaction }> = {
  "Enter (a marker inserted)": (d, mid) => ({ start: d, txn: tx(meta, spliceAt(d, agedRecordBlockOffset(mid) + 10, 0, [marker(pid("enter", BIG), "paragraph")])) }),
  "join (a marker deleted)": (d, mid) => ({ start: d, txn: tx(meta, spliceAt(d, offsetOf(d, markerAt(d, mid))!, 1, undefined, undefined, undefined, pid("del", BIG))) }),
  "turn into a heading": (d, mid) => ({ start: d, txn: tx(meta, turnInto(d, markerAt(d, mid), "heading", pid("turn", BIG))) }),
  "indent under the block before": (d, mid) => ({ start: d, txn: tx(meta, indent(d, markerAt(d, mid), markerAt(d, mid - 1), pid("indent", BIG))) }),
  "retire a heading claim": (d, mid) => {
    const claim: MarkChange = turnInto(d, markerAt(d, mid), "heading", pid("turn", BIG));
    const start = apply(d, tx(meta, claim));
    return { start, txn: tx(meta, retireMark(claim.markOp, pid("retire", BIG))) };
  },
};

// KNOWN GAP: every fold copies the marker map and the retired set and re-derives every child count
// (8,000 paragraphs: about 16,000 entries per transaction; a retirement also sweeps every marker).
// The next commit makes the index persistent and these plain tests.
for (const [name, shape] of Object.entries(SHAPES)) {
  test.fails(`${name}: folds a bounded number of index entries at every size`, () => {
    const counts = SIZES.map((n) => {
      const { start, txn } = shape(buildAgedRecord(n), n >> 1);
      const state = recomputeIndex(start);
      debugResetFoldEntryVisits();
      foldTxn(state, txn);
      return { n, visits: debugFoldEntryVisits() };
    });
    for (const c of counts) expect(c.visits, `n=${c.n}: ${counts.map((x) => `${x.n}:${x.visits}`).join(" ")}`).toBeLessThanOrEqual(BOUND);
  });
}

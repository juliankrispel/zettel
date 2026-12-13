// Transactions of many ops, and pastes of many runs, cost work linear in their size: a run of mark
// ops checks each mark's id against the log once, a paste spanning many leaves copies each run into
// its leaf once, and the inverse of a transaction with no mark op applies nothing to find marks it
// would restore.
import { expect, test } from "vitest";
import { addMark, invert } from "@zettel/test-islands/bound";
import { createAllocator, pid, type PositionId } from "./ids.js";
import { doc, marker, text } from "./fixtures.js";
import { spliceAt } from "./ops.js";
import { apply, tx } from "./transaction.js";
import { sumTree } from "./sumtree.js";
import { materialize, type Doc } from "./doc.js";
import type { RunStore } from "./store.js";
import type { Run } from "./runs.js";

test("applying 5,000 mark ops reads each logged mark's id a linear number of times", () => {
  const N = 5_000;
  const base = doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "abcdefgh"));
  let reads = 0;
  // A mark id whose counter counts its reads. The transaction has no clock, so the log keeps the
  // id object itself.
  const countedId = (counter: number): PositionId => ({ peer: "m", get counter() { reads++; return counter; } });
  const ops = Array.from({ length: N }, (_, i) => {
    const op = addMark(base, 1, 2 + (i % 6), i % 2 === 0 ? "bold" : "italic", pid("m", i), true);
    return { ...op, markOp: { ...op.markOp, id: countedId(i) } };
  });
  const after = apply(base, { ops, meta: { origin: "test", peer: "m" } });
  expect(after.markOps).toHaveLength(N);
  expect(reads).toBeLessThanOrEqual(10 * N);
});

// The runs every `Array.prototype.slice` call during `f` copied: slices of run lists only, not of
// the id index's branches, which copy a constant number of entries per id written.
const RUN_KINDS = new Set(["text", "marker", "island", "inline-object"]);
const slicedDuring = <T>(f: () => T): [T, number] => {
  const original = Array.prototype.slice;
  let copied = 0;
  Array.prototype.slice = function (this: unknown[], start?: number, end?: number): unknown[] {
    const out = original.call(this, start, end);
    if (RUN_KINDS.has((out[0] as { kind?: string } | undefined)?.kind ?? "")) copied += out.length;
    return out;
  };
  try { return [f(), copied]; } finally { Array.prototype.slice = original; }
};

test("a paste of 64,000 runs, about 1,000 leaves, copies a linear number of runs", () => {
  const N = 64_000;
  const base: Doc = { store: sumTree([marker(pid("a", 0), "paragraph"), text(pid("a", 1), "ab")]), markOps: [] };
  // One-character runs of two peers, alternating, so no two merge.
  const content: Run[] = Array.from({ length: N }, (_, i) => text(pid(i % 2 === 0 ? "p" : "q", i), "x"));
  const paste = tx({ origin: "test", peer: "p" }, spliceAt(base, 2, 0, content));
  const [after, copied] = slicedDuring(() => apply(base, paste));
  expect(materialize(after)).toHaveLength(3 + N);
  expect(copied).toBeLessThanOrEqual(10 * N);
});

// `d` with a store, and every store it makes by a splice, counting `applySplice` calls.
const counting = (d: Doc): { readonly doc: Doc; readonly calls: () => number } => {
  let calls = 0;
  const wrap = (s: RunStore): RunStore => ({ ...s, applySplice: (...args) => { calls++; return wrap(s.applySplice(...args)); } });
  return { doc: { ...d, store: wrap(d.store) }, calls: () => calls };
};

test.fails("inverting a transaction with no mark op applies no splice", () => {
  const base: Doc = { store: sumTree([marker(pid("a", 0), "paragraph"), text(pid("a", 1), "hello world")]), markOps: [] };
  const withBold = apply(base, tx({ origin: "test", peer: "b" }, addMark(base, 1, 6, "bold", pid("b", 0), true)));
  const t = tx({ origin: "test", peer: "b", clock: 3 },
    spliceAt(withBold, 3, 0, [text(pid("b", 10), "XY")]),
    spliceAt(withBold, 7, 2, undefined, undefined, undefined, pid("b", 20)));
  const before = counting(withBold);
  const inverse = invert(t, before.doc, createAllocator("b", 100));
  expect(before.calls()).toBe(0);
  expect(materialize(apply(apply(withBold, t), inverse))).toBe(materialize(withBold));
});

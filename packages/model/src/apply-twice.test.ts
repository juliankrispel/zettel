// Applying the same transaction twice changes nothing, and the second apply says what it did not
// do: one `already-applied` skip for each insert and each mark change it refused, and nothing for a
// delete or a revive, which already land where they landed.
import { expect, test } from "vitest";
import { addMark, invert, removeMark } from "@zettel/test-islands/bound";
import { cellKey, tableIsland } from "@zettel/test-islands";
import { createAllocator, pid } from "./ids.js";
import { doc, marker, text } from "./fixtures.js";
import { revive, spliceAt, type Op } from "./ops.js";
import { indent, setIslandAttr, turnInto } from "./marks.js";
import { apply, tx, type Transaction } from "./transaction.js";
import { serialize } from "./serialize.js";
import { sumTree } from "./sumtree.js";
import { materialize, type Doc } from "./doc.js";
import type { Skip } from "./skip.js";

const base: Doc = doc(
  marker(pid("a", 0), "paragraph"), text(pid("a", 1), "hello world"),
  marker(pid("a", 20), "list-item"), text(pid("a", 21), "item"),
);
const t = (...ops: Op[]): Transaction => tx({ origin: "test", peer: "b", clock: 4 }, ...ops);
const cell = (peer: string, s: string): Doc => doc(marker(pid(peer, 0), "paragraph"), text(pid(peer, 1), s));
const [r0, c0] = [pid("b", 3), pid("b", 4)];
const withTable = apply(base, t(spliceAt(base, 12, 0, [marker(pid("b", 1), "paragraph"), tableIsland(pid("b", 2), [r0], [c0], { [cellKey(r0, c0)]: cell("x", "top") })])));
const cellPath = [{ islandId: pid("b", 2), slotId: cellKey(r0, c0) }];
const cellDoc = (d: Doc): Doc => {
  const run = [...d.store.runs()].find((r) => r.kind === "island")!;
  return run.kind === "island" ? run.slots[cellKey(r0, c0)]! : d;
};
const deleted = apply(base, t(spliceAt(base, 2, 3, undefined, undefined, undefined, pid("b", 50))));
const markThenUndo = (() => {
  const mark = t(addMark(base, 1, 6, "bold", pid("b", 60), true), spliceAt(base, 6, 0, [text(pid("b", 61), "!")]));
  return { before: apply(base, mark), inverse: invert(mark, base, createAllocator("b", 100)) };
})();

// [name, the doc before, the transaction]
const cases: [string, Doc, Transaction][] = [
  ["text insert", base, t(spliceAt(base, 3, 0, [text(pid("b", 1), "XY")]))],
  ["block insert", base, t(spliceAt(base, 12, 0, [marker(pid("b", 1), "paragraph"), text(pid("b", 2), "new block")]))],
  ["table insert", base, t(spliceAt(base, 12, 0, [marker(pid("b", 1), "paragraph"), tableIsland(pid("b", 2), [r0], [c0], { [cellKey(r0, c0)]: cell("x", "top") })]))],
  ["insert inside a cell", withTable, t(spliceAt(cellDoc(withTable), 2, 0, [text(pid("b", 30), "!")], undefined, cellPath))],
  ["mark add", base, t(addMark(base, 1, 6, "bold", pid("b", 10), true))],
  ["mark remove", apply(base, t(addMark(base, 1, 6, "bold", pid("b", 10), true))), t(removeMark(base, 1, 3, "bold", pid("b", 11)))],
  ["block-type change", base, t(turnInto(base, pid("a", 0), "heading", pid("b", 12)))],
  ["parent change", base, t(indent(base, pid("a", 20), pid("a", 0), pid("b", 13)))],
  ["block attr change", base, t(addMark(base, 12, 13, "checked", pid("b", 14), true))],
  ["island prop change", withTable, t(setIslandAttr(pid("b", 2), "caption", "a table", pid("b", 15)))],
  ["delete", base, t(spliceAt(base, 2, 3, undefined, undefined, undefined, pid("b", 50)))],
  ["revive", deleted, t(revive(deleted, [pid("a", 2), pid("a", 3)], pid("b", 51)))],
  ["undo inverse", markThenUndo.before, markThenUndo.inverse],
  ["mixed", base, t(
    spliceAt(base, 2, 2, [text(pid("b", 1), "LL")], undefined, undefined, pid("b", 5)),
    addMark(base, 6, 10, "italic", pid("b", 6), true),
    turnInto(base, pid("a", 20), "paragraph", pid("b", 7)),
  )],
];

// The ops a second apply refuses: each mark change and each splice that inserts.
const refusable = (txn: Transaction): number =>
  txn.ops.filter((op) => op.op === "mark" || (op.op === "splice" && (op.insert?.content.length ?? 0) > 0)).length;

for (const [name, before, txn] of cases) {
  test(`${name}: applying it twice is applying it once, and the second apply says so`, () => {
    const first: Skip[] = [];
    const once = apply(before, txn, (s) => first.push(s));
    expect(first, "fixture: the first apply is whole").toEqual([]);
    expect(serialize(once), "fixture: the first apply changes the document").not.toBe(serialize(before));
    const second: Skip[] = [];
    const twice = apply(once, txn, (s) => second.push(s));
    expect(serialize(twice)).toBe(serialize(once));
    expect(second.map((s) => s.code)).toEqual(Array(refusable(txn)).fill("already-applied"));
  });
}

test("the skip names the id it found", () => {
  const txn = t(spliceAt(base, 3, 0, [text(pid("b", 1), "XY")]), addMark(base, 1, 6, "bold", pid("b", 10), true));
  const second: Skip[] = [];
  apply(apply(base, txn), txn, (s) => second.push(s));
  expect(second.map((s) => s.detail)).toEqual([expect.stringContaining("b@1"), expect.stringContaining("b@10")]);
});

test("a mark whose id the doc holds under another clock is the same mark", () => {
  const mark = addMark(base, 1, 6, "bold", pid("b", 10), true);
  const once = apply(base, t(mark));
  const second: Skip[] = [];
  const again = apply(once, tx({ origin: "test", peer: "b", clock: 9 }, mark), (s) => second.push(s));
  expect(serialize(again)).toBe(serialize(once));
  expect(second.map((s) => s.code)).toEqual(["already-applied"]);
});

test("a mark op held twice in one transaction applies once, and the second is refused", () => {
  const mark = addMark(base, 1, 6, "bold", pid("b", 10), true);
  const other = addMark(base, 2, 4, "italic", pid("b", 11), true);
  const skips: Skip[] = [];
  const once = apply(base, t(mark, other));
  expect(serialize(apply(base, t(mark, other, mark), (s) => skips.push(s)))).toBe(serialize(once));
  expect(skips.map((s) => [s.code, s.detail])).toEqual([["already-applied", expect.stringContaining("b@10")]]);
  // The same, with a splice between the two.
  const typed = spliceAt(base, 3, 0, [text(pid("b", 20), "Z")]);
  const across: Skip[] = [];
  expect(serialize(apply(base, t(mark, typed, mark), (s) => across.push(s)))).toBe(serialize(apply(base, t(mark, typed))));
  expect(across.map((s) => s.code)).toEqual(["already-applied"]);
});

test("in one run of mark ops, a mark the log holds is refused and the new ones beside it apply, in order", () => {
  const held = addMark(base, 1, 6, "bold", pid("b", 10), true);
  const logged = apply(base, t(held));
  const before = addMark(base, 2, 4, "italic", pid("b", 11), true);
  const after = addMark(base, 3, 5, "underline", pid("b", 12), true);
  const skips: Skip[] = [];
  const out = apply(logged, t(before, held, after), (s) => skips.push(s));
  expect(skips.map((s) => [s.code, s.detail])).toEqual([["already-applied", expect.stringContaining("b@10")]]);
  expect(out.markOps.map((m) => m.id.counter)).toEqual([10, 11, 12]);
});

test("partial overlap: an insert some of whose ids the doc holds is refused whole; its deletes still apply", () => {
  // The doc holds b@5 alone (inserted by another op); this insert brings b@3..b@7, b@5 among them.
  const holding = apply(base, t(spliceAt(base, 1, 0, [text(pid("b", 5), "Q")])));
  const overlapping = spliceAt(holding, 8, 2, [text(pid("b", 3), "abcde")], undefined, undefined, pid("b", 40));
  const skips: Skip[] = [];
  const after = apply(holding, t(overlapping), (s) => skips.push(s));
  expect(skips.map((s) => s.code)).toEqual(["already-applied"]);
  expect(skips[0]!.detail).toContain("b@5");
  const deletesOnly = apply(holding, t({ ...overlapping, insert: undefined } as unknown as Op));
  expect(serialize(after)).toBe(serialize(deletesOnly));
  expect(serialize(after)).not.toContain("abcde");
});

// A doc of 2,000 one-character runs on the array store (as an island slot is), where each
// `offsetOf` is a scan of every run: a check that asked it once per pasted position cost ~40 ms
// for a 2,000-character paste.
const manyRuns = (): Doc => {
  const runs = [marker(pid("m", 0), "paragraph"), ...Array.from({ length: 1999 }, (_, i) => text(pid(i % 2 === 0 ? "p" : "q", 10 + i), "a"))];
  return doc(...runs);
};
const counting = (d: Doc): { doc: Doc; calls: () => number } => {
  let n = 0;
  const store = Object.create(d.store, { offsetOf: { value: (id: Parameters<Doc["store"]["offsetOf"]>[0]) => (n++, d.store.offsetOf(id)) } }) as Doc["store"];
  return { doc: { ...d, store }, calls: () => n };
};

test("a large paste asks the store where its ids are a bounded number of times, not once per position", () => {
  const d = manyRuns();
  const paste = t(spliceAt(d, 1000, 0, [text(pid("z", 1), "x".repeat(2000))]));
  const c = counting(d);
  const skips: Skip[] = [];
  const after = apply(c.doc, paste, (s) => skips.push(s));
  expect(skips).toEqual([]);
  expect(serialize(after)).toContain("x".repeat(2000));
  expect(c.calls()).toBeLessThan(10);
});

test("a large paste, re-sent or partly held, is still refused whole", () => {
  const d = manyRuns();
  const paste = t(spliceAt(d, 1000, 0, [text(pid("z", 1), "x".repeat(2000))]));
  const once = apply(d, paste);
  const second: Skip[] = [];
  expect(serialize(apply(once, paste, (s) => second.push(s)))).toBe(serialize(once));
  expect(second.map((s) => s.code)).toEqual(["already-applied"]);
  // Held only at z@1500, deep inside the paste's range.
  const holding = apply(d, t(spliceAt(d, 5, 0, [text(pid("z", 1500), "Q")])));
  const partial: Skip[] = [];
  const after = apply(holding, t(spliceAt(holding, 1000, 0, [text(pid("z", 1), "x".repeat(2000))])), (s) => partial.push(s));
  expect(partial.map((s) => s.code)).toEqual(["already-applied"]);
  expect(partial[0]!.detail).toContain("z@1500");
  expect(serialize(after)).toBe(serialize(holding));
});

test("a mid-size paste into a big sumtree doc asks per position and never walks the store's runs", () => {
  const big: Doc = { store: sumTree([marker(pid("m", 0), "paragraph"), ...Array.from({ length: 19999 }, (_, i) => text(pid(i % 2 === 0 ? "p" : "q", 10 + i), "a"))]), markOps: [] };
  let walks = 0;
  const store = Object.create(big.store, { runs: { value: () => { walks++; return big.store.runs(); } } }) as Doc["store"];
  const paste = t(spliceAt(big, 1000, 0, [text(pid("z", 1), "x".repeat(500))]));
  const skips: Skip[] = [];
  const after = apply({ ...big, store }, paste, (s) => skips.push(s));
  expect(skips).toEqual([]);
  expect(materialize(after)).toContain("x".repeat(500));
  expect(walks).toBe(0);
});

test("on the sumtree store too, a large paste re-sent is refused, and so is one re-sent after it was deleted", () => {
  const d: Doc = { store: sumTree([marker(pid("m", 0), "paragraph"), text(pid("p", 1), "ab")]), markOps: [] };
  const paste = t(spliceAt(d, 2, 0, [text(pid("z", 1), "x".repeat(200))]));
  const once = apply(d, paste);
  const again: Skip[] = [];
  expect(serialize(apply(once, paste, (s) => again.push(s)))).toBe(serialize(once));
  expect(again.map((s) => s.code)).toEqual(["already-applied"]);
  expect(materialize(once)).toBe(` ab${"x".repeat(200)}`);
  const gone = apply(once, t(spliceAt(once, 3, 200, undefined, undefined, undefined, pid("b", 90))));
  expect(materialize(gone), "fixture: the paste is deleted, its ids a tombstone").not.toContain("x");
  expect(serialize(gone)).toContain('"startId":{"counter":1,"peer":"z"}');
  const afterDelete: Skip[] = [];
  expect(serialize(apply(gone, paste, (s) => afterDelete.push(s)))).toBe(serialize(gone));
  expect(afterDelete.map((s) => s.code)).toEqual(["already-applied"]);
});

// A transaction written as a string and read back is the same transaction: applying the decoded copy
// gives the document applying the original gives, byte for byte.
import { expect, test } from "vitest";
import { addMark, invert, removeMark } from "@zettel/test-islands/bound";
import { tableIsland, cellKey } from "@zettel/test-islands";
import { pid, createAllocator } from "./ids.js";
import { doc, island, marker, text } from "./fixtures.js";
import { spliceAt, type Op } from "./ops.js";
import { turnInto } from "./marks.js";
import { apply, tx, type Transaction } from "./transaction.js";
import { decodeTransaction, encodeTransaction, serialize } from "./serialize.js";
import type { Doc } from "./doc.js";

const base: Doc = doc(
  marker(pid("a", 0), "paragraph"), text(pid("a", 1), "hello world"),
  marker(pid("a", 20), "list-item"), text(pid("a", 21), "item"),
);
const t = (peer: string, ...ops: Op[]): Transaction => tx({ origin: "test", peer, clock: 7 }, ...ops);

// Applying the decoded copy writes the same bytes as applying the original, and the encoding is
// stable: the decoded copy encodes to the same string.
const sameAfterRoundTrip = (before: Doc, original: Transaction): Doc => {
  const s = encodeTransaction(original);
  const decoded = decodeTransaction(s);
  expect(encodeTransaction(decoded)).toBe(s);
  const skips: unknown[] = [];
  const after = apply(before, original, (skip) => skips.push(skip));
  expect(skips, "fixture: the original applies whole").toEqual([]);
  expect(serialize(after), "fixture: the original changes the document").not.toBe(serialize(before));
  expect(serialize(apply(before, decoded))).toBe(serialize(after));
  return after;
};

const cell = (peer: string, s: string): Doc => doc(marker(pid(peer, 0), "paragraph"), text(pid(peer, 1), s));

test("a transaction inserting a table with filled cells round-trips", () => {
  const [r0, r1, c0] = [pid("r", 1), pid("r", 2), pid("c", 1)];
  const table = tableIsland(pid("b", 2), [r0, r1], [c0], { [cellKey(r0, c0)]: cell("x", "top"), [cellKey(r1, c0)]: cell("y", "bottom") });
  const after = sameAfterRoundTrip(base, t("b", spliceAt(base, 12, 0, [marker(pid("b", 1), "paragraph"), table])));
  expect(serialize(after)).toContain('"bottom"');
  // An edit inside a cell carries a path to the cell: typing, a mark and a delete there round-trip.
  const path = [{ islandId: pid("b", 2), slotId: cellKey(r0, c0) }];
  const inCell = (s: Doc, ops: (cellDoc: Doc) => Op) => {
    const run = [...s.store.runs()].find((r) => r.kind === "island")!;
    return t("b", ops(run.kind === "island" ? run.slots[cellKey(r0, c0)]! : s));
  };
  let d = sameAfterRoundTrip(after, inCell(after, (c) => spliceAt(c, 2, 0, [text(pid("b", 30), "!")], undefined, path)));
  d = sameAfterRoundTrip(d, inCell(d, (c) => addMark(c, 1, 3, "bold", pid("b", 31), true, path)));
  d = sameAfterRoundTrip(d, inCell(d, (c) => spliceAt(c, 1, 1, undefined, undefined, path, pid("b", 32))));
  expect(serialize(d)).toContain('"startId":{"counter":30,"peer":"b"},"text":"!"');
});

test("an island nested in a slot of an inserted island round-trips", () => {
  const inner = island(pid("i", 0), "figure", { alt: "x" }, { caption: cell("z", "deep") });
  const outer = island(pid("o", 0), "figure", {}, { caption: doc(marker(pid("q", 0), "paragraph"), inner) });
  const after = sameAfterRoundTrip(base, t("b", spliceAt(base, 12, 0, [outer])));
  expect(serialize(after)).toContain('"deep"');
});

test("text, marks, a block attribute, a block type, a delete, a revive and an undo inverse round-trip", () => {
  let d = base;
  d = sameAfterRoundTrip(d, t("b", spliceAt(d, 6, 0, [text(pid("b", 1), "big ")])));
  d = sameAfterRoundTrip(d, t("b", addMark(d, 1, 6, "bold", pid("b", 10), true), addMark(d, 7, 10, "link", pid("b", 11), "https://x.y")));
  d = sameAfterRoundTrip(d, t("b", removeMark(d, 1, 3, "bold", pid("b", 12))));
  d = sameAfterRoundTrip(d, t("b", addMark(d, 16, 17, "checked", pid("b", 13), true)));
  d = sameAfterRoundTrip(d, t("b", turnInto(d, pid("a", 0), "heading", pid("b", 14))));
  const del = t("c", spliceAt(d, 2, 3, undefined, undefined, undefined, pid("c", 1)));
  const deleted = sameAfterRoundTrip(d, del);
  sameAfterRoundTrip(deleted, t("d", { op: "splice", deleteIds: [], reviveIds: [pid("a", 1), pid("a", 2)], livenessId: pid("d", 1) }));
  sameAfterRoundTrip(deleted, invert(del, d, createAllocator("c", 100)));
});

test("a transaction's meta round-trips, undo group included", () => {
  const original = tx({ origin: "user", peer: "b", undoGroup: "g1", clock: 3 }, spliceAt(base, 1, 0, [text(pid("b", 1), "x")]));
  expect(decodeTransaction(encodeTransaction(original)).meta).toEqual(original.meta);
});

test("an op of a kind this version does not know passes through, so apply skips it as unknown-op and applies the rest", () => {
  const insert = spliceAt(base, 1, 0, [text(pid("b", 1), "x")]);
  const original = tx({ origin: "test", peer: "b" }, { op: "from-the-future", payload: { n: 1 } } as unknown as Op, insert);
  const decoded = decodeTransaction(encodeTransaction(original));
  const skips: { code: string }[] = [];
  const after = apply(base, decoded, (s) => skips.push(s));
  expect(skips.map((s) => s.code)).toEqual(["unknown-op"]);
  expect(serialize(after)).toBe(serialize(apply(base, tx({ origin: "test", peer: "b" }, insert))));
  // Still refused: an op that is not a plain object with a string `op`.
  expect(() => decodeTransaction(JSON.stringify({ ...(JSON.parse(encodeTransaction(original)) as object), ops: [{ op: 3 }] }))).toThrow(/op/);
});

test("a splice or mark change missing a field apply reads, or holding one of the wrong shape, is refused at decode", () => {
  const good = JSON.parse(encodeTransaction(t("b", spliceAt(base, 1, 0, [text(pid("b", 1), "x")])))) as Record<string, unknown>;
  const withOps = (...ops: unknown[]) => JSON.stringify({ ...good, ops });
  const id = { peer: "b", counter: 5 };
  const mark = { id, type: "bold", action: "add", start: { ref: id, bias: "after" }, end: { ref: "doc-end", bias: "before" } };
  const bad: [string, string][] = [
    ["a splice with no deleteIds", withOps({ op: "splice" })],
    ["deleteIds not an array", withOps({ op: "splice", deleteIds: "x" })],
    ["a delete id with no counter", withOps({ op: "splice", deleteIds: [{ peer: "b" }], livenessId: id })],
    ["a negative counter", withOps({ op: "splice", deleteIds: [{ peer: "b", counter: -1 }], livenessId: id })],
    ["an empty peer", withOps({ op: "splice", deleteIds: [{ peer: "", counter: 1 }], livenessId: id })],
    ["a delete with no livenessId", withOps({ op: "splice", deleteIds: [id] })],
    ["a revive that is not an array", withOps({ op: "splice", deleteIds: [], reviveIds: id, livenessId: id })],
    ["insert.after neither doc-start nor an id", withOps({ op: "splice", deleteIds: [], insert: { after: "doc-end", content: [] } })],
    ["a text run whose text is not a string", withOps({ op: "splice", deleteIds: [], insert: { after: "doc-start", content: [{ kind: "text", startId: id, text: 3, attrs: {} }] } })],
    ["a marker with no markerType", withOps({ op: "splice", deleteIds: [], insert: { after: "doc-start", content: [{ kind: "marker", id, attrs: {} }] } })],
    ["a marker whose parent is not an id", withOps({ op: "splice", deleteIds: [], insert: { after: "doc-start", content: [{ kind: "marker", id, markerType: "p", attrs: {}, parent: "root" }] } })],
    ["an island slot run that is malformed", withOps({ op: "splice", deleteIds: [], insert: { after: "doc-start", content: [{ kind: "island", id, islandType: "t", props: {}, slots: { s: { runs: [{ kind: "text", startId: id, attrs: {} }], markOps: [] } } }] } })],
    ["a path step with no slotId", withOps({ op: "splice", deleteIds: [], path: [{ islandId: id }] })],
    ["a mark change with no markOp", withOps({ op: "mark" })],
    ["a mark op with no id", withOps({ op: "mark", markOp: { ...mark, id: undefined } })],
    ["a mark op whose action is neither add nor remove", withOps({ op: "mark", markOp: { ...mark, action: "toggle" } })],
    ["a mark op whose start anchor has no bias", withOps({ op: "mark", markOp: { ...mark, start: { ref: id } } })],
    ["a mark op whose target is not an id", withOps({ op: "mark", markOp: { ...mark, action: "remove", target: "x" } })],
    ["a meta with no peer", JSON.stringify({ ...good, meta: { origin: "x" } })],
  ];
  for (const [what, s] of bad) expect(() => decodeTransaction(s), what).toThrow(/@zettel\/model: malformed transaction/);
  // Well-formed, with every optional field present: accepted.
  const full = { op: "splice", deleteIds: [id], reviveIds: [], livenessId: { ...id, clock: 3 }, insert: { after: id, content: [{ kind: "marker", id: { peer: "b", counter: 9 }, markerType: "p", attrs: {}, parent: id }] }, path: [{ islandId: id, slotId: "s" }] };
  expect(() => decodeTransaction(withOps(full, { op: "mark", markOp: { ...mark, action: "remove", target: id, value: 1 } }))).not.toThrow();
});

test("a wrong version throws", () => {
  const s = encodeTransaction(t("b", spliceAt(base, 1, 0, [text(pid("b", 1), "x")])));
  const wrong = JSON.stringify({ ...JSON.parse(s) as object, v: 999 });
  expect(() => decodeTransaction(wrong)).toThrow(/version/);
});

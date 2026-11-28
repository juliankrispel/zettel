import { expect, test } from "vitest";
import { createAllocator, pid, type PositionId } from "./ids.js";
import { doc, island, marker, text } from "./fixtures.js";
import { materialize, type Doc } from "./doc.js";
import { apply, tx, type Transaction } from "./transaction.js";
import { serialize } from "./serialize.js";
import { sumTree, debugRunsFromLeafVisits, debugResetRunsFromLeafVisits } from "./sumtree.js";
import type { InsertRef, Splice } from "./ops.js";
import type { Run } from "./runs.js";
import type { Skip } from "./skip.js";

const backends = [
  ["arrayStore", (runs: Run[]): Doc => doc(...runs)],
  ["sumTree", (runs: Run[]): Doc => ({ store: sumTree(runs), markOps: [], unplaced: new Map() })],
] as const;

const insert = (peer: string, after: InsertRef, content: Run[], extra: Partial<Splice> = {}): Transaction =>
  tx({ origin: peer, peer }, { op: "splice", deleteIds: [], insert: { after, content }, ...extra });

const permutations = <T>(xs: readonly T[]): T[][] =>
  xs.length <= 1 ? [[...xs]] : xs.flatMap((x, i) => permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p]));

// Applies `txns` in every order and returns the one serialized result, failing if any differ.
const converged = (base: Doc, txns: readonly Transaction[]): Doc => {
  const results = permutations(txns).map((order) => order.reduce((d, t) => apply(d, t), base));
  for (const r of results) expect(serialize(r)).toBe(serialize(results[0]!));
  return results[0]!;
};

for (const [name, make] of backends) {
  test(`two characters after the same anchor converge (${name})`, () => {
    const base = make([text(pid("m", 0), "xy")]);
    const out = converged(base, [insert("a", pid("m", 0), [text(pid("a", 5), "A")]), insert("b", pid("m", 0), [text(pid("b", 5), "B")])]);
    expect(materialize(out)).toBe("xBAy");
  });

  test(`two block markers after the same anchor converge (${name})`, () => {
    const base = make([marker(pid("m", 0), "paragraph"), text(pid("m", 1), "xy")]);
    const out = converged(base, [
      insert("a", pid("m", 1), [marker(pid("a", 5), "paragraph"), text(pid("a", 6), "A")]),
      insert("b", pid("m", 1), [marker(pid("b", 7), "paragraph"), text(pid("b", 8), "B")]),
    ]);
    const ids = [...out.store.runs()].map((r) => (r.kind === "text" ? `${r.startId.peer}${r.startId.counter}:${r.text}` : `${r.id.peer}${r.id.counter}`));
    expect(ids).toEqual(["m0", "m1:x", "b7", "b8:B", "a5", "a6:A", "m2:y"]);
  });

  test(`a multi-character run and a single character converge and the run stays contiguous (${name})`, () => {
    const base = make([text(pid("m", 0), "xy")]);
    const out = converged(base, [insert("a", pid("m", 0), [text(pid("a", 5), "AAA")]), insert("b", pid("m", 0), [text(pid("b", 6), "B")])]);
    expect(materialize(out)).toBe("xBAAAy");
  });

  test(`two inserts at doc-start converge (${name})`, () => {
    const base = make([text(pid("m", 0), "xy")]);
    // A's id ranks below B's but above everything A saw.
    const out = converged(base, [insert("a", "doc-start", [text(pid("a", 2), "A")]), insert("b", "doc-start", [text(pid("b", 9), "B")])]);
    expect(materialize(out)).toBe("BAxy");
  });

  test(`two inserts after an anchor a third peer deleted converge (${name})`, () => {
    const base = make([text(pid("m", 0), "xy")]);
    const del = tx({ origin: "c", peer: "c" }, { op: "splice", deleteIds: [pid("m", 0)], livenessId: pid("c", 5) });
    const out = converged(base, [insert("a", pid("m", 0), [text(pid("a", 5), "A")]), insert("b", pid("m", 0), [text(pid("b", 5), "B")]), del]);
    expect(materialize(out)).toBe("BAy");
  });

  test(`two inserts at the same anchor inside a slot converge (${name})`, () => {
    const base = make([text(pid("m", 0), "x"), island(pid("m", 1), "figure", {}, { body: doc(text(pid("m", 2), "ab")) })]);
    const path = [{ islandId: pid("m", 1), slotId: "body" }];
    const out = converged(base, [
      insert("a", pid("m", 2), [text(pid("a", 5), "A")], { path }),
      insert("b", pid("m", 2), [text(pid("b", 5), "B")], { path }),
    ]);
    const fig = [...out.store.runs()].find((r) => r.kind === "island");
    expect(fig?.kind === "island" && materialize(fig.slots.body!)).toBe("aBAb");
  });

  for (const [first, second] of [["a", "b"], ["b", "a"]] as const) {
    test(`a later insert by a peer who saw the first lands next to the anchor (${name}, ${first} then ${second})`, () => {
      const base = make([text(pid("m", 0), "xy")]);
      const one = apply(base, insert(first, pid("m", 0), [text(pid(first, 5), "1")]));
      const alloc = createAllocator(second, 0);
      alloc.observe(pid(first, 5));
      const out = apply(one, insert(second, pid("m", 0), [text(alloc.alloc(1)[0]!, "2")]));
      expect(materialize(out)).toBe("x21y");
    });
  }

  test(`content whose ids do not ascend is refused and reported (${name})`, () => {
    const base = make([text(pid("m", 0), "xy")]);
    for (const content of [[text(pid("a", 5), "A"), text(pid("a", 3), "B")], [marker(pid("a", 7), "paragraph"), text(pid("a", 6), "B")]]) {
      const skips: Skip[] = [];
      const out = apply(base, insert("a", pid("m", 0), content, { deleteIds: [pid("m", 1)], livenessId: pid("a", 9) }), (s) => skips.push(s));
      expect(serialize(out)).toBe(serialize(base));
      expect(skips.map((s) => s.code)).toEqual(["insert-ids-not-ascending"]);
    }
  });

  test(`an insert after an absent anchor is reported (${name})`, () => {
    const base = make([text(pid("m", 0), "xy")]);
    const skips: Skip[] = [];
    const out = apply(base, insert("a", pid("z", 9), [text(pid("a", 5), "A")]), (s) => skips.push(s));
    expect(serialize(out)).toBe(serialize(base));
    expect(skips.map((s) => s.code)).toEqual(["anchor-absent"]);
  });

  test(`an absent anchor drops the insert and keeps the op's deletes (${name})`, () => {
    const base = make([text(pid("m", 0), "xy")]);
    const skips: Skip[] = [];
    const op = insert("a", pid("z", 9), [text(pid("a", 5), "A")], { deleteIds: [pid("m", 0)], livenessId: pid("a", 6) });
    const out = apply(base, op, (s) => skips.push(s));
    expect(materialize(out)).toBe("y");
    expect(skips.map((s) => s.code)).toEqual(["anchor-absent"]);
  });

  test(`an absent anchor inside a slot is reported (${name})`, () => {
    const base = make([text(pid("m", 0), "x"), island(pid("m", 1), "figure", {}, { body: doc(text(pid("m", 2), "ab")) })]);
    const skips: Skip[] = [];
    const op = insert("a", pid("z", 9), [text(pid("a", 5), "A")], { path: [{ islandId: pid("m", 1), slotId: "body" }] });
    const out = apply(base, op, (s) => skips.push(s));
    expect(serialize(out)).toBe(serialize(base));
    expect(skips.map((s) => s.code)).toEqual(["anchor-absent"]);
  });

  test(`a revive of an absent id is reported and the present id revives (${name})`, () => {
    const deleted = apply(make([text(pid("m", 0), "xy")]), tx({ origin: "a", peer: "a" }, { op: "splice", deleteIds: [pid("m", 0)], livenessId: pid("a", 5) }));
    expect(materialize(deleted)).toBe("y");
    const skips: Skip[] = [];
    const revive = tx({ origin: "a", peer: "a" }, { op: "splice", deleteIds: [], reviveIds: [pid("z", 9), pid("m", 0)], livenessId: pid("a", 6) });
    const out = apply(deleted, revive, (s) => skips.push(s));
    expect(materialize(out)).toBe("xy");
    expect(skips.map((s) => s.code)).toEqual(["target-absent"]);
  });

  test(`a delete of an absent id is reported (${name})`, () => {
    const base = make([text(pid("m", 0), "xy")]);
    const skips: Skip[] = [];
    const del = tx({ origin: "a", peer: "a" }, { op: "splice", deleteIds: [pid("z", 9), pid("m", 0)], livenessId: pid("a", 5) });
    const out = apply(base, del, (s) => skips.push(s));
    expect(materialize(out)).toBe("y"); // the present id still takes effect
    expect(skips.map((s) => s.code)).toEqual(["target-absent"]);
  });
}

test("an insert steps over a 3,000-atom concurrent sibling on sumTree", () => {
  const base: Doc = { store: sumTree([text(pid("m", 0), "xy")]), markOps: [], unplaced: new Map() };
  const long = insert("a", pid("m", 0), [text(pid("a", 10), "A".repeat(3000))]);
  const one = insert("b", pid("m", 0), [text(pid("b", 5), "B")]);
  const out = converged(base, [long, one]);
  expect([...apply(base, long).store.chunks()].length).toBeGreaterThan(1); // the sibling spans leaves
  expect(materialize(out)).toBe(`x${"A".repeat(3000)}By`);
});

test("typing enters one store leaf: an append and a mid-text insert stop at the next atom", () => {
  const chars = "abcdefghij".repeat(300);
  const base: Doc = { store: sumTree([text(pid("m", 0), chars)]), markOps: [], unplaced: new Map() };
  expect([...base.store.chunks()].length).toBeGreaterThan(1);
  for (const after of [pid("m", chars.length - 1), pid("m", 1500)] as PositionId[]) {
    debugResetRunsFromLeafVisits();
    apply(base, insert("m", after, [text(pid("m", 5000), "Z")]));
    expect(debugRunsFromLeafVisits()).toBe(1);
  }
});

test("observe raises the counter for another peer's id", () => {
  const alloc = createAllocator("a", 0);
  alloc.observe(pid("b", 41));
  expect(alloc.alloc(1)).toEqual([pid("a", 42)]);
});

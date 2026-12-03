import { expect, test } from "vitest";
import { pid } from "./ids.js";
import { text, doc, island } from "./fixtures.js";
import { materialize, type Doc } from "./doc.js";
import { spliceAt } from "./ops.js";
import { apply, compose, tx } from "./transaction.js";
import { invert } from "@zettel/test-islands/bound";

const meta = { origin: "test", peer: "a" };

// Inline id-uniqueness check (mirrors @zettel/fuzz's `idUniqueness`, but model tests
// cannot depend on @zettel/fuzz — fuzz depends on model, so the reverse edge would be
// a real circular workspace dependency). Walks the FULL run store (including
// tombstones), so a resurrected atom sharing an id with a still-tombstoned copy of
// itself is caught even though `materialize` (live-only) would never see it.
const assertIdUniqueness = (d: Doc): void => {
  const seen = new Map<string, number>();
  for (const r of d.store.runs()) {
    if (r.kind === "text")
      for (let i = 0; i < r.text.length; i++) {
        const k = `${r.startId.peer}:${r.startId.counter + i}`;
        seen.set(k, (seen.get(k) ?? 0) + 1);
      }
    else seen.set(`${r.id.peer}:${r.id.counter}`, (seen.get(`${r.id.peer}:${r.id.counter}`) ?? 0) + 1);
  }
  const dupes = [...seen.entries()].filter(([, n]) => n > 1).map(([k, n]) => `${k}×${n}`);
  expect(dupes, `id-uniqueness violated: ${dupes.join(", ")}`).toEqual([]);
};

test("apply runs ops left to right", () => {
  const d = doc(text(pid("a", 0), "ac"));
  const t = tx(meta, spliceAt(d, 1, 0, [text(pid("b", 2), "b")]));
  expect(materialize(apply(d, t))).toBe("abc");
});

test("invert undoes an insert", () => {
  const d = doc(text(pid("a", 0), "ac"));
  const t = tx(meta, spliceAt(d, 1, 0, [text(pid("b", 2), "b")]));
  const after = apply(d, t);
  expect(materialize(apply(after, invert(t, d)))).toBe("ac");
});

test("invert undoes a delete", () => {
  const d = doc(text(pid("a", 0), "abc"));
  // livenessId peer matches the tx's own peer ("a") so the undo's revive — seeded from
  // the SAME peer's allocator, per the "same-peer chains stay exact via max+1 seeding"
  // guarantee (spec addendum) — is guaranteed to outrank this delete's id. A cross-peer
  // sentinel (e.g. an unrelated "del" peer) would trip the DOCUMENTED, not-fixed-here
  // cross-peer LWW asymmetry (pidCompare is peer-first) and is exercised separately.
  const t = tx(meta, spliceAt(d, 1, 1, undefined, undefined, undefined, pid("a", 900)));
  const after = apply(d, t);
  expect(materialize(apply(after, invert(t, d)))).toBe("abc");
});

// Step 1 (RED-first): undo of a delete must REVIVE the deleted ids in place, not
// re-insert a fresh copy under the same ids. Under the old re-insert-based inverse,
// resurrecting "vea" leaves a dead tombstone AND a live copy sharing ids base:2..4 —
// so a THIRD op anchored at one of those (now-duplicated) ids gets spliced in twice.
// Concretely: insert "X" right after the undo, anchored at the revived "v" (base:2) —
// under re-insert, spliceRuns matches "after: base:2" against BOTH the dead tombstone
// and the live resurrection, emitting "X" twice ("ajvXeaX"). Under revive-based undo
// there is only ONE atom at base:2 (flipped live in place), so "X" is spliced once.
test("regression: undo of a delete revives in place — no id-reusing duplicate (was ajvXeaX)", () => {
  const d = doc(text(pid("base", 0), "ajvea"));
  // Same-peer livenessId (matches meta.peer "a") so the undo's revive — seeded from the
  // same peer's allocator per the max+1 guarantee — outranks this delete's id.
  const delTx = tx(meta, spliceAt(d, 2, 3, undefined, undefined, undefined, pid("a", 900))); // delete "vea"
  const afterDelete = apply(d, delTx);
  expect(materialize(afterDelete)).toBe("aj");

  const undone = apply(afterDelete, invert(delTx, d));
  expect(materialize(undone)).toBe("ajvea"); // revived in place

  // Insert "X" at offset 3 (right after the revived "v", before "e") — its anchor is
  // "the position after offset 2", i.e. the revived "v" atom itself (base:2), the id
  // the bug double-matched.
  const insertTx = tx(meta, spliceAt(undone, 3, 0, [text(pid("x", 901), "X")]));
  const withX = apply(undone, insertTx);
  expect(materialize(withX)).toBe("ajvXea"); // single X, not "ajvXeaX"
  assertIdUniqueness(withX);
});

test("compose equals sequential application", () => {
  const d = doc(text(pid("a", 0), "ac"));
  const t1 = tx(meta, spliceAt(d, 1, 0, [text(pid("b", 2), "b")]));
  const d1 = apply(d, t1);
  const t2 = tx(meta, spliceAt(d1, 0, 0, [text(pid("b", 3), "X")]));
  expect(materialize(apply(d, compose(t1, t2)))).toBe(materialize(apply(d1, t2)));
});

test("invert of a path-scoped splice carries the same path", () => {
  const d = doc(island(pid("i", 0), "figure", {}, { body: doc(text(pid("b", 0), "x")) }));
  const path = [{ islandId: pid("i", 0), slotId: "body" }];
  const t = tx({ origin: "a", peer: "a" }, { ...spliceAt(doc(text(pid("b", 0), "x")), 1, 0, [text(pid("a", 0), "Y")]), path });
  const inv = invert(t, d);
  expect(inv.ops[0]!.op).toBe("splice");
  expect(inv.ops[0]!.path).toEqual(path);
});

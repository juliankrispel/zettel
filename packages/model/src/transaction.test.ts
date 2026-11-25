import { expect, test } from "vitest";
import { pid } from "./ids.js";
import { text, doc, island } from "./fixtures.js";
import { materialize, type Doc } from "./doc.js";
import type { IslandRun } from "./runs.js";
import { spliceAt } from "./ops.js";
import { apply, invert, compose, tx } from "./transaction.js";
import { addRow, tableIsland, isRowDead, registerBuiltinIslandsForTest } from "@zettel/test-islands";

registerBuiltinIslandsForTest();

const meta = { origin: "test", agent: "a" };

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
        const k = `${r.startId.agent}:${r.startId.counter + i}`;
        seen.set(k, (seen.get(k) ?? 0) + 1);
      }
    else seen.set(`${r.id.agent}:${r.id.counter}`, (seen.get(`${r.id.agent}:${r.id.counter}`) ?? 0) + 1);
  }
  const dupes = [...seen.entries()].filter(([, n]) => n > 1).map(([k, n]) => `${k}×${n}`);
  expect(dupes, `id-uniqueness violated: ${dupes.join(", ")}`).toEqual([]);
};

test("apply runs ops left to right", () => {
  const d = doc(text(pid("a", 0), "ac"));
  const t = tx(meta, spliceAt(d, 1, 0, [text(pid("b", 0), "b")]));
  expect(materialize(apply(d, t))).toBe("abc");
});

test("invert undoes an insert", () => {
  const d = doc(text(pid("a", 0), "ac"));
  const t = tx(meta, spliceAt(d, 1, 0, [text(pid("b", 0), "b")]));
  const after = apply(d, t);
  const inv = invert(t, d);
  if (inv.barrier) throw new Error("unexpected barrier");
  expect(materialize(apply(after, inv.tx))).toBe("ac");
});

test("invert undoes a delete", () => {
  const d = doc(text(pid("a", 0), "abc"));
  // livenessId agent matches the tx's own agent ("a") so the undo's revive — seeded from
  // the SAME agent's allocator, per the "same-agent chains stay exact via max+1 seeding"
  // guarantee (spec addendum) — is guaranteed to outrank this delete's id. A cross-agent
  // sentinel (e.g. an unrelated "del" agent) would trip the DOCUMENTED, not-fixed-here
  // cross-agent LWW asymmetry (pidCompare is agent-first) and is exercised separately.
  const t = tx(meta, spliceAt(d, 1, 1, undefined, undefined, undefined, pid("a", 900)));
  const after = apply(d, t);
  const inv = invert(t, d);
  if (inv.barrier) throw new Error("unexpected barrier");
  expect(materialize(apply(after, inv.tx))).toBe("abc");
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
  // Same-agent livenessId (matches meta.agent "a") so the undo's revive — seeded from the
  // same agent's allocator per the max+1 guarantee — outranks this delete's id.
  const delTx = tx(meta, spliceAt(d, 2, 3, undefined, undefined, undefined, pid("a", 900))); // delete "vea"
  const afterDelete = apply(d, delTx);
  expect(materialize(afterDelete)).toBe("aj");

  const inv = invert(delTx, d);
  if (inv.barrier) throw new Error("unexpected barrier");
  const undone = apply(afterDelete, inv.tx);
  expect(materialize(undone)).toBe("ajvea"); // revived in place

  // Insert "X" at offset 3 (right after the revived "v", before "e") — its anchor is
  // "the position after offset 2", i.e. the revived "v" atom itself (base:2), the id
  // the bug double-matched.
  const insertTx = tx(meta, spliceAt(undone, 3, 0, [text(pid("x", 0), "X")]));
  const withX = apply(undone, insertTx);
  expect(materialize(withX)).toBe("ajvXea"); // single X, not "ajvXeaX"
  assertIdUniqueness(withX);
});

test("compose equals sequential application", () => {
  const d = doc(text(pid("a", 0), "ac"));
  const t1 = tx(meta, spliceAt(d, 1, 0, [text(pid("b", 0), "b")]));
  const d1 = apply(d, t1);
  const t2 = tx(meta, spliceAt(d1, 0, 0, [text(pid("b", 1), "X")]));
  expect(materialize(apply(d, compose(t1, t2)))).toBe(materialize(apply(d1, t2)));
});

// FLIPPED (island-op-undo-barrier, ADR 016): this test used to pin "island ops are always a
// barrier" — true when written, but that was a consequence of the barrier being
// UNCONDITIONAL, not an intentional guarantee. Now that a registered island type's facet can
// supply `invertChange`, an `addRow` against a "table" island (registered by
// `registerBuiltinIslandsForTest` above) is invertible: base-diff style, undo of an ADD hides
// the row (a grow-only set can't un-add — see invertTableChange's comment in island-table).
test("invert of an island op (addRow) is invertible once its type is registered — undo hides the added row", () => {
  const d = doc(tableIsland(pid("i", 0), [], []));
  const t = tx({ origin: "a", agent: "a" }, addRow(pid("i", 0), pid("a", 1), "start"));
  const after = apply(d, t);
  const inv = invert(t, d);
  expect(inv.barrier).toBe(false);
  if (inv.barrier === false) {
    const restored = apply(after, inv.tx);
    const isl = [...restored.store.runs()].find((r): r is IslandRun => r.kind === "island")!;
    expect(isRowDead(isl, pid("a", 1))).toBe(true); // undo of addRow = hide it, not un-add it
  }
});

test("invert of a path-scoped splice is invertible — the inverse carries the same path", () => {
  const d = doc(island(pid("i", 0), "figure", {}, { body: doc(text(pid("b", 0), "x")) }));
  const path = [{ islandId: pid("i", 0), slotId: "body" }];
  const t = tx({ origin: "a", agent: "a" }, { ...spliceAt(doc(text(pid("b", 0), "x")), 1, 0, [text(pid("a", 0), "Y")]), path });
  const inv = invert(t, d);
  expect(inv.barrier).toBe(false);
  if (inv.barrier === false) {
    expect(inv.tx.ops[0]!.op).toBe("splice");
    if (inv.tx.ops[0]!.op === "splice") expect(inv.tx.ops[0]!.path).toEqual(path);
  }
});

// FLIPPED (island-op-undo-barrier, ADR 016): a MIXED transaction is a whole-txn barrier only
// if SOME op in it can't be inverted (per-op `opInvertible`/facet check) — a splice and an
// invertible island (table) op together both succeed, so the whole transaction inverts.
test("invert of a MIXED txn (splice + island) is no longer a barrier — both halves invert", () => {
  const d = doc(text(pid("base", 0), "ab"), tableIsland(pid("i", 0), [], []));
  const t = tx({ origin: "a", agent: "a" }, spliceAt(d, 1, 0, [text(pid("a", 0), "Z")]), addRow(pid("i", 0), pid("a", 1), "start"));
  const after = apply(d, t);
  const inv = invert(t, d);
  expect(inv.barrier).toBe(false);
  if (inv.barrier === false) {
    const restored = apply(after, inv.tx);
    expect(materialize(restored)).toBe(materialize(d)); // splice half restored (island contributes its own placeholder char)
    const isl = [...restored.store.runs()].find((r): r is IslandRun => r.kind === "island")!;
    expect(isRowDead(isl, pid("a", 1))).toBe(true); // island half restored (row hidden)
  }
});

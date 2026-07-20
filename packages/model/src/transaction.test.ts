import { expect, test } from "vitest";
import { pid } from "./ids.js";
import { text, doc, island } from "./fixtures.js";
import { materialize } from "./doc.js";
import { spliceAt } from "./ops.js";
import { apply, invert, compose, tx } from "./transaction.js";
import { addRow } from "./islands.js";

const meta = { origin: "test", agent: "a" };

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
  const t = tx(meta, spliceAt(d, 1, 1, undefined, undefined, undefined, pid("del", 0)));
  const after = apply(d, t);
  const inv = invert(t, d);
  if (inv.barrier) throw new Error("unexpected barrier");
  expect(materialize(apply(after, inv.tx))).toBe("abc");
});

test("compose equals sequential application", () => {
  const d = doc(text(pid("a", 0), "ac"));
  const t1 = tx(meta, spliceAt(d, 1, 0, [text(pid("b", 0), "b")]));
  const d1 = apply(d, t1);
  const t2 = tx(meta, spliceAt(d1, 0, 0, [text(pid("b", 1), "X")]));
  expect(materialize(apply(d, compose(t1, t2)))).toBe(materialize(apply(d1, t2)));
});

test("invert of an island op returns a barrier (no tx)", () => {
  const d = doc(island(pid("i", 0), "table", {}));
  const t = tx({ origin: "a", agent: "a" }, addRow(pid("i", 0), pid("a", 1), pid("r", 0)));
  const inv = invert(t, d);
  expect(inv.barrier).toBe(true);
  expect("tx" in inv).toBe(false);
});

test("invert of a path-scoped splice returns a barrier", () => {
  const d = doc(island(pid("i", 0), "figure", {}, { body: doc(text(pid("b", 0), "x")) }));
  const t = tx({ origin: "a", agent: "a" }, { ...spliceAt(doc(text(pid("b", 0), "x")), 1, 0, [text(pid("a", 0), "Y")]), path: [{ islandId: pid("i", 0), slotId: "body" }] });
  expect(invert(t, d).barrier).toBe(true);
});

test("invert of a MIXED txn (splice + island) is a whole-txn barrier", () => {
  const d = doc(text(pid("base", 0), "ab"), island(pid("i", 0), "table", {}));
  const t = tx({ origin: "a", agent: "a" }, spliceAt(d, 1, 0, [text(pid("a", 0), "Z")]), addRow(pid("i", 0), pid("a", 1), pid("r", 0)));
  expect(invert(t, d).barrier).toBe(true);
});

import { expect, test } from "vitest";
import { pid } from "./ids.js";
import { text, doc } from "./fixtures.js";
import { materialize } from "./doc.js";
import { spliceAt } from "./ops.js";
import { apply, invert, compose, tx } from "./transaction.js";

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
  expect(materialize(apply(after, invert(t, d)))).toBe("ac");
});

test("invert undoes a delete", () => {
  const d = doc(text(pid("a", 0), "abc"));
  const t = tx(meta, spliceAt(d, 1, 1));
  const after = apply(d, t);
  expect(materialize(apply(after, invert(t, d)))).toBe("abc");
});

test("compose equals sequential application", () => {
  const d = doc(text(pid("a", 0), "ac"));
  const t1 = tx(meta, spliceAt(d, 1, 0, [text(pid("b", 0), "b")]));
  const d1 = apply(d, t1);
  const t2 = tx(meta, spliceAt(d1, 0, 0, [text(pid("b", 1), "X")]));
  expect(materialize(apply(d, compose(t1, t2)))).toBe(materialize(apply(d1, t2)));
});

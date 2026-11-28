import { expect, test } from "vitest";
import { pid, text, doc, spliceAt, tx, apply, materialize } from "@zettel/model";

// Captures: two peers insert at the same anchor with ids at the same counter; the peer-name
// tiebreak must be order-independent under plain apply.
test("regression 001: coincident-insert tiebreak converges", () => {
  const base = doc(text(pid("base", 0), "ab"));
  const t1 = tx({ origin: "a", peer: "a" }, spliceAt(base, 1, 0, [text(pid("a", 2), "1")]));
  const t2 = tx({ origin: "b", peer: "b" }, spliceAt(base, 1, 0, [text(pid("b", 2), "2")]));
  const l = materialize(apply(apply(base, t1), t2));
  const r = materialize(apply(apply(base, t2), t1));
  expect(l).toBe(r);
  expect(l).toBe("a21b");
});

import { expect, test } from "vitest";
import { pid, text, doc, spliceAt, tx, apply, rebase, materialize } from "@zettel/model";

// Captures: two agents insert at the same anchor; agent-id tiebreak must be order-independent.
test("regression 001: coincident-insert tiebreak converges", () => {
  const base = doc(text(pid("base", 0), "ab"));
  const t1 = tx({ origin: "a", agent: "a" }, spliceAt(base, 1, 0, [text(pid("a", 0), "1")]));
  const t2 = tx({ origin: "b", agent: "b" }, spliceAt(base, 1, 0, [text(pid("b", 0), "2")]));
  const l = materialize(apply(apply(base, t1), rebase(t2, t1)));
  const r = materialize(apply(apply(base, t2), rebase(t1, t2)));
  expect(l).toBe(r);
  expect(l).toBe("a12b");
});

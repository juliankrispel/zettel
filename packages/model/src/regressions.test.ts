import { expect, test } from "vitest";
import { pid } from "./ids.js";
import { text, doc } from "./fixtures.js";
import { materialize } from "./doc.js";
import { spliceAt } from "./ops.js";
import { tx, apply } from "./transaction.js";
import { rebase } from "./rebase.js";

// Cross-agent re-anchor: a deleted anchor must re-anchor to its exact (tombstoned) spot.
// KNOWN-FAILING until Task 3's tombstone fix — `test.fails` keeps the suite green while
// asserting the divergence really is present. Task 3 flips `test.fails` -> `test`.
test.fails("regression: cross-agent delete + insert-after-deleted converge (RED until Task 3)", () => {
  const base = doc(text(pid("b", 0), "B"), text(pid("a", 0), "A")); // "BA" from two agents
  const t1 = tx({ origin: "x", agent: "x" }, spliceAt(base, 0, 1));                          // delete b:0
  const t2 = tx({ origin: "y", agent: "y" }, spliceAt(base, 1, 0, [text(pid("y", 0), "Y")])); // insert Y after b:0
  const left = materialize(apply(apply(base, t1), rebase(t2, t1)));
  const right = materialize(apply(apply(base, t2), rebase(t1, t2)));
  expect(left).toBe(right);  // currently "AY" !== "YA"
  expect(left).toBe("YA");
});

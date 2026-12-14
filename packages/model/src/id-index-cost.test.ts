// The sum tree's id index is written per span, not per atom. A paste allocates its ids
// consecutively, so each leaf it fills holds one run of counters from one peer, and one entry
// covers the whole run. Counted in trie nodes made (id-hamt.ts): one entry per atom made 36,358
// for 139 leaves here (about 260 per leaf); one per span makes 780 (about 6 per leaf).
import { expect, test } from "vitest";
import { pid } from "./ids.js";
import { marker, text } from "./fixtures.js";
import { sumTree, debugCheckTree, debugIdIndexSetCount, debugResetIdIndexSetCount } from "./sumtree.js";
import { debugNodeAllocCount, debugResetNodeAllocCount } from "./id-hamt.js";
import type { Run } from "./runs.js";

const N = 1_000;

test(`pasting ${N} todo items makes a bounded number of index nodes per leaf`, () => {
  const items: Run[] = [];
  let c = 0;
  for (let i = 0; i < N; i++) {
    items.push(marker(pid("p", c++), "list-item"));
    const t = `item ${i}`;
    items.push(text(pid("p", c), t));
    c += t.length;
  }
  const seed = sumTree([marker(pid("a", 0), "paragraph"), text(pid("a", 1), "a")]);
  debugResetNodeAllocCount();
  debugResetIdIndexSetCount();
  const pasted = seed.applySplice([], [], undefined, pid("a", 1), items);
  const made = debugNodeAllocCount();
  const spans = debugIdIndexSetCount();
  const { leaves } = debugCheckTree(pasted)!;
  expect(pasted.offsetOf(pid("p", c - 1))).toBe(c + 1);
  expect(made).toBeLessThanOrEqual(8 * leaves);
  // Consecutive runs share a span: two runs per item, one span per leaf and bucket edge.
  expect(spans).toBeLessThanOrEqual(3 * leaves);
});

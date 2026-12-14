// The sum tree's id index is written per span, not per atom. A paste allocates its ids
// consecutively, so each leaf it fills holds one run of counters from one peer, and one entry
// covers the whole run. Counted in trie nodes made (id-hamt.ts): main makes a root-to-leaf path
// per atom, about 30 per leaf, where per-span entries make a handful per leaf.
import { expect, test } from "vitest";
import { pid } from "./ids.js";
import { marker, text } from "./fixtures.js";
import { sumTree, debugCheckTree } from "./sumtree.js";
import { debugNodeAllocCount, debugResetNodeAllocCount } from "./id-hamt.js";
import type { Run } from "./runs.js";

const N = 1_000;

test.fails(`pasting ${N} todo items makes a bounded number of index nodes per leaf`, () => {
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
  const pasted = seed.applySplice([], [], undefined, pid("a", 1), items);
  const made = debugNodeAllocCount();
  const { leaves } = debugCheckTree(pasted)!;
  expect(pasted.offsetOf(pid("p", c - 1))).toBe(c + 1);
  expect(made).toBeLessThanOrEqual(8 * leaves);
});

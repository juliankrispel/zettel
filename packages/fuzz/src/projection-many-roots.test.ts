// Many roots entering or leaving the root list in one incremental pass: a paste of many top-level
// blocks, the cut that removes them, and a revival that spans the whole root list. The examples
// beside projection-differential.test.ts's many-roots arm; the gates below hold the root pass to
// linear work, counted in position reads, and to no call-argument spread over the root list.
import { test, expect } from "vitest";
import { createDoc, applyOp, marker, pid, revive, spliceAt, sumTree, text, type Doc, type Run } from "@zettel/model";
import { project, projector } from "@zettel/test-islands/bound";
import { projectorStats } from "@zettel/projection/testing";
import { stableStringify } from "./conformance.js";

// `n` blocks of `peer`, each a marker of `type(i)` and one character.
const blocks = (peer: string, n: number, type: (i: number) => string): Run[] => {
  const runs: Run[] = [];
  for (let i = 0; i < n; i++) { runs.push(marker(pid(peer, 2 * i), type(i))); runs.push(text(pid(peer, 2 * i + 1), "x")); }
  return runs;
};
const docOf = (runs: Run[]): Doc => (createDoc(sumTree(runs)));
const cut = (d: Doc, at: number, n: number): Doc => applyOp(d, spliceAt(d, at, n, undefined, undefined, undefined, pid("z", 1)));

// `d` with a store whose position reads are counted, and refused past `budget`: a pass that reads
// positions quadratically fails at the read that crosses the budget, not at a timeout.
const counted = (d: Doc, budget: number): { readonly doc: Doc; readonly reads: () => number } => {
  let reads = 0;
  const store = { ...d.store, offsetOf: (id: Parameters<Doc["store"]["offsetOf"]>[0]) => {
    if (++reads > budget) throw new Error(`more than ${budget} position reads`);
    return d.store.offsetOf(id);
  } };
  return { doc: { ...d, store }, reads: () => reads };
};

test("every cut of a run of blocks, from documents mixing list items and paragraphs", () => {
  for (const pattern of ["LLLPLLPL", "PLLPPLLL", "LPLPLPLP", "LLLLPLLL"]) {
    const runs = blocks("c", pattern.length, (i) => (pattern[i] === "L" ? "list-item" : "paragraph"));
    for (let i = 0; i < pattern.length; i++) for (let j = i + 1; j <= pattern.length; j++) {
      const p = projector();
      const d = docOf(runs);
      p.project(d);
      const after = cut(d, 2 * i, 2 * (j - i));
      expect(stableStringify(p.project(after)), `${pattern}: cut [${i}, ${j})`).toBe(stableStringify(project(after)));
    }
  }
});

test("k roots pasted at the start, middle or end, then cut again in one splice", () => {
  const base = blocks("b", 6, (i) => (i % 3 === 2 ? "list-item" : "paragraph"));
  for (const k of [2, 3, 5, 17]) for (const at of [0, 4, 9]) for (const kind of ["paragraph", "list-item", "mixed"]) {
    const p = projector();
    let d = docOf(base);
    p.project(d);
    d = applyOp(d, spliceAt(d, at, 0, blocks("p", k, (i) => (kind === "mixed" ? (i % 2 === 0 ? "list-item" : "paragraph") : kind))));
    expect(stableStringify(p.project(d)), `${k} ${kind} pasted at ${at}`).toBe(stableStringify(project(d)));
    d = cut(d, at, 2 * k);
    expect(stableStringify(p.project(d)), `${k} ${kind} cut at ${at}`).toBe(stableStringify(project(d)));
  }
});

// 2,000 blocks: a linear pass reads about 3n positions for the paste and n for the cut; the
// quadratic one read about n²/2 and 4n².
const N = 2_000;
const BUDGET = 10 * N;

test("a paste of 2,000 top-level blocks reads O(n) positions in the incremental pass", () => {
  const p = projector();
  const d = docOf(blocks("b", 1, () => "paragraph"));
  p.project(d);
  const pasted = counted(applyOp(d, spliceAt(d, 2, 0, blocks("p", N, () => "paragraph"))), BUDGET);
  expect(p.project(pasted.doc).children).toHaveLength(N + 1);
});

test("a cut of 2,000 top-level blocks reads O(n) positions in the incremental pass", () => {
  const p = projector();
  const d = docOf(blocks("b", 1, () => "paragraph"));
  p.project(d);
  const pasted = applyOp(d, spliceAt(d, 2, 0, blocks("p", N, () => "paragraph")));
  p.project(pasted);
  const after = counted(cut(pasted, 2, 2 * N), BUDGET);
  expect(p.project(after.doc).children).toHaveLength(1);
});

// Two tombstoned markers revived together, one before and one after 200,000 top-level blocks: the
// re-grouped span is the whole root list, more roots than a call can take as arguments.
test("a revival spanning 200,000 top-level blocks completes in one incremental pass", () => {
  const M = 200_000;
  const first = pid("d", 0), last = pid("d", 2);
  const runs: Run[] = [
    ...blocks("h", 1, () => "paragraph"),
    { ...marker(first, "paragraph"), deleted: true }, text(pid("d", 1), "y"),
    ...blocks("b", M, () => "paragraph"),
    { ...marker(last, "paragraph"), deleted: true }, text(pid("d", 3), "y"),
  ];
  const p = projector();
  const d = docOf(runs);
  expect(p.project(d).children).toHaveLength(M + 1);
  const tree = p.project(applyOp(d, revive(d, [first, last], pid("rev", 0))));
  expect(tree.children).toHaveLength(M + 3);
  expect(projectorStats(p).lastStructureDirty()).toBe(false);
}, 60_000);

// Many blocks leaving at once, seen by the incremental projector: a cut of blocks that each carry a
// mark leaves every mark collapsed at one offset and the cut's chunks holding only tombstones, and
// a list losing all its children in one op. Each pass must match a fresh projection and do work
// linear in the blocks: the collapsed marks read once per live chunk, not once per tombstone-only
// chunk, and the list's key list rebuilt once, not shifted once per child.
import { test, expect } from "vitest";
import { applyOp, createDoc, marker, pid, spliceAt, sumTree, text, type Doc, type MarkOp, type Run } from "@zettel/model";
import { addMark, project, projector } from "@zettel/test-islands/bound";
import { stableStringify } from "./conformance.js";

const N = 1_000;

const docOf = (runs: Run[], markOps: MarkOp[] = []): Doc => createDoc(sumTree(runs), markOps);
const cut = (d: Doc, at: number, n: number): Doc => applyOp(d, spliceAt(d, at, n, undefined, undefined, undefined, pid("z", 1)));

// The elements every `Array.prototype.splice` call during `f` moved: those at and after its start.
const splicedDuring = <T>(f: () => T): [T, number] => {
  const original = Array.prototype.splice;
  let moved = 0;
  Array.prototype.splice = function (this: unknown[], ...args: unknown[]): unknown[] {
    const start = Number(args[0] ?? 0);
    moved += this.length - (start < 0 ? Math.max(0, this.length + start) : Math.min(start, this.length));
    return original.apply(this, args as [number, number, ...unknown[]]);
  };
  try { return [f(), moved]; } finally { Array.prototype.splice = original; }
};

test("a cut of 1,000 marked blocks reads the collapsed marks from live chunks only", () => {
  const runs: Run[] = [marker(pid("h", 0), "paragraph"), text(pid("h", 1), "h")];
  for (let i = 0; i < N; i++) runs.push(marker(pid("b", 2 * i), "paragraph"), text(pid("b", 2 * i + 1), "x"));
  const plain = docOf(runs);
  // Each block's character bold, through a mark whose start anchor counts its reads.
  let reads = 0;
  const markOps = Array.from({ length: N }, (_, i) => {
    const { start, ...rest } = addMark(plain, 3 + 2 * i, 4 + 2 * i, "bold", pid("m", i), true).markOp;
    return Object.defineProperty({ ...rest }, "start", { get: () => (reads++, start), enumerable: true }) as MarkOp;
  });
  const p = projector();
  const d = docOf(runs, markOps);
  p.project(d);
  const after = cut(d, 2, 2 * N);
  reads = 0;
  const tree = p.project(after);
  const counted = reads;
  expect(stableStringify(tree)).toBe(stableStringify(project(after)));
  // About n: the live chunk at the collapse point reads each mark once. Once per tombstone-only
  // chunk was about 32n.
  expect(counted).toBeLessThanOrEqual(3 * N);
});

test("a list losing 2,000 children in one cut moves its key list's entries a linear number of times", () => {
  const M = 2 * N;
  const list = pid("l", 0);
  const runs: Run[] = [marker(list, "list")];
  for (let i = 0; i < M; i++) runs.push(marker(pid("c", 2 * i), "list-item", undefined, list), text(pid("c", 2 * i + 1), "x"));
  const p = projector();
  const d = docOf(runs);
  p.project(d);
  const after = cut(d, 1, 2 * M);
  const [tree, moved] = splicedDuring(() => p.project(after));
  expect(stableStringify(tree)).toBe(stableStringify(project(after)));
  expect(moved).toBeLessThanOrEqual(10 * M);
});

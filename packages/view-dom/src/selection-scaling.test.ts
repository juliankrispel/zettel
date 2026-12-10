// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { marker, pid, sumTree, text, type Doc, type Run } from "@zettel/model";
import { project, render } from "@zettel/test-islands/bound";
import { domPointToOffset, offsetToDomPoint } from "./selection.js";

// Resolving a caret costs the same however many blocks come before it. Counted, not timed: the
// store's offsetOf calls and Node.contains calls per resolution, at the last block of documents
// of 10, 100 and 1,000 paragraphs.

const paragraphs = (n: number): Doc => {
  const runs: Run[] = [];
  for (let i = 0; i < n; i++) runs.push(marker(pid("a", i * 10), "paragraph"), text(pid("a", i * 10 + 1), "abc"));
  return { store: sumTree(runs), markOps: [] };
};

// `d` with its store's offsetOf calls counted.
const counted = (d: Doc): { doc: Doc; calls: () => number } => {
  let calls = 0;
  // The store is frozen, so the count sits on an object that inherits from it.
  const store = Object.create(d.store) as Doc["store"];
  Object.defineProperty(store, "offsetOf", { value: (id: Parameters<Doc["store"]["offsetOf"]>[0]) => { calls++; return d.store.offsetOf(id); } });
  return { doc: { ...d, store }, calls: () => calls };
};

afterEach(() => { vi.restoreAllMocks(); });

const SIZES = [10, 100, 1_000] as const;

test("offsetToDomPoint at the last block reads the same number of offsets at every size", () => {
  const perSize = SIZES.map((n) => {
    const d = paragraphs(n);
    const { root, map } = render(project(d));
    const { doc: c, calls } = counted(d);
    // The last block's marker is at 4 * (n - 1); its content "abc" starts one after.
    const offset = 4 * (n - 1) + 2;
    const point = offsetToDomPoint(c, map, offset);
    expect(point.node).toBe(root.children[n - 1]!.firstChild);
    expect(point.offset).toBe(1);
    return calls();
  });
  expect(perSize).toEqual([perSize[0], perSize[0], perSize[0]]);
  expect(perSize[0]).toBeLessThanOrEqual(2);
});

test("domPointToOffset in the last block touches the same number of blocks at every size", () => {
  const perSize = SIZES.map((n) => {
    const d = paragraphs(n);
    const { root, map } = render(project(d));
    document.body.appendChild(root);
    const { doc: c, calls } = counted(d);
    const contains = vi.spyOn(Node.prototype, "contains");
    const node = root.children[n - 1]!.firstChild!;
    expect(domPointToOffset(c, map, node, 1)).toBe(4 * (n - 1) + 2);
    const touched = contains.mock.calls.length;
    contains.mockRestore();
    root.remove();
    return { offsetOf: calls(), contains: touched };
  });
  expect(perSize).toEqual([perSize[0], perSize[0], perSize[0]]);
});

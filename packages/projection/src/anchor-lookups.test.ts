// A projector pass places each mark anchor once: one `offsetOf`, and one `isDeleted` for an anchor
// that leans after its id. The pass finds the chunks a new mark changes, sorts the mark into the
// index, searches the index per chunk and resolves each candidate, and all four read the same place.
import { expect, test } from "vitest";
import { createDoc, pid, text, marker, apply, sumTree, tx, type Doc, type MarkOp, type PositionId, type RunStore } from "@zettel/model";
import { addMark, project, projector } from "@zettel/test-islands/bound";

const meta = { origin: "anchor-lookups", peer: "r" } as const;
const P = 1_000;
const key = (id: PositionId): string => `${id.peer}:${id.counter}`;

// A store that counts `offsetOf` and `isDeleted` per id. The store is frozen, so the counts sit
// on an object that has it as prototype.
const counted = (store: RunStore) => {
  const offsets = new Map<string, number>(), deads = new Map<string, number>();
  const bump = (m: Map<string, number>, id: PositionId): void => void m.set(key(id), (m.get(key(id)) ?? 0) + 1);
  const wrapped = Object.create(store, {
    offsetOf: { value: (id: PositionId) => { bump(offsets, id); return store.offsetOf(id); } },
    isDeleted: { value: (id: PositionId) => { bump(deads, id); return store.isDeleted(id); } },
  }) as RunStore;
  return { store: wrapped, offsets, deads, reset: () => { offsets.clear(); deads.clear(); } };
};

// The ids the marks' anchors are held by.
const anchorIds = (ops: readonly MarkOp[]): string[] =>
  ops.flatMap((op) => [op.start.ref, op.end.ref]).flatMap((ref) => (typeof ref === "string" ? [] : [key(ref)]));

const expectPlacedOnce = (c: ReturnType<typeof counted>, ids: readonly string[]): void => {
  let most = 0, deadMost = 0, placed = 0;
  for (const id of ids) {
    const n = c.offsets.get(id) ?? 0;
    most = Math.max(most, n);
    deadMost = Math.max(deadMost, c.deads.get(id) ?? 0);
    if (n > 0) placed++;
  }
  expect(placed).toBe(ids.length); // every anchor was placed: the counts reach the projector
  expect(most).toBe(1);
  expect(deadMost).toBeLessThanOrEqual(1);
};

test(`a projector pass looks each of ${P} marks' anchors up once`, () => {
  const words = (i: number): string => `paragraph number ${i}`;
  const runs = Array.from({ length: P }, (_, i) => [marker(pid("m", i), "paragraph"), text(pid("t", 100 * i), words(i))]).flat();
  const starts: number[] = [];
  for (let i = 0, at = 0; i < P; i++) { starts.push(at); at += 1 + words(i).length; }
  const plain: Doc = createDoc(sumTree(runs));
  const bold = Array.from({ length: P }, (_, i) => addMark(plain, starts[i]! + 4, starts[i]! + 10, "bold", pid("b", i), true));
  const seeded = apply(plain, tx(meta, ...bold));
  const c = counted(seeded.store);
  let d: Doc = { store: c.store, marks: seeded.marks };

  // A cold pass: every mark is new. The counts are read before the plain `project`, which reads
  // the same store, runs as the oracle.
  const p = projector();
  c.reset();
  const cold = p.project(d);
  expectPlacedOnce(c, anchorIds([...d.marks.ops()]));
  expect(cold).toEqual(project(d));

  // A mark-only edit on the same store: the new marks are placed once each.
  const italic = Array.from({ length: P }, (_, i) => addMark(d, starts[i]! + 12, starts[i]! + 16, "italic", pid("i", i), true));
  d = apply(d, tx(meta, ...italic));
  expect(d.store).toBe(c.store);
  c.reset();
  const warm = p.project(d);
  expectPlacedOnce(c, anchorIds([...d.marks.ops()].slice(P)));
  expect(warm).toEqual(project(d));
});

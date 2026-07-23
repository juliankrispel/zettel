// mergeCells/unmergeCells: merges APPEND (order-agnostic — overlap resolution is a READ-time
// concern for Task 2); unmerge TOMBSTONES via the existing addDead (never pruned), so a merge's
// cell content survives an unmerge. Mirrors the rows/cols append/tombstone pattern 1:1.
import { expect, test } from "vitest";
import { pid } from "@zettel/model";
import { tableIsland, applyTableChange, resolveMerges, cellKey, type TableProps } from "./index.js";

const propsOf = (island: ReturnType<typeof applyTableChange>): TableProps => island.props as unknown as TableProps;

test("mergeCells appends a Merge to props.merges", () => {
  const t = tableIsland(pid("a", 0), [pid("a", 1), pid("a", 2)], [pid("a", 3), pid("a", 4)]);
  const mergeId = pid("a", 5);
  const t2 = applyTableChange(t, {
    kind: "mergeCells",
    id: mergeId,
    anchorRow: pid("a", 1),
    anchorCol: pid("a", 3),
    rows: [pid("a", 1), pid("a", 2)],
    cols: [pid("a", 3), pid("a", 4)],
  });
  const merges = propsOf(t2).merges ?? [];
  expect(merges).toHaveLength(1);
  expect(merges[0]).toEqual({
    id: mergeId,
    anchorRow: pid("a", 1),
    anchorCol: pid("a", 3),
    rows: [pid("a", 1), pid("a", 2)],
    cols: [pid("a", 3), pid("a", 4)],
  });
});

test("two concurrent mergeCells (different ids) both survive — append, order-agnostic", () => {
  const t = tableIsland(pid("a", 0), [pid("a", 1), pid("a", 2), pid("a", 6)], [pid("a", 3), pid("a", 4)]);
  const m1 = pid("a", 5);
  const m2 = pid("b", 5);
  const t1 = applyTableChange(t, {
    kind: "mergeCells", id: m1, anchorRow: pid("a", 1), anchorCol: pid("a", 3),
    rows: [pid("a", 1), pid("a", 2)], cols: [pid("a", 3)],
  });
  // apply the second merge on top (simulating both concurrent ops landing, in either order)
  const t2 = applyTableChange(t1, {
    kind: "mergeCells", id: m2, anchorRow: pid("a", 6), anchorCol: pid("a", 4),
    rows: [pid("a", 6)], cols: [pid("a", 3), pid("a", 4)],
  });
  const ids = (propsOf(t2).merges ?? []).map((m) => m.id);
  expect(ids).toEqual([m1, m2]);

  // order-agnostic: applying in the opposite order yields the same SET of merges
  const u1 = applyTableChange(t, {
    kind: "mergeCells", id: m2, anchorRow: pid("a", 6), anchorCol: pid("a", 4),
    rows: [pid("a", 6)], cols: [pid("a", 3), pid("a", 4)],
  });
  const u2 = applyTableChange(u1, {
    kind: "mergeCells", id: m1, anchorRow: pid("a", 1), anchorCol: pid("a", 3),
    rows: [pid("a", 1), pid("a", 2)], cols: [pid("a", 3)],
  });
  const idsReversed = (propsOf(u2).merges ?? []).map((m) => m.id);
  expect(new Set(idsReversed)).toEqual(new Set(ids));
});

test("unmergeCells tombstones the id in deletedMerges but leaves it in merges", () => {
  const t = tableIsland(pid("a", 0), [pid("a", 1), pid("a", 2)], [pid("a", 3), pid("a", 4)]);
  const mergeId = pid("a", 5);
  const merged = applyTableChange(t, {
    kind: "mergeCells",
    id: mergeId,
    anchorRow: pid("a", 1),
    anchorCol: pid("a", 3),
    rows: [pid("a", 1), pid("a", 2)],
    cols: [pid("a", 3), pid("a", 4)],
  });
  const unmerged = applyTableChange(merged, { kind: "unmergeCells", id: mergeId });
  const p = propsOf(unmerged);
  expect((p.deletedMerges ?? []).some((id) => id.agent === mergeId.agent && id.counter === mergeId.counter)).toBe(true);
  // tombstone, not pruned: the merge itself is still present in props.merges
  expect(p.merges).toHaveLength(1);
  expect(p.merges?.[0]?.id).toEqual(mergeId);
});

// --- resolveMerges: the read-time span resolver. Each unit exercises ONE degeneracy rule
// and asserts BOTH the ResolveNote it emits AND the effective layout ({merges, covered}).

// Rule 0 (clean): a well-formed 1×2 merge resolves to one EffectiveMerge, no notes.
test("resolveMerges: clean 1x2 merge -> one EffectiveMerge (colSpan 2), covered = non-anchor cell, no notes", () => {
  const [r1, c1, c2, mId] = [pid("a", 1), pid("a", 2), pid("a", 3), pid("a", 9)];
  const t = tableIsland(pid("a", 0), [r1], [c1, c2]);
  const merged = applyTableChange(t, { kind: "mergeCells", id: mId, anchorRow: r1, anchorCol: c1, rows: [r1], cols: [c1, c2] });
  const { merges, covered, notes } = resolveMerges(propsOf(merged));
  expect(notes).toEqual([]);
  expect(merges).toEqual([{ id: mId, anchorRow: r1, anchorCol: c1, rowSpan: 1, colSpan: 2 }]);
  expect([...covered]).toEqual([cellKey(r1, c2)]);
});

// Rule 2 (removal keeps contiguity): removing the MIDDLE row of a 3-row merge closes the live
// grid up -> the span survives at rowSpan 2, NO dissolved-split note.
test("resolveMerges: middle row removed through a 3-row merge -> rowSpan 2, contiguous, no dissolve note", () => {
  const [r1, r2, r3, c1, mId] = [pid("a", 1), pid("a", 2), pid("a", 3), pid("a", 4), pid("a", 9)];
  const t = tableIsland(pid("a", 0), [r1, r2, r3], [c1]);
  const merged = applyTableChange(t, { kind: "mergeCells", id: mId, anchorRow: r1, anchorCol: c1, rows: [r1, r2, r3], cols: [c1] });
  const afterRemove = applyTableChange(merged, { kind: "removeRow", id: r2 });
  const { merges, covered, notes } = resolveMerges(propsOf(afterRemove));
  expect(notes).toEqual([]);
  expect(merges).toEqual([{ id: mId, anchorRow: r1, anchorCol: c1, rowSpan: 2, colSpan: 1 }]);
  expect([...covered]).toEqual([cellKey(r3, c1)]);
});

// Rule 2 (insertion-split): a merge over r0+r2 with a live row inserted BETWEEN them that is
// NOT in the merge -> the live rectangle is non-contiguous -> dissolved-split, no EffectiveMerge.
test("resolveMerges: insertion between merged rows splits the span -> dissolved-split, no EffectiveMerge", () => {
  const [r0, r2, c1, mId] = [pid("a", 1), pid("a", 2), pid("a", 4), pid("a", 9)];
  const t = tableIsland(pid("a", 0), [r0, r2], [c1]);
  const merged = applyTableChange(t, { kind: "mergeCells", id: mId, anchorRow: r0, anchorCol: c1, rows: [r0, r2], cols: [c1] });
  // insert a live row (counter 3) between r0 and r2 in the live order, NOT part of the merge
  const rMid = pid("a", 3);
  const afterInsert = applyTableChange(merged, { kind: "addRow", id: rMid, after: r0 });
  // sanity: rMid landed between the two merged rows in the live order
  expect(propsOf(afterInsert).rowIds).toEqual([r0, rMid, r2]);
  const { merges, covered, notes } = resolveMerges(propsOf(afterInsert));
  expect(notes).toEqual([{ kind: "dissolved-split", mergeId: mId }]);
  expect(merges).toEqual([]);
  expect([...covered]).toEqual([]);
});

// Rule 3 (overlap, LWW higher-id-wins): two merges sharing a live cell. ids A < B -> B stands,
// A is dissolved with winnerId B.
test("resolveMerges: overlapping merges resolve by LWW -> lower id dissolved with winnerId = higher id", () => {
  const [r1, r2, c1, c2] = [pid("a", 1), pid("a", 2), pid("a", 3), pid("a", 4)];
  const A = pid("a", 5), B = pid("b", 5); // pidCompare: "a" < "b" so A < B
  const t = tableIsland(pid("a", 0), [r1, r2], [c1, c2]);
  const withA = applyTableChange(t, { kind: "mergeCells", id: A, anchorRow: r1, anchorCol: c1, rows: [r1, r2], cols: [c1] });
  const withB = applyTableChange(withA, { kind: "mergeCells", id: B, anchorRow: r1, anchorCol: c1, rows: [r1], cols: [c1, c2] });
  const { merges, notes } = resolveMerges(propsOf(withB));
  expect(notes).toEqual([{ kind: "dissolved-overlap", loserId: A, winnerId: B }]);
  expect(merges).toEqual([{ id: B, anchorRow: r1, anchorCol: c1, rowSpan: 1, colSpan: 2 }]);
});

// Rule 4 (anchor promotion): the merge's anchor row is removed but other covered cells stay live
// -> anchor is promoted to the first live covered cell (top-left in live order).
test("resolveMerges: dead anchor row -> anchor-promoted to first live covered cell", () => {
  const [r1, r2, c1, c2, mId] = [pid("a", 1), pid("a", 2), pid("a", 3), pid("a", 4), pid("a", 9)];
  const t = tableIsland(pid("a", 0), [r1, r2], [c1, c2]);
  const merged = applyTableChange(t, { kind: "mergeCells", id: mId, anchorRow: r1, anchorCol: c1, rows: [r1, r2], cols: [c1, c2] });
  const afterRemove = applyTableChange(merged, { kind: "removeRow", id: r1 });
  const { merges, covered, notes } = resolveMerges(propsOf(afterRemove));
  expect(notes).toEqual([{ kind: "anchor-promoted", mergeId: mId, fromRow: r1, fromCol: c1, toRow: r2, toCol: c1 }]);
  expect(merges).toEqual([{ id: mId, anchorRow: r2, anchorCol: c1, rowSpan: 1, colSpan: 2 }]);
  expect([...covered]).toEqual([cellKey(r2, c2)]);
});

// Rule 1 (all-dead): the merge's entire covered region is removed -> dropped-empty, no EffectiveMerge.
test("resolveMerges: fully-removed covered region -> dropped-empty, no EffectiveMerge", () => {
  const [r1, r2, c1, mId] = [pid("a", 1), pid("a", 2), pid("a", 3), pid("a", 9)];
  const t = tableIsland(pid("a", 0), [r1, r2], [c1]);
  const merged = applyTableChange(t, { kind: "mergeCells", id: mId, anchorRow: r1, anchorCol: c1, rows: [r1], cols: [c1] });
  const afterRemove = applyTableChange(merged, { kind: "removeRow", id: r1 });
  const { merges, covered, notes } = resolveMerges(propsOf(afterRemove));
  expect(notes).toEqual([{ kind: "dropped-empty", mergeId: mId }]);
  expect(merges).toEqual([]);
  expect([...covered]).toEqual([]);
});

// Determinism: same props -> identical {merges, covered, notes} across repeated calls.
test("resolveMerges: deterministic — repeated calls on the same props are identical", () => {
  const [r1, r2, c1, c2] = [pid("a", 1), pid("a", 2), pid("a", 3), pid("a", 4)];
  const A = pid("a", 5), B = pid("b", 5);
  const t = tableIsland(pid("a", 0), [r1, r2], [c1, c2]);
  const withA = applyTableChange(t, { kind: "mergeCells", id: A, anchorRow: r1, anchorCol: c1, rows: [r1, r2], cols: [c1] });
  const withB = applyTableChange(withA, { kind: "mergeCells", id: B, anchorRow: r1, anchorCol: c1, rows: [r1], cols: [c1, c2] });
  const props = propsOf(withB);
  const a = resolveMerges(props), b = resolveMerges(props);
  expect(a.merges).toEqual(b.merges);
  expect([...a.covered]).toEqual([...b.covered]);
  expect(a.notes).toEqual(b.notes);
});

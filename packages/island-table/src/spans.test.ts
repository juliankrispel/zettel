// mergeCells/unmergeCells: merges APPEND (order-agnostic — overlap resolution is a READ-time
// concern for Task 2); unmerge TOMBSTONES via the existing addDead (never pruned), so a merge's
// cell content survives an unmerge. Mirrors the rows/cols append/tombstone pattern 1:1.
import { expect, test } from "vitest";
import { pid } from "@zettel/model";
import { tableIsland, applyTableChange, type TableProps } from "./index.js";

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

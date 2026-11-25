// @vitest-environment jsdom
// mergeCells/unmergeCells: merges APPEND (order-agnostic — overlap resolution is a READ-time
// concern for Task 2); unmerge writes an LWW liveness-register entry via the existing
// writeLiveness (mergeLiveness, never pruned), so a merge's cell content survives an unmerge.
// Mirrors the rows/cols append/register-write pattern 1:1 (ADR 016).
//
// (jsdom environment is declared file-wide above because Task 3's render tests, appended at
// the bottom, build real DOM `<table>`s — the pure resolveMerges tests above don't need DOM
// and are unaffected by running under jsdom.)
import { expect, test } from "vitest";
import { pid, doc, marker, text } from "@zettel/model";
import { project } from "@zettel/projection";
import { render } from "@zettel/view-dom";
import { getIslandView } from "@zettel/view-dom/island-registry";
import { tableIsland, applyTableChange, resolveMerges, cellKey, registerTableIsland, pidKey, type TableProps } from "./index.js";

registerTableIsland(); // idempotent; render()-based tests below need the view facet registered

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
  }, 0);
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
  }, 0);
  // apply the second merge on top (simulating both concurrent ops landing, in either order)
  const t2 = applyTableChange(t1, {
    kind: "mergeCells", id: m2, anchorRow: pid("a", 6), anchorCol: pid("a", 4),
    rows: [pid("a", 6)], cols: [pid("a", 3), pid("a", 4)],
  }, 0);
  const ids = (propsOf(t2).merges ?? []).map((m) => m.id);
  expect(ids).toEqual([m1, m2]);

  // order-agnostic: applying in the opposite order yields the same SET of merges
  const u1 = applyTableChange(t, {
    kind: "mergeCells", id: m2, anchorRow: pid("a", 6), anchorCol: pid("a", 4),
    rows: [pid("a", 6)], cols: [pid("a", 3), pid("a", 4)],
  }, 0);
  const u2 = applyTableChange(u1, {
    kind: "mergeCells", id: m1, anchorRow: pid("a", 1), anchorCol: pid("a", 3),
    rows: [pid("a", 1), pid("a", 2)], cols: [pid("a", 3)],
  }, 0);
  const idsReversed = (propsOf(u2).merges ?? []).map((m) => m.id);
  expect(new Set(idsReversed)).toEqual(new Set(ids));
});

test("unmergeCells writes a dead entry into mergeLiveness but leaves the merge in props.merges", () => {
  const t = tableIsland(pid("a", 0), [pid("a", 1), pid("a", 2)], [pid("a", 3), pid("a", 4)]);
  const mergeId = pid("a", 5);
  const merged = applyTableChange(t, {
    kind: "mergeCells",
    id: mergeId,
    anchorRow: pid("a", 1),
    anchorCol: pid("a", 3),
    rows: [pid("a", 1), pid("a", 2)],
    cols: [pid("a", 3), pid("a", 4)],
  }, 0);
  const lid = pid("lid", 1);
  const unmerged = applyTableChange(merged, { kind: "setMergeLiveness", id: mergeId, deleted: true, livenessId: lid }, 0);
  const p = propsOf(unmerged);
  expect(p.mergeLiveness?.[pidKey(mergeId)]).toEqual({ deleted: true, livenessId: lid });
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
  const merged = applyTableChange(t, { kind: "mergeCells", id: mId, anchorRow: r1, anchorCol: c1, rows: [r1], cols: [c1, c2] }, 0);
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
  const merged = applyTableChange(t, { kind: "mergeCells", id: mId, anchorRow: r1, anchorCol: c1, rows: [r1, r2, r3], cols: [c1] }, 0);
  const afterRemove = applyTableChange(merged, { kind: "setRowLiveness", id: r2, deleted: true, livenessId: pid("lid", 2) }, 0);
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
  const merged = applyTableChange(t, { kind: "mergeCells", id: mId, anchorRow: r0, anchorCol: c1, rows: [r0, r2], cols: [c1] }, 0);
  // insert a live row (counter 3) between r0 and r2 in the live order, NOT part of the merge
  const rMid = pid("a", 3);
  const afterInsert = applyTableChange(merged, { kind: "addRow", id: rMid, after: r0 }, 0);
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
  const withA = applyTableChange(t, { kind: "mergeCells", id: A, anchorRow: r1, anchorCol: c1, rows: [r1, r2], cols: [c1] }, 0);
  const withB = applyTableChange(withA, { kind: "mergeCells", id: B, anchorRow: r1, anchorCol: c1, rows: [r1], cols: [c1, c2] }, 0);
  const { merges, notes } = resolveMerges(propsOf(withB));
  expect(notes).toEqual([{ kind: "dissolved-overlap", loserId: A, winnerId: B }]);
  expect(merges).toEqual([{ id: B, anchorRow: r1, anchorCol: c1, rowSpan: 1, colSpan: 2 }]);
});

// Rule 4 (anchor promotion): the merge's anchor row is removed but other covered cells stay live
// -> anchor is promoted to the first live covered cell (top-left in live order).
test("resolveMerges: dead anchor row -> anchor-promoted to first live covered cell", () => {
  const [r1, r2, c1, c2, mId] = [pid("a", 1), pid("a", 2), pid("a", 3), pid("a", 4), pid("a", 9)];
  const t = tableIsland(pid("a", 0), [r1, r2], [c1, c2]);
  const merged = applyTableChange(t, { kind: "mergeCells", id: mId, anchorRow: r1, anchorCol: c1, rows: [r1, r2], cols: [c1, c2] }, 0);
  const afterRemove = applyTableChange(merged, { kind: "setRowLiveness", id: r1, deleted: true, livenessId: pid("lid", 3) }, 0);
  const { merges, covered, notes } = resolveMerges(propsOf(afterRemove));
  expect(notes).toEqual([{ kind: "anchor-promoted", mergeId: mId, fromRow: r1, fromCol: c1, toRow: r2, toCol: c1 }]);
  expect(merges).toEqual([{ id: mId, anchorRow: r2, anchorCol: c1, rowSpan: 1, colSpan: 2 }]);
  expect([...covered]).toEqual([cellKey(r2, c2)]);
});

// Rule 1 (all-dead): the merge's entire covered region is removed -> dropped-empty, no EffectiveMerge.
test("resolveMerges: fully-removed covered region -> dropped-empty, no EffectiveMerge", () => {
  const [r1, r2, c1, mId] = [pid("a", 1), pid("a", 2), pid("a", 3), pid("a", 9)];
  const t = tableIsland(pid("a", 0), [r1, r2], [c1]);
  const merged = applyTableChange(t, { kind: "mergeCells", id: mId, anchorRow: r1, anchorCol: c1, rows: [r1], cols: [c1] }, 0);
  const afterRemove = applyTableChange(merged, { kind: "setRowLiveness", id: r1, deleted: true, livenessId: pid("lid", 4) }, 0);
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
  const withA = applyTableChange(t, { kind: "mergeCells", id: A, anchorRow: r1, anchorCol: c1, rows: [r1, r2], cols: [c1] }, 0);
  const withB = applyTableChange(withA, { kind: "mergeCells", id: B, anchorRow: r1, anchorCol: c1, rows: [r1], cols: [c1, c2] }, 0);
  const props = propsOf(withB);
  const a = resolveMerges(props), b = resolveMerges(props);
  expect(a.merges).toEqual(b.merges);
  expect([...a.covered]).toEqual([...b.covered]);
  expect(a.notes).toEqual(b.notes);
});

// --- Task 3: span-aware renderTable + binding (jsdom render units). Builds a real doc via
// project()+render() (the same pipeline mount.ts drives) and inspects the resulting DOM.

const ISLAND = pid("t", 0);
const cellDoc = (txt: string, agent: string): ReturnType<typeof doc> =>
  doc(marker(pid(`${agent}m`, 0), "paragraph"), text(pid(`${agent}x`, 0), txt));

// A table island wrapped in a top-level doc, ready for project()+render().
const wrap = (island: ReturnType<typeof applyTableChange>) => doc(marker(pid("p", 0), "paragraph"), island);

test("renderTable: a 1x2 merge renders one spanning cell with both source documents visible", () => {
  const [r0, c0, c1, mId] = [pid("r", 0), pid("c", 0), pid("c", 1), pid("mg", 0)];
  const t = tableIsland(ISLAND, [r0], [c0, c1], {
    [cellKey(r0, c0)]: cellDoc("A", "a"),
    [cellKey(r0, c1)]: cellDoc("B", "b"),
  });
  const merged = applyTableChange(t, { kind: "mergeCells", id: mId, anchorRow: r0, anchorCol: c0, rows: [r0], cols: [c0, c1] }, 0);
  const d = wrap(merged);
  const { root } = render(d, project(d));

  const trs = root.querySelectorAll("tr");
  expect(trs).toHaveLength(1);
  const tds = trs[0]!.querySelectorAll("td");
  expect(tds).toHaveLength(1); // the covered cell's <td> is omitted
  expect(tds[0]!.getAttribute("colspan")).toBe("2");
  expect(tds[0]!.getAttribute("rowspan")).toBeNull(); // rowSpan 1 -> attribute omitted
  expect(tds[0]!.textContent).toBe("AB");
  expect(tds[0]!.getAttribute("data-z-table-cell")).toBe(`${ISLAND.agent}:${ISLAND.counter}|${cellKey(r0, c0)}`);
  expect(tds[0]!.querySelectorAll(":scope > [data-z-slot]")).toHaveLength(2);
});

test("renderTable: a 2x1 merge renders <td rowspan=2> at the anchor; the covered cell's row lacks that column's <td>", () => {
  const [r0, r1, c0, mId] = [pid("r", 0), pid("r", 1), pid("c", 0), pid("mg", 0)];
  const t = tableIsland(ISLAND, [r0, r1], [c0], {
    [cellKey(r0, c0)]: cellDoc("A", "a"),
    [cellKey(r1, c0)]: cellDoc("B", "b"),
  });
  const merged = applyTableChange(t, { kind: "mergeCells", id: mId, anchorRow: r0, anchorCol: c0, rows: [r0, r1], cols: [c0] }, 0);
  const d = wrap(merged);
  const { root } = render(d, project(d));

  const trs = root.querySelectorAll("tr");
  expect(trs).toHaveLength(2);
  const row0Tds = trs[0]!.querySelectorAll("td");
  expect(row0Tds).toHaveLength(1);
  expect(row0Tds[0]!.getAttribute("rowspan")).toBe("2");
  expect(row0Tds[0]!.getAttribute("colspan")).toBeNull(); // colSpan 1 -> attribute omitted
  expect(row0Tds[0]!.textContent).toBe("AB");
  const row1Tds = trs[1]!.querySelectorAll("td");
  expect(row1Tds).toHaveLength(0); // the only column in row 1 is covered -> no <td> at all
});

test("renderTable: a plain table (no merges) renders identically to before — every cell a <td>, no colspan/rowspan attrs", () => {
  const [r0, c0, c1] = [pid("r", 0), pid("c", 0), pid("c", 1)];
  const t = tableIsland(ISLAND, [r0], [c0, c1], {
    [cellKey(r0, c0)]: cellDoc("A", "a"),
    [cellKey(r0, c1)]: cellDoc("B", "b"),
  });
  const d = wrap(t);
  const { root } = render(d, project(d));

  const trs = root.querySelectorAll("tr");
  expect(trs).toHaveLength(1);
  const tds = trs[0]!.querySelectorAll("td");
  expect(tds).toHaveLength(2); // both cells rendered -- nothing covered
  for (const td of tds) {
    expect(td.getAttribute("colspan")).toBeNull();
    expect(td.getAttribute("rowspan")).toBeNull();
  }
  expect(tds[0]!.textContent).toBe("A");
  expect(tds[1]!.textContent).toBe("B");
});

test("enumerateHosts: a merged cell keeps every source document independently editable", () => {
  const [r0, c0, c1, mId] = [pid("r", 0), pid("c", 0), pid("c", 1), pid("mg", 0)];
  const t = tableIsland(ISLAND, [r0], [c0, c1], {
    [cellKey(r0, c0)]: cellDoc("A", "a"),
    [cellKey(r0, c1)]: cellDoc("B", "b"),
  });
  const merged = applyTableChange(t, { kind: "mergeCells", id: mId, anchorRow: r0, anchorCol: c0, rows: [r0], cols: [c0, c1] }, 0);
  const d = wrap(merged);
  const { root } = render(d, project(d));
  const tableEl = root.querySelector("table")!;
  expect(tableEl).toBeTruthy();

  const hosts = getIslandView("table")!.binding!.enumerateHosts(tableEl, ISLAND);
  expect(hosts).toHaveLength(2);
  expect(hosts[0]!.slotPath).toEqual([{ islandId: ISLAND, slotId: cellKey(r0, c0) }]);
  expect(hosts[0]!.host.textContent).toBe("A");
  expect(hosts[1]!.slotPath).toEqual([{ islandId: ISLAND, slotId: cellKey(r0, c1) }]);
  expect(hosts[1]!.host.textContent).toBe("B");

  // The covered cell's content remains its own slot rather than being copied or flattened.
  expect(merged.slots[cellKey(r0, c1)]).toBeDefined();
});

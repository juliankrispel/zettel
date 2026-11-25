import { expect, test } from "vitest";
import { apply, createAllocator, doc, marker, pid, text, tx, readingOf, spliceAt, addMark } from "@zettel/model";
import { blockInsertionOps, insertionSiteAt } from "./block-insertion.js";

const empty = () => doc(marker(pid("a", 0), "paragraph"));
const sel = (from = 1, to = from) => ({ from, to, path: [] });

test("eligibility requires an empty live leaf and reports containment by menu kind", () => {
  expect(insertionSiteAt(empty(), sel())?.kinds).toHaveLength(11);
  expect(insertionSiteAt(empty(), sel(0))).toBeNull();
  expect(insertionSiteAt(empty(), sel(1, 2))).toBeNull();
  expect(insertionSiteAt(empty(), sel(5))).toBeNull();
  expect(insertionSiteAt(doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), " ")), sel())).toBeNull();
  expect(insertionSiteAt(empty(), { ...sel(), path: [{ islandId: pid("a", 9), slotId: "cell" }] })).toBeNull();
  const quote = doc(marker(pid("a", 0), "blockquote"), marker(pid("a", 1), "paragraph", {}, pid("a", 0)));
  expect(insertionSiteAt(quote, sel())).toBeNull();
  expect(insertionSiteAt(quote, sel(2))?.kinds).toContain("table");
  expect(insertionSiteAt(quote, sel(2))?.kinds).not.toContain("details");
  const card = apply(quote, tx({ origin: "user", agent: "a" }, addMark(quote, 0, 1, "kind", pid("a", 10), "question")));
  expect(insertionSiteAt(card, sel(2))).toBeNull();
});

test("Details replaces the empty host in place, preserves its parent, and selects its summary", () => {
  const parent = pid("a", 0);
  const before = doc(marker(parent, "details"), text(pid("a", 10), "Outer"),
    marker(pid("a", 1), "paragraph", {}, parent), marker(pid("a", 2), "paragraph"), text(pid("a", 20), "After"));
  const site = insertionSiteAt(before, sel(7))!;
  const built = blockInsertionOps(before, createAllocator("b", 1), "details", site, 0)!;
  const after = apply(before, tx({ origin: "user", agent: "a" }, ...built.ops));
  const runs = [...after.store.runs()].filter((r) => !r.deleted);
  expect(runs.map((r) => r.kind === "marker" ? r.markerType : r.kind === "text" ? r.text : r.kind))
    .toEqual(["details", "Outer", "details", "Details", "paragraph", "paragraph", "After"]);
  expect(after.store.isDeleted(pid("a", 1))).toBe(true);
  const inserted = readingOf(after).blockAt(built.select.lo)!;
  expect(readingOf(after).blockInfo(inserted)?.parent).toEqual(parent);
  expect(built.select).toEqual({ lo: 7, hi: 14 });
  expect(built.focus).toBeUndefined();
});

test("a stale or populated site refuses instead of moving the insert", () => {
  const before = empty();
  const site = insertionSiteAt(before, sel())!;
  const after = apply(before, tx({ origin: "user", agent: "a" }, spliceAt(before, 1, 0, [text(pid("a", 2), "ink")])));
  const alloc = createAllocator("b", 1);
  expect(blockInsertionOps(after, alloc, "details", site, 0)).toBeNull();
  expect(blockInsertionOps(before, alloc, "details", { ...site, block: "missing" }, 0)).toBeNull();
  expect(alloc.alloc(1)[0]!.counter).toBe(1);
});

test("Table keeps exactly one paragraph carrier in place with a 3×3 island", async () => {
  const { registerTableIsland } = await import("@zettel/island-table");
  registerTableIsland();
  const before = doc(marker(pid("a", 0), "paragraph"), marker(pid("a", 1), "heading"), text(pid("a", 2), "After"));
  const built = blockInsertionOps(before, createAllocator("b", 1), "table", insertionSiteAt(before, sel())!, 0)!;
  const after = apply(before, tx({ origin: "user", agent: "a" }, ...built.ops));
  const runs = [...after.store.runs()].filter((r) => !r.deleted);
  expect(runs.map((r) => r.kind)).toEqual(["marker", "island", "marker", "text"]);
  expect(runs[0]).toMatchObject({ id: pid("a", 0), markerType: "paragraph" });
  expect(runs[1]).toMatchObject({ islandType: "table", props: { rowIds: expect.any(Array), colIds: expect.any(Array) } });
  if (runs[1]!.kind !== "island") throw new Error("missing table");
  expect((runs[1]!.props as { rowIds: unknown[] }).rowIds).toHaveLength(3);
  expect((runs[1]!.props as { colIds: unknown[] }).colIds).toHaveLength(3);
  expect(built.select).toEqual({ lo: 1, hi: 1 });
  expect(built.focus).toEqual({ island: "b:1", slot: "b:1|b:2|b:5" });
  expect([...runs[1]!.slots["b:2|b:5"]!.store.runs()]).toMatchObject([
    { kind: "marker", id: pid("b", 8), markerType: "paragraph" },
  ]);
  expect(insertionSiteAt(after, sel())).toBeNull();
});

test("Details refuses a replacement whose delete bid would lose", () => {
  const before = empty();
  const stamped = apply(before, tx({ origin: "user", agent: "a" }, {
    op: "splice", deleteIds: [], reviveIds: [pid("a", 0)], livenessId: pid("z", 100),
  }));
  expect(blockInsertionOps(stamped, createAllocator("b", 1), "details", insertionSiteAt(stamped, sel())!, 0)).toBeNull();
});

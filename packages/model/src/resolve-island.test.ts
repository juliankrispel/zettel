import { describe, test, expect } from "vitest";
import {
  emptyDoc, apply, pid, findIsland, requireIsland, IslandAbsentError, docAtPath,
  serializePositionId, defineIslandModel, type Skip,
} from "./index.js";
import { arrayStore } from "./array-store.js";
import type { IslandRun } from "./runs.js";

const isl = (peer: string, c: number): IslandRun => ({
  kind: "island", id: pid(peer, c), islandType: "comment-thread", props: {}, slots: { body: emptyDoc() },
});
const meta = { origin: "test", peer: "t" };
const placedDoc = (i: IslandRun) => ({ store: arrayStore([i]), markOps: [], unplaced: new Map() });
const unplacedDoc = (i: IslandRun) => ({ ...emptyDoc(), unplaced: new Map([[serializePositionId(i.id), i]]) });

describe("the resolution seam (spec §2)", () => {
  test("finds a placed island, placement 'placed'", () => {
    const i = isl("a", 0);
    expect(findIsland(placedDoc(i), i.id)).toEqual({ island: i, placement: "placed" });
  });
  test("finds an unplaced island, placement 'unplaced'", () => {
    const i = isl("a", 0);
    expect(findIsland(unplacedDoc(i), i.id)!.placement).toBe("unplaced");
  });
  test("absence is undefined from findIsland and a NAMED throw from requireIsland", () => {
    expect(findIsland(emptyDoc(), pid("a", 7))).toBeUndefined();
    expect(() => requireIsland(emptyDoc(), pid("a", 7))).toThrow(IslandAbsentError);
    expect(() => requireIsland(emptyDoc(), pid("a", 7))).toThrow(/a@7|a:7/);
  });
  test("docAtPath: a missing ISLAND refuses; a missing SLOT on a found island is an empty doc", () => {
    const i = isl("a", 0);
    expect(() => docAtPath(placedDoc(i), [{ islandId: pid("z", 9), slotId: "body" }])).toThrow(IslandAbsentError);
    const d = docAtPath(unplacedDoc(i), [{ islandId: i.id, slotId: "not-yet-written" }]);
    expect(d.store.liveLength()).toBe(0); // lazily-created state, not an absence (spec §2 census)
  });
  test("a path-scoped splice reaches an UNPLACED island's slot and folds into the map", () => {
    const i = isl("a", 0);
    const d = apply(unplacedDoc(i), { meta, ops: [{
      op: "splice", deleteIds: [],
      insert: { after: "doc-start", content: [{ kind: "text", startId: pid("t", 0), text: "hi", attrs: {} }] },
      path: [{ islandId: i.id, slotId: "body" }],
    }] });
    const body = d.unplaced.get(serializePositionId(i.id))!.slots["body"]!;
    expect([...body.store.runs()].some((r) => r.kind === "text" && r.text === "hi")).toBe(true);
  });
  test("an island change op (via facet) reaches an unplaced island", () => {
    const TYPE = "resolve-island-test-probe/v1";
    defineIslandModel(TYPE, {
      applyChange: (island, change) => ({ ...island, props: { ...island.props, ...(change as Record<string, unknown>) } }),
      fieldTouches: {},
    });
    const i: IslandRun = { kind: "island", id: pid("a", 0), islandType: TYPE, props: {}, slots: { body: emptyDoc() } };
    const d = apply(unplacedDoc(i), { meta, ops: [{ op: "island", islandId: i.id, change: { seen: true } }] });
    expect(d.unplaced.get(serializePositionId(i.id))!.props).toEqual({ seen: true });
  });
  test("G13: an op naming an absent island still skips with island-absent", () => {
    const skips: Skip[] = [];
    const d = apply(emptyDoc(), { meta, ops: [{
      op: "splice", deleteIds: [],
      insert: { after: "doc-start", content: [{ kind: "text", startId: pid("t", 0), text: "hi", attrs: {} }] },
      path: [{ islandId: pid("missing", 9), slotId: "body" }],
    }] }, (s) => skips.push(s));
    expect(skips).toEqual([expect.objectContaining({ code: "island-absent" })]);
    expect(d.unplaced.size).toBe(0);
    expect(d.store.liveLength()).toBe(0);
  });
});

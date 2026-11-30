import { describe, test, expect } from "vitest";
import {
  emptyDoc, apply, pid, findIsland, requireIsland, IslandAbsentError, docAtPath, findIslandAt,
  type Skip,
} from "./index.js";
import { arrayStore } from "./array-store.js";
import type { IslandRun } from "./runs.js";

const isl = (peer: string, c: number): IslandRun => ({
  kind: "island", id: pid(peer, c), islandType: "comment-thread", props: {}, slots: { body: emptyDoc() },
});
const meta = { origin: "test", peer: "t" };
const placedDoc = (i: IslandRun) => ({ store: arrayStore([i]), markOps: [] });

describe("the resolution seam (spec §2)", () => {
  test("finds a placed island", () => {
    const i = isl("a", 0);
    expect(findIsland(placedDoc(i), i.id)).toEqual({ island: i });
  });
  test("absence is undefined from findIsland and a NAMED throw from requireIsland", () => {
    expect(findIsland(emptyDoc(), pid("a", 7))).toBeUndefined();
    expect(() => requireIsland(emptyDoc(), pid("a", 7))).toThrow(IslandAbsentError);
    expect(() => requireIsland(emptyDoc(), pid("a", 7))).toThrow(/a@7|a:7/);
  });
  test("docAtPath: a missing ISLAND refuses; a missing SLOT on a found island is an empty doc", () => {
    const i = isl("a", 0);
    expect(() => docAtPath(placedDoc(i), [{ islandId: pid("z", 9), slotId: "body" }])).toThrow(IslandAbsentError);
    const d = docAtPath(placedDoc(i), [{ islandId: i.id, slotId: "not-yet-written" }]);
    expect(d.store.liveLength()).toBe(0); // lazily-created state, not an absence (spec §2 census)
  });
  // The mount's cell bindings rely on this: a binding may read its island's slot after the
  // island was deleted (an undo of its insertion), and that read must not refuse.
  test("a DELETED island still resolves: findIsland finds it and docAtPath reads its slot", () => {
    const i = isl("a", 0);
    const skips: Skip[] = [];
    const d = apply(placedDoc(i), { meta, ops: [{ op: "splice", deleteIds: [i.id], livenessId: pid("t", 1) }] }, (s) => skips.push(s));
    expect(skips).toEqual([]);
    expect(d.store.liveLength()).toBe(0); // fixture check: the island really is deleted
    expect(findIsland(d, i.id)?.island.id).toEqual(i.id);
    expect(() => docAtPath(d, [{ islandId: i.id, slotId: "body" }])).not.toThrow();
  });
  test.each(["__proto__", "constructor", "toString"])("docAtPath: slot id %s on an island that never wrote it is an unwritten slot", (slotId) => {
    const i = isl("a", 0);
    const d = docAtPath(placedDoc(i), [{ islandId: i.id, slotId }]);
    expect(typeof d.store.liveLength).toBe("function");
    expect(d.store.liveLength()).toBe(0);
  });
  test("findIslandAt: an inherited slot name finds nothing and does not throw", () => {
    const i = isl("a", 0);
    expect(findIslandAt(placedDoc(i), [{ islandId: i.id, slotId: "constructor" }], pid("z", 1))).toBeUndefined();
  });
  test("a path splice into slot \"__proto__\" lands in an own slot and leaves the prototypes alone", () => {
    const i = isl("a", 0);
    const skips: Skip[] = [];
    const path = [{ islandId: i.id, slotId: "__proto__" }];
    const d = apply(placedDoc(i), { meta, ops: [{
      op: "splice", deleteIds: [],
      insert: { after: "doc-start", content: [{ kind: "text", startId: pid("t", 0), text: "hi", attrs: {} }] },
      path,
    }] }, (s) => skips.push(s));
    expect(skips).toEqual([]);
    expect(docAtPath(d, path).store.liveLength()).toBe(2);
    const island = requireIsland(d, i.id).island;
    expect(Object.getPrototypeOf(island.slots)).toBe(Object.prototype);
    expect(Object.hasOwn(island.slots, "__proto__")).toBe(true);
    expect(Object.hasOwn(island.slots, "body")).toBe(true);
    expect(({} as { store?: unknown }).store).toBeUndefined();
  });
  test("G13: an op naming an absent island still skips with island-absent", () => {
    const skips: Skip[] = [];
    const d = apply(emptyDoc(), { meta, ops: [{
      op: "splice", deleteIds: [],
      insert: { after: "doc-start", content: [{ kind: "text", startId: pid("t", 0), text: "hi", attrs: {} }] },
      path: [{ islandId: pid("missing", 9), slotId: "body" }],
    }] }, (s) => skips.push(s));
    expect(skips).toEqual([expect.objectContaining({ code: "island-absent" })]);
    expect(d.store.liveLength()).toBe(0);
  });
});

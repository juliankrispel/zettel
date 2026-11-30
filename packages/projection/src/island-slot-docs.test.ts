import { beforeAll, expect, test } from "vitest";
import { addMark, apply, doc, marker, pid, spliceAt, text, tx, type Doc, type IslandRun, type Path } from "@zettel/model";
import { PROBE_TYPE, cellKey, probeIsland, registerBuiltinIslandsForTest, tableIsland } from "@zettel/test-islands";
import { islandSlotDocs, project, projector, type ChildNode, type IslandNode, type ProjTree } from "./index.js";

beforeAll(() => registerBuiltinIslandsForTest());

const islandNodes = (tree: ProjTree): IslandNode[] => {
  const out: IslandNode[] = [];
  const walk = (children: readonly ChildNode[]): void => {
    for (const c of children) {
      walk(c.children);
      if (c.kind !== "block") continue;
      for (const i of c.inline) {
        if (i.kind !== "island") continue;
        out.push(i);
        for (const s of Object.values(i.slots)) walk(s.children);
      }
    }
  };
  walk(tree.children);
  return out;
};
const islandRuns = (d: Doc): IslandRun[] => [...d.store.runs()].filter((r): r is IslandRun => r.kind === "island");
const body = (s: string, n: number): Doc => doc(marker(pid("bm", n), "paragraph"), text(pid("bx", n), s));
const P = pid("prb", 0);
const path: Path = [{ islandId: P, slotId: "body" }];

test("islandSlotDocs(node) is the island run's own slots object, for a type with no facet", () => {
  const d = doc(marker(pid("p", 0), "paragraph"), probeIsland(P, body("hi", 0)));
  const [node] = islandNodes(project(d));
  expect(islandSlotDocs(node!) === islandRuns(d)[0]!.slots).toBe(true);
});

test("islandSlotDocs(node) is the island run's own slots object, for a type with a projection facet (the table)", () => {
  const T = pid("t", 0), R = pid("r", 0), C = pid("c", 0);
  const d = doc(marker(pid("p", 0), "paragraph"), tableIsland(T, [R], [C], { [cellKey(R, C)]: body("cell", 1) }));
  const [node] = islandNodes(project(d));
  expect(node!.islandType).toBe("table");
  expect(islandSlotDocs(node!) === islandRuns(d)[0]!.slots).toBe(true);
});

test("islandSlotDocs(node) answers for an island nested in a slot", () => {
  const inner = doc(marker(pid("im", 0), "paragraph"), probeIsland(pid("in", 0), body("deep", 2)));
  const d = doc(marker(pid("p", 0), "paragraph"), probeIsland(P, inner));
  const [outer, nested] = islandNodes(project(d));
  const innerRun = islandRuns(islandRuns(d)[0]!.slots["body"]!)[0]!;
  expect(islandSlotDocs(outer!) === islandRuns(d)[0]!.slots).toBe(true);
  expect(islandSlotDocs(nested!) === innerRun.slots).toBe(true);
});

test("the incremental projector answers the new slots object after a slot edit, warm as well as cold", () => {
  const d = doc(marker(pid("p", 0), "paragraph"), probeIsland(P, body("hi", 0)));
  const p = projector();
  const cold = islandNodes(p.project(d))[0]!;
  expect(islandSlotDocs(cold) === islandRuns(d)[0]!.slots).toBe(true);

  const slot = islandRuns(d)[0]!.slots["body"]!;
  const edited = apply(d, tx({ peer: "a", origin: "test" }, spliceAt(slot, 2, 0, [text(pid("a", 0), "!")], undefined, path)));
  const warm = islandNodes(p.project(edited))[0]!;
  expect(islandSlotDocs(warm) === islandRuns(edited)[0]!.slots).toBe(true);
  expect(islandSlotDocs(warm) === islandRuns(d)[0]!.slots).toBe(false);
});

test("islandSlotDocs is undefined for a node built by hand", () => {
  const node: IslandNode = { kind: "island", id: P, islandType: PROBE_TYPE, props: {}, attrs: {}, slots: {} };
  expect(islandSlotDocs(node)).toBeUndefined();
});

test("two projections of converged documents still compare equal", () => {
  const base = doc(marker(pid("p", 0), "paragraph"), probeIsland(P, body("hello", 0)));
  const slot = islandRuns(base)[0]!.slots["body"]!;
  const a = tx({ peer: "a", origin: "test" }, addMark(slot, 0, 2, "bold", pid("a", 0), true, path));
  const b = tx({ peer: "b", origin: "test" }, addMark(slot, 1, 4, "italic", pid("b", 0), true, path));
  const ab = apply(apply(base, a), b);
  const ba = apply(apply(base, b), a);
  expect(islandRuns(ab)[0]!.slots["body"]!.markOps.map((m) => m.id)).not.toEqual(islandRuns(ba)[0]!.slots["body"]!.markOps.map((m) => m.id));
  expect(project(ab)).toEqual(project(ba));
});

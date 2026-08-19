import { test, expect } from "vitest";
import { doc, island, marker, pid, sumTree, text } from "./index.js";
import {
  debugLiveIslandLeafVisits,
  debugResetLiveIslandLeafVisits,
} from "./sumtree.js";
import type { IslandRun, Run } from "./runs.js";
import { debugSetReadingFallbackSinkForTest, islandReadingOf, readingOf } from "./reading.js";

const paragraphRuns = (agent: string, blocks: number): Run[] => {
  const runs: Run[] = [];
  for (let i = 0; i < blocks; i++) {
    const base = i * 100;
    runs.push(marker(pid(agent, base), "paragraph"));
    runs.push(text(pid(agent, base + 1), "x".repeat(63)));
  }
  return runs;
};

test("topLevelIslands returns frozen plain identities in document order, live and top-level only", () => {
  const nested = island(pid("nested", 0), "figure");
  const outer = island(pid("outer", 0), "table", {}, {
    cell: doc(marker(pid("slot", 0), "paragraph"), nested),
  });
  const dead = { ...island(pid("dead", 0), "figure"), deleted: true } satisfies IslandRun;
  const later = island(pid("later", 0), "figure");
  const d = {
    store: sumTree([
      marker(pid("p", 0), "paragraph"),
      outer,
      dead,
      later,
    ]),
    markOps: [],
    unplaced: new Map(),
  };

  const found = islandReadingOf(d).topLevelIslands();

  expect(found).toEqual([
    { id: pid("outer", 0), islandType: "table" },
    { id: pid("later", 0), islandType: "figure" },
  ]);
  expect(Object.isFrozen(found)).toBe(true);
  expect(found.every(Object.isFrozen)).toBe(true);
  expect(found.every((entry) => Object.isFrozen(entry.id))).toBe(true);
  expect(found[0]!.id).not.toBe(outer.id);
  expect(found.every((entry) => !Reflect.has(entry, "props") && !Reflect.has(entry, "slots"))).toBe(true);
  expect(readingOf(d).topLevelIslands()).toEqual(found); // ordinary Reading composes the facet
});

test("an island-free SumTree enters zero leaves regardless of surrounding prose size", () => {
  for (const blocks of [8, 64, 512]) {
    const d = { store: sumTree(paragraphRuns(`plain-${blocks}`, blocks)), markOps: [], unplaced: new Map() };
    debugResetLiveIslandLeafVisits();

    expect(islandReadingOf(d).topLevelIslands()).toEqual([]);
    expect(
      debugLiveIslandLeafVisits(),
      `${blocks} island-free blocks caused the summary-guided query to enter a leaf`,
    ).toBe(0);
  }
});

test("sparse island lookup visits island-bearing leaves, not every prose leaf", () => {
  const measured = [8, 64, 512].map((blocks) => {
    const runs = paragraphRuns(`sparse-${blocks}`, blocks);
    runs.push(island(pid(`sparse-island-${blocks}`, 0), "figure"));
    const d = { store: sumTree(runs), markOps: [], unplaced: new Map() };
    debugResetLiveIslandLeafVisits();
    const found = islandReadingOf(d).topLevelIslands();
    return { blocks, found, visits: debugLiveIslandLeafVisits() };
  });

  for (const { blocks, found } of measured) {
    expect(found, `lost the island in the ${blocks}-block record`).toHaveLength(1);
  }
  expect(measured.map(({ visits }) => visits)).toEqual([1, 1, 1]);
});

test("islandReadingOf does not consult or report through the unrelated marker-index fallback", () => {
  const d = { store: sumTree(paragraphRuns("no-index", 64)), markOps: [], unplaced: new Map() };
  const fallbacks: string[] = [];
  const restore = debugSetReadingFallbackSinkForTest((fallback) => fallbacks.push(fallback.reason));
  try {
    expect(islandReadingOf(d).topLevelIslands()).toEqual([]);
  } finally {
    restore();
  }
  expect(fallbacks).toEqual([]);
});

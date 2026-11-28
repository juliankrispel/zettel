// @vitest-environment jsdom
import { test, expect, beforeEach, afterEach } from "vitest";
import {
  doc, marker, text, island, pid, positionCount, spliceAt, tx, defineIslandModel,
  type Doc, type Skip, type Transaction,
} from "@zettel/model";
import { tableIsland, cellKey, registerBuiltinIslandsForTest } from "@zettel/test-islands";
import { mount, type MountHandle } from "./mount.js";
import { defineIslandView, type IslandRenderCtx } from "./islands/island-registry.js";
import type { IslandNode } from "@zettel/projection";

// Host-gone: a peer change removes the island a nested host reads. The surface must not throw
// mid-render; a vanished nested island is reported as `island-absent` (`hostDocOr`, mount.ts).

beforeEach(() => registerBuiltinIslandsForTest());

let root: HTMLElement;
let handle: MountHandle | undefined;
beforeEach(() => { root = document.createElement("div"); document.body.appendChild(root); });
afterEach(() => { handle?.destroy(); handle = undefined; root.remove(); });

// A placed table deleted by a peer splice: its host and cell binding go. Counted by node
// cardinality, not first match.

const TABLE_ID = pid("tbl", 0);
const ROW0 = pid("row", 0);
const COL0 = pid("col", 0);
const cellSlotId = cellKey(ROW0, COL0);
const tableZid = `${TABLE_ID.peer}:${TABLE_ID.counter}`;

const tableDoc = (): Doc => {
  const cellDoc = doc(marker(pid("cm", 0), "paragraph"), text(pid("cx", 0), "CELL"));
  const t = tableIsland(TABLE_ID, [ROW0], [COL0], { [cellSlotId]: cellDoc });
  return doc(marker(pid("p", 0), "paragraph"), t);
};

test("deleting a placed island via an external splice: no throw, host cardinality drops to zero", () => {
  handle = mount(root, tableDoc());

  // Fixture check first: the host genuinely exists before the delete.
  expect(root.querySelectorAll(`[data-z-island="${tableZid}"]`).length).toBe(1);
  expect(root.querySelectorAll(`[data-z-slot="${tableZid}|${cellSlotId}"]`).length).toBe(1);

  const before = handle.getDoc();
  const count = positionCount(before);
  const op = spliceAt(before, count - 1, 1, undefined, undefined, undefined, pid("peer", 999));

  expect(() => handle!.applyExternal(tx({ origin: "remote", peer: "peer" }, op))).not.toThrow();

  // Node CARDINALITY, not first-match: both the island shell and its cell host are gone,
  // not just "no longer the first querySelector hit".
  expect(root.querySelectorAll(`[data-z-island="${tableZid}"]`).length).toBe(0);
  expect(root.querySelectorAll(`[data-z-slot="${tableZid}|${cellSlotId}"]`).length).toBe(0);
  expect(handle.debugCell!(`${tableZid}|${cellSlotId}`)).toBeUndefined(); // the cell binding itself is gone too
});

// A NESTED island can vanish: an island facet's `applyChange` returns any island, so X's change
// below drops its slot `s`, and GHOST (inside `s`) is gone, not tombstoned. X's view facet names
// GHOST in its host's slotPath, so its next read reaches `hostDocOr`'s catch.
const FAKE_TYPE = "host-gone-test-fake-facet/v1"; // registered nowhere else -- module-global registry
const X_ID = pid("hgx", 0);
const GHOST_ID = pid("hgghost", 0);

let capturedHost: HTMLElement | undefined;

defineIslandModel(FAKE_TYPE, {
  applyChange: (isl) => ({ ...isl, slots: {} }),
  fieldTouches: {},
});

defineIslandView(FAKE_TYPE, {
  render: (node: IslandNode, ctx: IslandRenderCtx): HTMLElement => {
    const shell = document.createElement("div");
    shell.setAttribute("data-z-island", ctx.zid(node.id));
    const hostEl = document.createElement("div");
    hostEl.setAttribute("data-z-slot", "fake-host");
    shell.appendChild(hostEl);
    capturedHost = hostEl;
    return shell;
  },
  binding: {
    enumerateHosts: () => (capturedHost
      ? [{ host: capturedHost, slotPath: [{ islandId: X_ID, slotId: "s" }, { islandId: GHOST_ID, slotId: "body" }] }]
      : []),
  },
});

const nestedDoc = (): Doc => {
  const ghost = island(GHOST_ID, "host-gone-test-unregistered/v1", {}, { body: doc(marker(pid("g", 0), "paragraph")) });
  return doc(marker(pid("p", 0), "paragraph"), island(X_ID, FAKE_TYPE, {}, { s: doc(marker(pid("s", 0), "paragraph"), ghost) }));
};

const dropSlot = (): Transaction =>
  tx({ origin: "remote", peer: "peer" }, { op: "island", islandId: X_ID, change: {} });

// The loop turns a throwing render hook into a `hook-threw` skip, so "does not throw" is read
// there as well as at the call.
test("a nested island removed by its parent's island change: the render does not throw, and the parent's shell survives", () => {
  const skips: Skip[] = [];
  handle = mount(root, nestedDoc(), { onSkip: (skip) => skips.push(skip) });
  expect(capturedHost).toBeTruthy();
  expect(root.querySelectorAll(`[data-z-island="hgx:0"]`).length).toBe(1);

  expect(() => handle!.applyExternal(dropSlot())).not.toThrow();

  expect(skips.filter((s) => s.code === "hook-threw")).toEqual([]);
  expect(root.querySelectorAll(`[data-z-island="hgx:0"]`).length).toBe(1);
});

test("the same host-gone read is ANNOUNCED through onSkip, not silent", () => {
  const skips: Skip[] = [];
  handle = mount(root, nestedDoc(), { onSkip: (skip) => skips.push(skip) });
  expect(capturedHost).toBeTruthy();

  handle.applyExternal(dropSlot());

  const islandAbsent = skips.filter((s) => s.code === "island-absent");
  expect(islandAbsent.length).toBeGreaterThan(0);
  expect(islandAbsent[0]!.detail).toContain("hgghost:0");
});

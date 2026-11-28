// @vitest-environment jsdom
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, pid, positionCount, spliceAt, tx, type Doc } from "@zettel/model";
import { tableIsland, cellKey, registerBuiltinIslandsForTest } from "@zettel/test-islands";
import { mount, type MountHandle } from "./mount.js";

// Host-gone (spec §2, Task 4). `docAtPath` (model Task 3, the resolution seam) changed a
// missing island from a silent empty-doc substitution to a thrown `IslandAbsentError` --
// correct at the model layer (absence refuses, it never substitutes), but mount.ts's two
// nested-host `docAtPath` call sites (a cell binding's `getDoc`, and `ensureEditableSlot`'s
// empty-slot probe) used to call it unguarded. A throw from either is reachable from the
// middle of a render/reconcile pass or a user gesture -- a place the surface must not crash,
// because the parent reconcile may simply be mid-flight tearing this exact host down. This
// file is what makes that state NAMED and TESTED (previously latent, per the Task 3 report).

beforeEach(() => registerBuiltinIslandsForTest());

let root: HTMLElement;
let handle: MountHandle | undefined;
beforeEach(() => { root = document.createElement("div"); document.body.appendChild(root); });
afterEach(() => { handle?.destroy(); handle = undefined; root.remove(); });

// ============================================================================
// SCENARIO 1 (the brief's literal ask): a real, well-behaved facet (table).
// Mount with a placed island host, then apply an EXTERNAL splice deleting the island
// outright. Asserts the surface does not throw and the host is gone from the DOM --
// node CARDINALITY, not querySelector-first-match (unobservable-failure-modes rule).
// ============================================================================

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

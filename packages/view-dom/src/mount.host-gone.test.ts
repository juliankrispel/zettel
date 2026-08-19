// @vitest-environment jsdom
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, island, pid, positionCount, spliceAt, tx, type Doc, type Skip } from "@zettel/model";
import { tableIsland, cellKey, registerBuiltinIslandsForTest } from "@zettel/test-islands";
import { mount, type MountHandle } from "./mount.js";
import { defineIslandView, type IslandRenderCtx } from "./islands/island-registry.js";
import type { IslandNode } from "@zettel/projection";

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
const tableZid = `${TABLE_ID.agent}:${TABLE_ID.counter}`;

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

  expect(() => handle!.applyExternal(tx({ origin: "remote", agent: "peer" }, op))).not.toThrow();

  // Node CARDINALITY, not first-match: both the island shell and its cell host are gone,
  // not just "no longer the first querySelector hit".
  expect(root.querySelectorAll(`[data-z-island="${tableZid}"]`).length).toBe(0);
  expect(root.querySelectorAll(`[data-z-slot="${tableZid}|${cellSlotId}"]`).length).toBe(0);
  expect(handle.debugCell!(`${tableZid}|${cellSlotId}`)).toBeUndefined(); // the cell binding itself is gone too
});

// ============================================================================
// SCENARIO 2 (the mechanism, proven by injected reproduction -- "guard the failure class,
// not the corpse"). A real single-level facet (table/figure) is structurally protected from
// ever hitting `IslandAbsentError` from mount's own render loop: `ensureCells` recomputes its
// wanted set from the SAME doc's `topLevelIslands()` that gated the facet's invocation, so a
// vanished top-level island always drops its own cell binding before `.update()` calls
// `getDoc()` again (Scenario 1 above proves exactly that path is safe). That protection is an
// emergent property of every SHIPPED facet naming ITSELF in its own `slotPath` -- core does
// not enforce it. A facet whose host discovery names a DIFFERENT island (a plausible shape
// once nested/unplaced islands are addressable, spec §2) is not protected the same way: a
// `setDoc` (ADR 023, a Store-derived whole-doc replacement) landing between this host's last
// render and its next `.update()` can leave `prefix` naming an island that is genuinely gone
// from the new doc -- not tombstoned (tombstones are always retained and still resolve),
// truly absent. This fake facet exists ONLY to construct that gap deterministically, without
// mocking `@zettel/model`: it always reports the SAME host, with a slotPath naming a SEPARATE
// "ghost" island that exists in the first doc but not the second.
// ============================================================================

const FAKE_TYPE = "host-gone-test-fake-facet/v1"; // registered nowhere else -- module-global registry
const X_ID = pid("hgx", 0); // the real, well-behaved top-level island that gates enumeration
const GHOST_ID = pid("hgghost", 0); // named by the fake facet's slotPath; present in v1, absent in v2

let capturedHost: HTMLElement | undefined;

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
    enumerateHosts: () => (capturedHost ? [{ host: capturedHost, slotPath: [{ islandId: GHOST_ID, slotId: "body" }] }] : []),
  },
});

const v1 = (): Doc =>
  doc(
    marker(pid("p", 0), "paragraph"),
    island(X_ID, FAKE_TYPE, {}),
    marker(pid("p", 1), "paragraph"),
    // GHOST_ID is a real island in v1 -- construction-time resolution of the fake facet's
    // (self-unrelated) slotPath succeeds, exactly as a freshly-discovered host's always does.
    island(GHOST_ID, "host-gone-test-unregistered/v1", {}, { body: doc(marker(pid("g", 0), "paragraph")) }),
  );

const v2 = (): Doc =>
  doc(
    marker(pid("p", 0), "paragraph"),
    island(X_ID, FAKE_TYPE, {}), // X unchanged -- same type+props, so its shell is reused verbatim
  ); // GHOST_ID is not tombstoned here -- it was never built into this doc at all: genuinely absent.

test("a facet's slotPath naming a since-vanished island: setDoc does not throw, and the host binding survives", () => {
  handle = mount(root, v1());
  expect(capturedHost).toBeTruthy();
  expect(root.querySelectorAll(`[data-z-island="hgx:0"]`).length).toBe(1);

  expect(() => handle!.setDoc(v2())).not.toThrow();

  // X's own shell survived the doc swap (reused verbatim -- same type+props).
  expect(root.querySelectorAll(`[data-z-island="hgx:0"]`).length).toBe(1);
});

// ANNOUNCED, not silent (spec §2): `hostDocOr`'s catch used to swallow `IslandAbsentError` and
// return the last-resolved doc with no observable trace. It now reports through `opts.onSkip` --
// the same sink `apply()`'s own "island-absent" skip already uses -- so a consumer that wires
// onSkip sees this state exactly the way it sees a peer op naming a missing island. Same
// construction as the test above (capturedHost is reused across it and this one, since the
// module-global facet registry is shared), just with the sink wired and spied on.
test("the same host-gone read is ANNOUNCED through onSkip, not silent", () => {
  const skips: Skip[] = [];
  handle = mount(root, v1(), { onSkip: (skip) => skips.push(skip) });
  expect(capturedHost).toBeTruthy();

  handle!.setDoc(v2());

  const islandAbsent = skips.filter((s) => s.code === "island-absent");
  expect(islandAbsent.length).toBeGreaterThan(0);
  expect(islandAbsent[0]!.detail).toContain("hgghost:0");
});

import { expect, test } from "vitest";
import { doc, marker, text, island, spliceAt, positionCount, materialize, pid, tx, defineIslandModel, type IslandChange, type PositionId } from "@zettel/model";
import { createTxnLoop } from "./txn-loop.js";

// Task 8 fix round 1, Finding 2: `observeIds`'s per-txn walk used to run every transaction in
// the call against the SAME, un-mutated `doc` -- which drops the ids an `op:"island"` CHANGE
// carries (`idsInChange`) whenever its target island does not yet exist in that doc. That is
// exactly the shape of `main.ts`'s `refresh()`: it calls `editor.observeIds(arriving)` ONCE
// with the WHOLE batch of transactions a reconnect just pulled in, arrival always running
// BEFORE render (ADR 023 amendment) -- so a LATER transaction in that same batch, changing an
// island an EARLIER transaction in the SAME batch just created, used to resolve against a doc
// that (from this walk's point of view) does not have the island yet. `islandTypeAt` then
// can't find a facet, `idsInChange` never runs, and the change's own freshly-minted id is
// never observed -- PERMANENTLY: unlike the Store's own allocator (which self-heals on its
// next full replay), this editor's `seatAllocator` never re-walks a transaction after the
// fact (`setDoc`, ADR 023, is a bare doc-replace, not an id-observing integration).
//
// A distinct island type registered nowhere else in the repo: the island registry is
// module-global, so reusing another suite's name would make this test's result depend on file
// execution order (same discipline as txn-loop.skips.test.ts's UNREGISTERED constant).
const TYPE = "fix-round-1-observeids-test-island/v1";

// A MINIMAL model facet, registered directly via @zettel/model's own island-registry (not a
// real island package) -- editor-core depends on nothing but @zettel/model, and this test
// should not add a dependency on @zettel/island-comment just to exercise the SAME `idsInChange`
// contract island-comment's own `setResolved` uses (a change payload carrying one fresh id).
defineIslandModel(TYPE, {
  applyChange: (i) => i,
  fieldTouches: {},
  idsInChange: (c) => [(c as { id: PositionId }).id],
});

test("observeIds advances the allocator past an island-change id whose target island the SAME batch only just created", () => {
  const base = doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), "hi"));
  const islandId = pid("julian", 10);

  // Transaction 1 (an earlier arrival in the SAME batch): creates the island. Transaction 2 (a
  // later arrival in the SAME batch): an island-CHANGE against that island, carrying a fresh id
  // under the SAME agent as the editor's own allocator -- the two-allocators-one-seat shape
  // (writes.ts's own header comment) that makes a missed observe a real, same-agent collision
  // hazard, not just a cosmetic gap.
  const create = tx({ origin: "remote", agent: "julian" }, spliceAt(base, positionCount(base), 0, [island(islandId, TYPE)]));
  const freshChangeId = pid("julian", 50);
  const changeOp: IslandChange = { op: "island", islandId, change: { id: freshChangeId } };
  const change = tx({ origin: "remote", agent: "julian" }, changeOp);

  const loop = createTxnLoop(base, { agent: "julian" });

  // Fixture check FIRST: the loop's own doc genuinely does not contain the island before
  // `observeIds` runs -- `observeIds` never applies anything, so this stays true throughout.
  // Without this, the test would pass vacuously against a doc that already had the island.
  expect([...loop.getDoc().store.runs()].some((r) => r.kind === "island")).toBe(false);

  loop.observeIds([create, change]);

  expect(materialize(loop.getDoc())).toBe(materialize(base)); // observeIds never applies anything
  expect([...loop.getDoc().store.runs()].some((r) => r.kind === "island")).toBe(false); // still true after

  // THE GATE: the editor's own allocator must have observed `freshChangeId` even though the
  // island it targets was only just created by an EARLIER transaction in this SAME call --
  // its next same-agent mint must land strictly above it.
  expect(loop.alloc.alloc(1)[0]!.counter).toBeGreaterThan(freshChangeId.counter);
});

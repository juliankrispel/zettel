import { expect, test } from "vitest";
import { doc, marker, text, island, spliceAt, positionCount, materialize, pid, tx, setIslandAttr } from "@zettel/model";
import { createTxnLoop } from "@zettel/test-islands/bound";

// Task 8 fix round 1, Finding 2: `observeIds`'s per-txn walk used to run every transaction in
// the call against the SAME, un-mutated `doc` -- which drops the ids a write to an island
// carries whenever that island does not yet exist in that doc. That is exactly the shape of a
// host's refresh step: it calls `editor.observeIds(arriving)` ONCE with the WHOLE batch of
// transactions a reconnect just pulled in, arrival always running BEFORE render -- so a LATER
// transaction in that same batch, writing to an island an EARLIER transaction in the SAME batch
// just created, would resolve against a doc that (from this walk's point of view) does not have
// the island yet, so the write's own freshly-minted id would never be observed -- PERMANENTLY:
// this editor's `seatAllocator` never re-walks a transaction after the fact.
//
// A type declared nowhere: observing ids must not depend on knowing the island's type.
const TYPE = "fix-round-1-observeids-test-island/v1";

test("observeIds advances the allocator past an island attribute's id whose island the SAME batch only just created", () => {
  const base = doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), "hi"));
  const islandId = pid("julian", 10);

  // Transaction 1 (an earlier arrival in the SAME batch): creates the island. Transaction 2 (a
  // later arrival in the SAME batch): an attribute on that island, carrying a fresh id under the
  // SAME peer as the editor's own allocator -- the two-allocators-one-seat shape (a host's write
  // path and its editor share one peer name) that makes a missed observe a real, same-peer
  // collision hazard, not just a cosmetic gap.
  const create = tx({ origin: "remote", peer: "julian" }, spliceAt(base, positionCount(base), 0, [island(islandId, TYPE)]));
  const freshId = pid("julian", 50);
  const change = tx({ origin: "remote", peer: "julian" }, setIslandAttr(islandId, "flag", true, freshId));

  const loop = createTxnLoop(base, { peer: "julian" });

  // Fixture check FIRST: the loop's own doc genuinely does not contain the island before
  // `observeIds` runs -- `observeIds` never applies anything, so this stays true throughout.
  // Without this, the test would pass vacuously against a doc that already had the island.
  expect([...loop.getDoc().store.runs()].some((r) => r.kind === "island")).toBe(false);

  loop.observeIds([create, change]);

  expect(materialize(loop.getDoc())).toBe(materialize(base)); // observeIds never applies anything
  expect([...loop.getDoc().store.runs()].some((r) => r.kind === "island")).toBe(false); // still true after

  // THE GATE: the editor's own allocator must have observed `freshId` even though the island it
  // targets was only just created by an EARLIER transaction in this SAME call -- its next
  // same-peer mint must land strictly above it.
  expect(loop.alloc.alloc(1)[0]!.counter).toBeGreaterThan(freshId.counter);
});

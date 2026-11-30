import { expect, test } from "vitest";
import {
  doc,
  marker,
  text,
  island,
  pid,
  tx,
  spliceAt,
  positionCount,
  defineIslandModel,
  type PositionId,
} from "@zettel/model";
import { createTxnLoop } from "./txn-loop.js";

// The allocator-observation obligation for an island that arrives by splice: `idsInOp` walks
// `idsInRun`'s recursion into the island's slots, so `applyExternal`/`commit` advance the session
// allocator past every id inside them. Without it, the ids inside a slot are never observed and
// this editor's OWN next same-peer mint can land at or under a counter the peer already used, a
// silent duplicate PositionId in an append-only record.
//
// A distinct island type registered nowhere else in the repo: the island registry is
// module-global (same discipline as txn-loop.observeids.test.ts and txn-loop.skips.test.ts).
const TYPE = "observe-slot-ids-test-island/v1";

defineIslandModel(TYPE, {
  applyChange: (i) => i,
  fieldTouches: {},
  idsInChange: (c) => [(c as { id: PositionId }).id],
});

test("applyExternal observes ids inside an arriving island's slots (no double-allocation)", () => {
  // The island's own id is deliberately LOWER than the slot's text-run id, so this test can't
  // pass "by accident" off the island's top-level id alone (already covered elsewhere) -- the
  // property under test is specifically that the SLOT ids get walked too.
  const islandId = pid("peer", 2);
  const bodySlot = doc(marker(pid("peer", 0), "paragraph"), text(pid("peer", 5), "x"));
  const isl = island(islandId, TYPE, {}, { body: bodySlot });
  const base = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "hi"));
  const t = tx({ origin: "remote", peer: "peer" }, spliceAt(base, positionCount(base), 0, [isl]));

  const loop = createTxnLoop(base, { peer: "peer" });

  const ok = loop.applyExternal(t, {});

  expect(ok).toBe(true);

  // THE GATE: the editor's own allocator must have observed the slot's text-run id
  // (peer@5) -- its next same-peer mint must land strictly above it.
  expect(loop.alloc.alloc(1)[0]!.counter).toBeGreaterThan(5);
});

import { expect, test } from "vitest";
import {
  doc,
  marker,
  text,
  island,
  emptyDoc,
  serializePositionId,
  pid,
  tx,
  defineIslandModel,
  type IslandChange,
  type UnplacedAdd,
  type PositionId,
} from "@zettel/model";
import { createTxnLoop } from "./txn-loop.js";

// G12 (spec §2, Task 4): the allocator-observation gap for the unplaced-island collection.
// `idsInOp`'s `op:"unplaced-add"` arm (txn-loop.ts) is what makes `applyExternal`/`commit`
// advance the session allocator past every id a brand-new, not-yet-placed island carries --
// exactly the same clock-advance obligation an INSERTED, already-populated island run gets via
// `idsInRun`'s recursion into its slots. Without it, a peer's unplaced-add integrates the
// island into `doc.unplaced` just fine (that's ops.ts, untouched here) but the ids inside its
// slots are never observed -- so this editor's OWN next same-agent mint can land at or under a
// counter the peer already used, a silent duplicate PositionId in an append-only record.
//
// A distinct island type registered nowhere else in the repo: the island registry is
// module-global (same discipline as txn-loop.observeids.test.ts and txn-loop.skips.test.ts).
const TYPE = "task4-unplaced-observation-test-island/v1";

defineIslandModel(TYPE, {
  applyChange: (i) => i,
  fieldTouches: {},
  idsInChange: (c) => [(c as { id: PositionId }).id],
});

test("G12: applyExternal observes ids inside an unplaced island's slots (no double-allocation)", () => {
  // The island's own id is deliberately LOWER than the slot's text-run id, so this test can't
  // pass "by accident" off the island's top-level id alone (already covered elsewhere) -- the
  // property under test is specifically that the SLOT ids get walked too.
  const islandId = pid("peer", 2);
  const bodySlot = doc(marker(pid("peer", 0), "paragraph"), text(pid("peer", 5), "x"));
  const isl = island(islandId, TYPE, {}, { body: bodySlot });
  const op: UnplacedAdd = { op: "unplaced-add", island: isl };
  const t = tx({ origin: "remote", agent: "peer" }, op);

  const loop = createTxnLoop(emptyDoc(), { agent: "peer" });

  // Fixture check first: the loop's own doc genuinely has no unplaced islands yet.
  expect(loop.getDoc().unplaced.size).toBe(0);

  const ok = loop.applyExternal(t, {});

  expect(ok).toBe(true);
  expect(loop.getDoc().unplaced.get(serializePositionId(islandId))).toEqual(isl);

  // THE GATE: the editor's own allocator must have observed the slot's text-run id
  // (peer@5) -- its next same-agent mint must land strictly above it.
  expect(loop.alloc.alloc(1)[0]!.counter).toBeGreaterThan(5);
});

test("an island op targeting an UNPLACED island reports the facet's idsInChange ids", () => {
  // islandTypeAt (txn-loop.ts) resolves the target island's type via findIslandAt, which
  // checks doc.unplaced as well as placed runs -- so an `op:"island"` change against an
  // island that lives ONLY in the unplaced collection still resolves a facet, and that
  // facet's idsInChange ids still get observed.
  const islandId = pid("peer", 20);
  const isl = island(islandId, TYPE, {}, {});
  const addTx = tx({ origin: "remote", agent: "peer" }, { op: "unplaced-add", island: isl } satisfies UnplacedAdd);

  const changeId = pid("peer", 99);
  const changeOp: IslandChange = { op: "island", islandId, change: { id: changeId } };
  const changeTx = tx({ origin: "remote", agent: "peer" }, changeOp);

  const loop = createTxnLoop(emptyDoc(), { agent: "peer" });
  const ok = loop.applyExternal([addTx, changeTx], {});

  expect(ok).toBe(true);
  expect(loop.getDoc().unplaced.get(serializePositionId(islandId))).toBeDefined();

  // THE GATE: the change's own freshly-minted id, carried only inside the opaque `change`
  // payload of an op targeting an UNPLACED island, must still be observed.
  expect(loop.alloc.alloc(1)[0]!.counter).toBeGreaterThan(99);
});

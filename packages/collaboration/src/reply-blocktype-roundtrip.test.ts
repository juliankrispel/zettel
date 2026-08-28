import { test } from "vitest";
import assert from "node:assert/strict";
import {
  serialize, doc, marker, text, pid, tx, turnInto, blockTypeAt, offsetOf, findIsland,
  type Doc, type PositionId,
  type Transaction,
} from "@zettel/model";
import { Client } from "./client-core.ts";
import { registerCommentIsland } from "@zettel/island-comment";
import { readThreads } from "@zettel/marginalia";

registerCommentIsland();

// PROBE: does a path-scoped `blockType` mark op on a THREAD BODY SLOT survive the wire?
//
// packages/marginalia's probe proved the mark retypes a reply block in memory without disturbing
// the reply boundary. That is not the same claim as "it survives serialize -> txn file ->
// replay": a path-scoped mark op on a slot is exactly the shape where an in-memory/wire
// divergence would hide. The reload here is the real one -- Client's constructor replaying ONLY
// the emitted txn files over the base, which is the CLI and browser reload path both.

const seed = (): string => serialize(doc(
  marker(pid("import/md", 0), "paragraph"), text(pid("import/md", 1), "The quick brown fox jumps"),
));

const idOf = (handle: string): PositionId => {
  const [c, agB64] = handle.split(".");
  return { agent: Buffer.from(agB64!, "base64url").toString("utf8"), counter: Number(c) } as PositionId;
};

// TASK 7/8 FIX: was a hand-rolled `d.store.runs()` scan, which only ever found a PLACED island
// -- `buildComment` files unplaced now (spec unplaced-islands §4), so the thread this test seeds
// lives in `doc.unplaced`, never the store, and the scan threw "body slot not found" before the
// actual claim under test (does a path-scoped mark on an unplaced body slot survive the wire) was
// ever reached. Routed through `findIsland` -- THE resolution seam (spec §2) -- instead of
// re-deriving placement-awareness locally; it already returns the right slot for either form.
const bodyOf = (d: Doc, threadHandle: string): Doc => {
  const hit = findIsland(d, idOf(threadHandle));
  if (hit === undefined) throw new Error("body slot not found");
  return hit.island.slots["body"]!;
};

test("a blockType mark on a reply block survives serialize -> reload, boundary intact", () => {
  const c = new Client("julian", seed(), []);
  const { handle } = c.comment(1, 6, "test", 1000);

  // Two replies from the SAME agent -- the case where only markerType="reply" keeps them apart.
  c.replyMarkdown(handle, "first turn", "test", 1001);
  c.replyMarkdown(handle, "second turn", "test", 1002);

  const before = readThreads(c.doc).find((t) => t.handle === handle)!;
  assert.equal(before.replies.length, 2, "baseline: two replies before any mark");
  const secondId = idOf(before.replies[1]!.handle);
  const threadId = idOf(handle);

  // Retype the second reply's opening block via a blockType MARK, committed like any other edit.
  // NOTE (row 76, frozen): 1003 below rides in `commit`'s DOOR seat (commit(builder, door, time)),
  // so this txn's meta.door is the number 1003 -- characterized as-is, not corrected here.
  (c as unknown as {
    commit: (
      b: (d: Doc, a: { alloc: (n: number) => PositionId[] }) => { txn: Transaction; extra: null },
      door?: unknown,
    ) => unknown;
  }).commit(
    (d: Doc, alloc: { alloc: (n: number) => PositionId[] }) => {
      const slot = bodyOf(d, handle);
      const path = [{ islandId: threadId, slotId: "body" }];
      return {
        txn: tx({ origin: "turn-into", agent: "julian" }, turnInto(slot, secondId, "list-item", alloc.alloc(1)[0]!, path)),
        extra: null,
      };
    },
    1003,
  );

  // In memory first -- if this already fails the wire question is moot.
  const liveSlot = bodyOf(c.doc, handle);
  assert.equal(blockTypeAt(liveSlot, offsetOf(liveSlot, secondId)!), "list-item", "in-memory: mark applied");

  // THE RELOAD: a brand-new client rebuilt from the base plus ONLY the emitted txn files.
  const reloaded = new Client("julian", seed(), c.files());

  const after = readThreads(reloaded.doc).find((t) => t.handle === handle)!;
  assert.equal(after.replies.length, 2, "boundary survived the round trip");
  assert.deepEqual(after.replies.map((r) => r.text), ["first turn", "second turn"]);

  const slot = bodyOf(reloaded.doc, handle);
  const raw = [...slot.store.runs()].find(
    (r) => r.kind === "marker" && r.id.agent === secondId.agent && r.id.counter === secondId.counter,
  )!;
  assert.equal((raw as { markerType: string }).markerType, "reply", "raw markerType unchanged on the wire");
  assert.equal(blockTypeAt(slot, offsetOf(slot, secondId)!), "list-item", "the blockType mark survived the wire");

  // Targeted, not ambient: the first reply is untouched after the round trip too.
  assert.equal(blockTypeAt(slot, offsetOf(slot, idOf(after.replies[0]!.handle))!), undefined);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { createWaiters } from "../src/mcp-wait.ts";
import type { OwedThread } from "@zettel/marginalia";

const owed: OwedThread = {
  thread: "julian,1", lastReply: "julian,2", lastAuthor: "julian",
  scope: "anchored", anchorText: "The passage", lastText: "@cc/test please answer", mentioned: true,
};

// REPORTED by cc/board in colophon-agent-feedback (Guru Board, 2026-09-22): "a second zettel_wait
// on the same seat overwrote the first loop's cursor before refusing ... the losing call had
// already advanced the stored cursor, so after killing the stray I missed one event."
// Asserted here rather than assumed, because the claim check in mcp-wait.ts already throws
// before `active.set` and before the Promise, so there is no obvious place for a losing call to
// advance anything. If this test passes unchanged, the reported loss came from somewhere else.
test("a wait refused for a claimed seat costs the loser nothing: its cursor still delivers", async () => {
  const waits = createWaiters();
  let rows: readonly OwedThread[] = [];
  const args = { dir: "/scratch", seat: "cc/test", read: () => rows, maxSeconds: 1 };

  // The loser's cursor, taken before any of this.
  const start = await waits.wait({ ...args, maxSeconds: 0 });
  assert.equal(start.event, null, "nothing owed yet");
  const loserCursor = start.cursor;

  // A stray loop holds the seat.
  const stray = waits.wait(args);
  await assert.rejects(waits.wait({ ...args, since: loserCursor }), /already listening/,
    "the second caller is refused, which is correct");

  // The mention arrives while the stray holds the seat; the stray takes it.
  rows = [owed];
  waits.changed(args.dir);
  const taken = await stray;
  assert.deepEqual(taken.event, owed, "the stray received it");

  // The stray is killed. The loser retries with the cursor it still holds.
  const afterKill = await waits.wait({ ...args, since: loserCursor, maxSeconds: 0 });
  assert.deepEqual(afterKill.event, owed,
    "the refused caller's own cursor must still deliver the mention it never saw");
});

test("the refusal itself mutates nothing a later wait depends on", async () => {
  const waits = createWaiters();
  // Nothing owed at first, or the holder finishes at once and frees the seat before the
  // refusals below can be provoked at all.
  let rows: readonly OwedThread[] = [];
  const args = { dir: "/scratch", seat: "cc/test", read: () => rows, maxSeconds: 1 };

  const holder = waits.wait(args);
  for (let i = 0; i < 5; i += 1) await assert.rejects(waits.wait(args), /already listening/);
  rows = [owed];
  waits.changed(args.dir);
  const got = await holder;
  assert.deepEqual(got.event, owed, "five refusals in between cost the holder nothing");
});

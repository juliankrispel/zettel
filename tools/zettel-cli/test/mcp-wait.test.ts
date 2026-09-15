import { test } from "node:test";
import assert from "node:assert/strict";
import { createWaiters } from "../src/mcp-wait.ts";
import type { OwedThread } from "@zettel/marginalia";

const first: OwedThread = {
  thread: "julian,1", lastReply: "julian,2", lastAuthor: "julian",
  scope: "anchored", anchorText: "The passage", lastText: "@cc/test please answer", mentioned: true,
};

test("wait delivers outstanding mentions once per cursor, replays after disconnect, and writes no acknowledgement", async () => {
  const waits = createWaiters();
  let rows: readonly OwedThread[] = [];
  const read = () => rows;
  const args = { dir: "/scratch", seat: "cc/test", read, maxSeconds: 1 };
  let broadcasts = 0;
  const unsubscribe = waits.subscribe(args.dir, () => broadcasts++);
  try {
    const pending = waits.wait(args);
    assert.equal(waits.listening(args.dir, args.seat), true);
    assert.equal(waits.read(args.dir)[0]?.status, "listening");
    await assert.rejects(waits.wait(args), /already listening/);
    rows = [first];
    waits.changed(args.dir);
    const delivered = await pending;
    assert.deepEqual(delivered.event, first);
    assert.equal(waits.listening(args.dir, args.seat), false);
    const empty = await waits.wait({ ...args, since: delivered.cursor, maxSeconds: 0 });
    assert.deepEqual(empty, { event: null, cursor: delivered.cursor });
    rows = [{ ...first, anchorText: "The passage was edited" }];
    assert.equal((await waits.wait({ ...args, since: delivered.cursor, maxSeconds: 0 })).event, null,
      "editing the passage cannot deliver the same turn twice");
    rows = [first];
    assert.deepEqual((await waits.wait({ ...args, maxSeconds: 0 })).event, first, "no cursor recovers still-owed work");
    rows = [first, { ...first, thread: "julian,3", lastReply: "julian,4" }];
    const second = await waits.wait({ ...args, since: delivered.cursor, maxSeconds: 0 });
    assert.equal(second.event?.lastReply, "julian,4");
    assert.equal((await waits.wait({ ...args, since: second.cursor, maxSeconds: 0 })).event, null);
    const restarted = createWaiters();
    assert.equal((await restarted.wait({ ...args, since: second.cursor, maxSeconds: 0 })).event, null);
    assert.deepEqual((await restarted.wait({ ...args, maxSeconds: 0 })).event, first);
    restarted.close();
    const disconnected = new AbortController();
    const waiting = waits.wait({ ...args, since: second.cursor, signal: disconnected.signal });
    disconnected.abort();
    await assert.rejects(waiting, /disconnected/);
    assert.deepEqual(waits.read(args.dir), []);
    assert.equal(rows.length, 2, "delivery and disconnect never acknowledge the record");
    assert.ok(broadcasts >= 4);
    await assert.rejects(waits.wait({ ...args, seat: "cc/other", since: second.cursor }), /cursor/);
    await assert.rejects(waits.wait({ ...args, since: "garbage" }), /cursor/);
    await assert.rejects(waits.wait({ ...args, maxSeconds: 46 }), /maxSeconds/);
    await assert.rejects(waits.wait({ ...args, maxSeconds: NaN }), /maxSeconds/);
    await assert.rejects(waits.wait({ ...args, maxSeconds: null }), /maxSeconds/);
    rows = [{ ...first, mentioned: false }];
    assert.equal((await waits.wait({ ...args, maxSeconds: 0 })).event, null);
    rows = [];
    const bounded = await waits.wait({ ...args, maxSeconds: 0.01 });
    assert.equal(bounded.event, null);
    const stopped = waits.wait(args);
    waits.close();
    await assert.rejects(stopped, /stopped/);
  } finally { unsubscribe(); waits.close(); }
});

test("filesystem fallback checks new work; a failed reading releases its seat", async () => {
  const waits = createWaiters();
  let rows: readonly OwedThread[] = [];
  const pending = waits.wait({ dir: "/scratch", seat: "cc/test", read: () => rows, maxSeconds: 2 });
  rows = [first]; // No changed notification, like a write by an offline CLI.
  try {
    assert.deepEqual((await pending).event, first);
    await assert.rejects(waits.wait({ dir: "/scratch", seat: "cc/test", read: () => { throw new Error("grant revoked"); } }), /grant revoked/);
    assert.deepEqual(waits.read("/scratch"), []);
  } finally { waits.close(); }
});


test("absence remembers the last listener, expires within two bounds, and clears on renewal", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: 1000 });
  const waits = createWaiters();
  const args = { dir: "/record", seat: "cc/advisor", maxSeconds: 45, read: () => [] };
  assert.deepEqual(waits.availability(args.dir), []);
  const pending = waits.wait(args);
  t.mock.timers.tick(45_000);
  await pending;
  assert.deepEqual(waits.read(args.dir), [], "history never holds a live seat");
  assert.deepEqual(waits.availability(args.dir), [{ seat: args.seat, lastListening: 46_000, available: true }]);
  t.mock.timers.tick(45_000);
  assert.equal(waits.availability(args.dir)[0]?.available, false);
  assert.deepEqual(waits.availability("/another"), [], "history is record-local");
  const controller = new AbortController();
  const renewed = waits.wait({ ...args, signal: controller.signal });
  assert.equal(waits.availability(args.dir)[0]?.available, true);
  controller.abort();
  await assert.rejects(renewed, /disconnected/);
  t.mock.timers.tick(90_000);
  assert.equal(waits.availability(args.dir)[0]?.available, false);
  waits.close();
});

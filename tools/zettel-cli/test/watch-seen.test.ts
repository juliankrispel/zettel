import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, type FSWatcher } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listTxnFiles, startFeed, type Feed } from "../src/watch/seen.ts";

// Noticing new txn files without replaying the archive. Two sources feed ONE `seen` set:
// fs.watch (fast, unreliable in both directions -- it duplicates AND it misses) and a periodic
// reconcile sweep (slow, honest). Sharing the set makes a duplicate a no-op and a miss merely
// late, so neither needs special handling anywhere else.

let dir: string;
let txns: string;
let feed: Feed | null = null;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "watch-seen-"));
  txns = join(dir, "txns");
  mkdirSync(join(txns, "cc"), { recursive: true });
});

afterEach(() => {
  feed?.stop();
  feed = null;
  rmSync(dir, { recursive: true, force: true });
});

const write = (rel: string, body = "{}"): void => writeFileSync(join(txns, rel), body);

// Poll for a condition rather than sleeping a fixed amount: fs.watch latency varies by platform
// and load, and a fixed sleep is precisely how this suite would become flaky.
const until = async (cond: () => boolean, ms = 3000): Promise<void> => {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (cond()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.fail("condition not met in time");
};

test("listTxnFiles finds nested agent directories and ignores non-json", () => {
  write("julian.1.json");
  write("cc/agent.2.json");
  write("notes.txt");
  assert.deepEqual(listTxnFiles(txns).sort(), ["cc/agent.2.json", "julian.1.json"]);
});

// THE gate that matters most. The live record holds 165 txns, several mentioning a live seat;
// a watcher that replays history answers all of them at once, on startup, unbidden.
test("a feed seeded from the directory reports NOTHING for files that already existed", async () => {
  write("julian.1.json");
  write("cc/agent.2.json");
  const seen = new Set(listTxnFiles(txns));
  const got: string[] = [];
  feed = startFeed(txns, seen, (f) => got.push(f), { sweepMs: 20 });
  await new Promise((r) => setTimeout(r, 250));
  assert.deepEqual(got, []);
});

test("a file created after the feed starts is reported exactly once", async () => {
  const seen = new Set(listTxnFiles(txns));
  const got: string[] = [];
  feed = startFeed(txns, seen, (f) => got.push(f), { sweepMs: 20 });
  write("julian.3.json");
  await until(() => got.length > 0);
  await new Promise((r) => setTimeout(r, 200)); // let the sweep run many times over
  assert.deepEqual(got, ["julian.3.json"], "the sweep must not re-report what fs.watch already did");
});

test("a file in a nested agent directory is reported too", async () => {
  const seen = new Set(listTxnFiles(txns));
  const got: string[] = [];
  feed = startFeed(txns, seen, (f) => got.push(f), { sweepMs: 20 });
  write("cc/agent.4.json");
  await until(() => got.length > 0);
  assert.deepEqual(got, ["cc/agent.4.json"]);
});

// The missed-event path: the sweep is why fs.watch's unreliability is survivable. Simulated by
// starting a feed with watching disabled, so ONLY the sweep can find the file.
test("the reconcile sweep reports a file fs.watch never announced", async () => {
  const seen = new Set(listTxnFiles(txns));
  const got: string[] = [];
  feed = startFeed(txns, seen, (f) => got.push(f), { sweepMs: 20, watch: false });
  write("julian.5.json");
  await until(() => got.length > 0);
  assert.deepEqual(got, ["julian.5.json"]);
});

test("an async fs.watch error falls back to the reconcile sweep", async () => {
  const seen = new Set(listTxnFiles(txns));
  const got: string[] = [];
  let watcher: EventEmitter | null = null;
  let closed = false;
  const watchFn = ((_dir: string, _opts: { recursive: boolean }, _onChange: () => void) => {
    watcher = new EventEmitter();
    return Object.assign(watcher, { close: () => { closed = true; } }) as FSWatcher;
  }) as typeof import("node:fs").watch;

  feed = startFeed(txns, seen, (f) => got.push(f), { sweepMs: 20, watchFn });
  watcher!.emit("error", new Error("EMFILE"));
  write("julian.7.json");
  await until(() => got.length > 0);

  assert.equal(closed, true);
  assert.deepEqual(got, ["julian.7.json"]);
});

test("stop() ends the feed — nothing is reported after it returns", async () => {
  const seen = new Set(listTxnFiles(txns));
  const got: string[] = [];
  const f = startFeed(txns, seen, (x) => got.push(x), { sweepMs: 20 });
  f.stop();
  write("julian.6.json");
  await new Promise((r) => setTimeout(r, 250));
  assert.deepEqual(got, []);
});

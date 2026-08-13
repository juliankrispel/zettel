import { test } from "node:test";
import assert from "node:assert/strict";
import { createQueue } from "../src/watch/queue.ts";
import type { Wake } from "../src/watch/decide.ts";

// Debounce a burst into ONE dispatch, and run dispatches one at a time.
//
// The distinction this module exists to hold: the SESSION is deduplicated, the SUMMONS never is.

const wake = (n: number): Wake => ({ file: `julian.${n}.json`, from: "julian", seq: null });

test("five files landing together produce ONE dispatch that names all five", async () => {
  const batches: string[][] = [];
  const q = createQueue(async (wakes) => { batches.push(wakes.map((w) => w.file)); }, { debounceMs: 20 });

  for (let n = 1; n <= 5; n++) q.add(wake(n));
  await q.drained();

  assert.equal(batches.length, 1, "the SESSION is deduplicated");
  assert.deepEqual(
    batches[0],
    ["julian.1.json", "julian.2.json", "julian.3.json", "julian.4.json", "julian.5.json"],
    "the SUMMONS never is — dropping four here would reproduce the 668s failure inside the fix",
  );
});

test("dispatches never overlap: a wake arriving mid-flight waits its turn", async () => {
  let inFlight = 0;
  let maxConcurrent = 0;
  const order: string[][] = [];
  const q = createQueue(async (wakes) => {
    inFlight++;
    maxConcurrent = Math.max(maxConcurrent, inFlight);
    order.push(wakes.map((w) => w.file));
    await new Promise((r) => setTimeout(r, 60));
    inFlight--;
  }, { debounceMs: 10 });

  q.add(wake(1));
  await new Promise((r) => setTimeout(r, 40)); // the first batch is now in flight
  q.add(wake(2));
  q.add(wake(3));
  await q.drained();

  assert.equal(maxConcurrent, 1, "at most one dispatch in flight");
  assert.deepEqual(order, [["julian.1.json"], ["julian.2.json", "julian.3.json"]]);
});

test("a lone wake still dispatches", async () => {
  const batches: string[][] = [];
  const q = createQueue(async (w) => { batches.push(w.map((x) => x.file)); }, { debounceMs: 10 });
  q.add(wake(7));
  await q.drained();
  assert.deepEqual(batches, [["julian.7.json"]]);
});

test("the same file added twice is dispatched once", async () => {
  const batches: string[][] = [];
  const q = createQueue(async (w) => { batches.push(w.map((x) => x.file)); }, { debounceMs: 10 });
  q.add(wake(1));
  q.add(wake(1));
  await q.drained();
  assert.deepEqual(batches, [["julian.1.json"]]);
});

// A dispatch that throws must not wedge the queue — the doorbell has to survive one bad answer,
// or a single failed spawn silences it for every mention that follows.
test("a failing dispatch does not stop the next batch", async () => {
  const seen: string[][] = [];
  const q = createQueue(async (w) => {
    seen.push(w.map((x) => x.file));
    if (seen.length === 1) throw new Error("spawn blew up");
  }, { debounceMs: 10 });

  q.add(wake(1));
  await q.drained();
  q.add(wake(2));
  await q.drained();

  assert.deepEqual(seen, [["julian.1.json"], ["julian.2.json"]]);
});

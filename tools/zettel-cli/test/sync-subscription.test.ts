import { test } from "node:test";
import assert from "node:assert/strict";
import { SyncHealth } from "../src/sync-backoff.ts";
import { RecordIdCollision } from "../src/sync-state.ts";
import { abortableSleep, runSseSubscription, type SseDeps, type SseResponse } from "../src/sync-subscription.ts";

const binding = { recordId: "rec-1", relay: "https://relay.example", dir: "/tmp/x" } as never;

/** A body that ends immediately: one connect, then the stream closes. */
const closedBody = (): SseResponse["body"] => ({
  getReader: () => ({ read: async () => ({ value: undefined, done: true }) }),
});

interface Harness { readonly delays: number[]; readonly logs: string[]; readonly deps: SseDeps; }
const harness = (
  fetchImpl: SseDeps["fetch"],
  opts: { stopAfterSleeps?: number; runSync?: () => Promise<void> } = {},
): Harness & { readonly controller: AbortController } => {
  const delays: number[] = [];
  const logs: string[] = [];
  const controller = new AbortController();
  const limit = opts.stopAfterSleeps ?? 12;
  return {
    delays, logs, controller,
    deps: {
      fetch: fetchImpl,
      sleep: async (ms: number) => { delays.push(ms); if (delays.length >= limit) controller.abort(); },
      runSync: opts.runSync ?? (async () => {}),
      log: (line: string) => { logs.push(line); },
      health: new SyncHealth(),
    },
  };
};

test("a relay that never answers is retried on an escalating delay, not every 2 seconds", async () => {
  const h = harness(async () => { throw new Error("fetch failed"); });
  await runSseSubscription(binding, h.controller.signal, h.deps);
  assert.deepEqual(h.delays.slice(0, 5), [2_000, 4_000, 8_000, 16_000, 32_000]);
  assert.ok(h.delays.every(d => d <= 5 * 60_000), "no delay may exceed the cap");
});

test("the loop says something twice over a long outage, not once per attempt", async () => {
  const h = harness(async () => { throw new Error("fetch failed"); }, { stopAfterSleeps: 40 });
  await runSseSubscription(binding, h.controller.signal, h.deps);
  assert.equal(h.delays.length, 40);
  assert.equal(h.logs.length, 2, `40 attempts must log twice, got ${h.logs.length}: ${h.logs.join(" | ")}`);
});

/**
 * The 2026-09-21 incident's second loop: a record ID naming several directories was refused
 * 161,720 times because the refusal was caught by the same generic handler and retried.
 */
test("a record-ID collision exits the loop instead of retrying it forever", async () => {
  const h = harness(
    async (): Promise<SseResponse> => ({ status: 200, body: closedBody() }),
    { runSync: async () => { throw new RecordIdCollision("names multiple directories: a, b"); } },
  );
  // If the fix is absent this never resolves on its own — the harness abort is the safety net,
  // so assert on the SLEEP COUNT: a loop that stopped never waited at all.
  await runSseSubscription(binding, h.controller.signal, h.deps);
  assert.equal(h.delays.length, 0, "a stopped loop must not schedule a retry");
  assert.equal(h.logs.length, 1, `a collision must be said once, got ${h.logs.length}`);
  assert.match(h.logs[0]!, /names multiple directories/);
});

test("a reconnect resets the delay, so a flaky relay does not decay to a 5m poll", async () => {
  let call = 0;
  const h = harness(async (): Promise<SseResponse> => {
    call += 1;
    // fail, fail, connect (stream closes), then fail again
    if (call === 3) return { status: 200, body: closedBody() };
    throw new Error("fetch failed");
  }, { stopAfterSleeps: 4 });
  await runSseSubscription(binding, h.controller.signal, h.deps);
  // 2s, 4s while failing; the connect clears the count; the drop after it starts again at 2s.
  assert.deepEqual(h.delays, [2_000, 4_000, 2_000, 4_000]);
  assert.ok(h.logs.some(l => /reconnected/.test(l)), `expected a recovery line, got: ${h.logs.join(" | ")}`);
});

test("a non-200 from the relay backs off too, rather than spinning silently", async () => {
  const h = harness(async (): Promise<SseResponse> => ({ status: 503, body: null }), { stopAfterSleeps: 3 });
  await runSseSubscription(binding, h.controller.signal, h.deps);
  assert.deepEqual(h.delays, [2_000, 4_000, 8_000]);
  assert.ok(h.logs.length >= 1, "a refusing relay must not be silent");
});

test("aborting stops the loop promptly and says nothing further", async () => {
  const controller = new AbortController();
  const delays: number[] = [];
  controller.abort();
  await runSseSubscription(binding, controller.signal, {
    fetch: async () => { throw new Error("should not be called"); },
    sleep: async (ms: number) => { delays.push(ms); },
    runSync: async () => {}, log: () => {}, health: new SyncHealth(),
  });
  assert.equal(delays.length, 0);
});

/**
 * The retry sleep attaches an abort listener so `serve --stop` is not held open for up to the
 * 5m ceiling. Attaching one per sleep and never detaching it leaks a listener per attempt, which
 * on a long outage trips Node's max-listener warning — noise in the very log this slice is
 * trying to quieten.
 */
test("the retry sleep does not leak an abort listener per attempt", async () => {
  const { getEventListeners } = await import("node:events");
  const controller = new AbortController();
  // The sleep's timer is UNREF'D so a 5m wait can never hold `serve --stop` open. In the butler
  // the listening socket keeps the loop alive; an idle test process has nothing, so hold it open
  // here or these awaits never settle.
  const keepAlive = setInterval(() => {}, 1_000);
  try {
    for (let i = 0; i < 25; i += 1) await abortableSleep(1, controller.signal);
    const left = getEventListeners(controller.signal, "abort").length;
    assert.equal(left, 0, `every finished sleep must detach its listener, ${left} left behind`);
  } finally { clearInterval(keepAlive); }
});

test("an aborted sleep resolves at once rather than waiting out the delay", async () => {
  const controller = new AbortController();
  const started = Date.now();
  const pending = abortableSleep(60_000, controller.signal);
  controller.abort();
  await pending;
  assert.ok(Date.now() - started < 5_000, "abort must not wait out the delay");
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { BACKOFF_CAP_MS, SyncHealth } from "../src/sync-backoff.ts";
import { RecordIdCollision } from "../src/sync-state.ts";

const ID = "2SezdeoQ2LWLfo2UYBG4zwNE-Wrn1hBnH_P8HczEKiQ";

test("a transient failure retries, escalating the delay", () => {
  const health = new SyncHealth();
  const first = health.onFailure(ID, new Error("fetch failed"));
  assert.equal(first.action, "retry");
  assert.equal(first.action === "retry" && first.delayMs, 2_000);
  const second = health.onFailure(ID, new Error("fetch failed"));
  assert.equal(second.action === "retry" && second.delayMs, 4_000);
});

test("a record-ID collision STOPS the loop: retrying can never resolve it", () => {
  const health = new SyncHealth();
  const d = health.onFailure(ID, new RecordIdCollision("names multiple directories: a, b"));
  assert.equal(d.action, "stop");
  assert.match(d.log ?? "", /names multiple directories/);
});

/**
 * The defect this replaces: the collision refusal was logged 161,720 times in one session and the
 * SSE drop 324,981 times, because every attempt logged. Assert the COUNT, not the wording — a
 * policy that merely logs less is not the same as one that logs on transitions.
 */
test("a long outage logs twice, not once per attempt", () => {
  const health = new SyncHealth();
  const logs: string[] = [];
  for (let i = 0; i < 500; i += 1) {
    const d = health.onFailure(ID, new Error("fetch failed"));
    assert.equal(d.action, "retry", "a transient failure must never stop the loop");
    if (d.action === "retry" && d.log !== null) logs.push(d.log);
  }
  assert.equal(logs.length, 2, `500 failures must log twice, got ${logs.length}: ${logs.join(" | ")}`);
  assert.match(logs[0]!, /unreachable/);
  assert.match(logs[1]!, /every 5m|still unreachable/);
});

test("a permanent failure logs exactly once even if the caller keeps asking", () => {
  const health = new SyncHealth();
  const logs: string[] = [];
  for (let i = 0; i < 100; i += 1) {
    const d = health.onFailure(ID, new RecordIdCollision("names multiple directories: a, b"));
    assert.equal(d.action, "stop");
    if (d.log !== null) logs.push(d.log);
  }
  assert.equal(logs.length, 1, `100 collisions must log once, got ${logs.length}`);
});

test("reconnecting clears the trouble and says so once", () => {
  const health = new SyncHealth();
  health.onFailure(ID, new Error("fetch failed"));
  health.onFailure(ID, new Error("fetch failed"));
  assert.equal(health.troubled().length, 1);

  const back = health.onConnect(ID);
  assert.match(back.log ?? "", /reconnected/);
  assert.equal(health.troubled().length, 0, "a reconnected binding is no longer troubled");
  assert.equal(health.onConnect(ID).log, null, "a healthy binding says nothing on every poll");

  // And the schedule really did reset — the next failure starts at the base again.
  const next = health.onFailure(ID, new Error("fetch failed"));
  assert.equal(next.action === "retry" && next.delayMs, 2_000);
});

test("troubled() reports what `serve --status` must show: which binding, why, and how long", () => {
  const health = new SyncHealth();
  health.onFailure("dead-relay", new Error("fetch failed"));
  health.onFailure("collided", new RecordIdCollision("names multiple directories: a, b"));
  health.onConnect("healthy");

  const rows = health.troubled();
  assert.equal(rows.length, 2, "only troubled bindings are reported, never healthy ones");
  const byId = new Map(rows.map(r => [r.recordId, r]));
  assert.equal(byId.get("dead-relay")!.dormant, false);
  assert.equal(byId.get("collided")!.dormant, true, "a stopped binding is dormant, not merely failing");
  assert.match(byId.get("collided")!.reason, /names multiple directories/);
  assert.equal(typeof byId.get("dead-relay")!.consecutiveFailures, "number");
});

test("bindings are tracked independently — one dead relay does not mark the others", () => {
  const health = new SyncHealth();
  for (let i = 0; i < 9; i += 1) health.onFailure("dead", new Error("fetch failed"));
  const other = health.onFailure("other", new Error("fetch failed"));
  assert.equal(other.action === "retry" && other.delayMs, 2_000, "a fresh binding starts at the base");
  const dead = health.onFailure("dead", new Error("fetch failed"));
  assert.equal(dead.action === "retry" && dead.delayMs, BACKOFF_CAP_MS);
});

/**
 * A short-lived process must stay silent. `cmdServe` opens every binding's subscription BEFORE it
 * discovers another server already holds the port, then aborts them — so a plain CLI invocation
 * touches a dead relay for a few milliseconds. Announcing on the FIRST failure turned every such
 * invocation into a sync complaint; announcing on the second means a process that is gone in
 * milliseconds never says anything, while a real butler still reports the outage ~2s in.
 */
test("one isolated failure says nothing — a blip is not an outage", () => {
  const health = new SyncHealth();
  const first = health.onFailure(ID, new Error("fetch failed"));
  assert.equal(first.action === "retry" && first.log, null, "the first failure must be silent");
  const second = health.onFailure(ID, new Error("fetch failed"));
  assert.match((second.action === "retry" && second.log) || "", /unreachable/,
    "the second consecutive failure is what announces the outage");
});

test("a permanent failure still speaks immediately — it will never get a second chance", () => {
  const health = new SyncHealth();
  const d = health.onFailure(ID, new RecordIdCollision("names multiple directories: a, b"));
  assert.equal(d.action, "stop");
  assert.match(d.log ?? "", /names multiple directories/,
    "a stop has no later attempt to announce on, so it must announce now");
});

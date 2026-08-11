import { test } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { idleWatch } from "../src/idle.ts";

// Unit gates on the countdown itself. Real timers at tiny values rather than mocked ones: the
// thing under test IS a timer, and a mocked clock would gate the arithmetic around an
// abstraction instead of the behaviour that keeps a butler alive.

test("an absent idle-exit option arms nothing -- the bare butler's contract", async () => {
  let exited = false;
  const w = idleWatch(undefined);
  w.ready();
  w.clientsChanged(0);
  assert.equal(w.armed(), false);
  await delay(60);
  assert.equal(exited, false);
});

test("the countdown arms at readiness, not at construction", async () => {
  let exited = 0;
  const w = idleWatch({ afterMs: 40, onExit: () => { exited++; } });
  assert.equal(w.armed(), false, "constructed but not ready: nothing should be counting");
  await delay(80);
  assert.equal(exited, 0, "a butler that never bound a socket must not exit on a timer");
  w.ready();
  assert.equal(w.armed(), true);
  await delay(120);
  assert.equal(exited, 1);
  w.stop();
});

test("a connected client disarms the countdown; the last one to leave re-arms it", async () => {
  let exited = 0;
  const w = idleWatch({ afterMs: 40, onExit: () => { exited++; } });
  w.ready();
  w.clientsChanged(1);
  assert.equal(w.armed(), false, "someone is connected: nothing should be counting");
  await delay(120);
  assert.equal(exited, 0, "a butler with a live client must never idle-exit");

  w.clientsChanged(0);
  assert.equal(w.armed(), true);
  await delay(120);
  assert.equal(exited, 1);
  w.stop();
});

test("a reconnection inside the window resets the countdown rather than shortening it", async () => {
  let exited = 0;
  const w = idleWatch({ afterMs: 100, onExit: () => { exited++; } });
  w.ready();
  w.clientsChanged(1);
  w.clientsChanged(0);          // client leaves: 100ms starts
  await delay(60);              // 60ms elapsed
  w.clientsChanged(1);          // client returns inside the window
  await delay(80);              // past the ORIGINAL deadline
  assert.equal(exited, 0, "the reconnect must cancel the countdown, not merely pause it");
  w.clientsChanged(0);
  await delay(60);
  assert.equal(exited, 0, "and the new countdown must start from zero, not from 60ms in");
  await delay(80);
  assert.equal(exited, 1);
  w.stop();
});

test("stop() disarms, so a closed server cannot exit a process that outlived it", async () => {
  let exited = 0;
  const w = idleWatch({ afterMs: 40, onExit: () => { exited++; } });
  w.ready();
  assert.equal(w.armed(), true);
  w.stop();
  assert.equal(w.armed(), false);
  await delay(120);
  assert.equal(exited, 0);
});

test("onExit fires exactly once", async () => {
  let exited = 0;
  const w = idleWatch({ afterMs: 30, onExit: () => { exited++; } });
  w.ready();
  await delay(200);
  assert.equal(exited, 1);
  w.stop();
});

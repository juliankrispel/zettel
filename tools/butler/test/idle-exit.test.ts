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

test("onExit fires exactly once, even under traffic that would re-arm an unlatched countdown", async () => {
  let exited = 0;
  const w = idleWatch({ afterMs: 30, onExit: () => { exited++; } });
  w.ready();
  await delay(80);
  assert.equal(exited, 1, "the natural firing");

  // Drive exactly the traffic an unlatched reassess() would treat as a fresh reason to arm:
  // another "nobody's here" report, and a reconnect-then-leave cycle (the same shape as the
  // reconnection test above, just arriving after the countdown already fired once).
  w.clientsChanged(0);
  await delay(80);
  assert.equal(exited, 1, "a second firing would mean exiting a process that already exited");

  w.clientsChanged(1);
  w.clientsChanged(0);
  await delay(80);
  assert.equal(exited, 1, "a second firing would mean exiting a process that already exited");

  w.stop();
});

// Pin 2's readiness guard exists for a call ordering that is not hypothetical: a membership
// change can arrive before the socket is ever bound (a stale/duplicate report) or, on the real
// shutdown path, arrive AFTER stop() -- req.on("close") firing for still-connected clients as
// the server closes, wired by Task 4 to call clientsChanged(0). Without "!serving" in the
// reassess() guard, either ordering arms a fresh countdown that ends in process.exit() on a
// butler with no socket to be idle from.

test("a membership change before readiness must not arm -- nothing has been bound yet", async () => {
  let exited = 0;
  const w = idleWatch({ afterMs: 40, onExit: () => { exited++; } });
  w.clientsChanged(0);
  assert.equal(w.armed(), false, "a butler that has not bound a socket has nothing to be idle from");
  await delay(80);
  assert.equal(exited, 0, "no socket, no countdown, no exit");
  w.ready();
  assert.equal(w.armed(), true, "readiness is what opens the window");
  w.stop();
});

test("a membership change after stop() must not re-arm -- the real shutdown path", async () => {
  let exited = 0;
  const w = idleWatch({ afterMs: 40, onExit: () => { exited++; } });
  w.ready();
  w.clientsChanged(1);
  w.stop();
  w.clientsChanged(0);          // the closing server's clients disconnecting, arriving late
  assert.equal(w.armed(), false, "a closed server must not schedule an exit");
  await delay(80);
  assert.equal(exited, 0, "stop() must be final, not merely a pause");
});

import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { createButler } from "../src/server.ts";

// In-process gates through the real server. These are the acceptance walk's items 1, 2, 4 and 5
// at unit speed; item 3 (the hand-started butler) is Task 5's process-level gate.

const bootDoc = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "butler-idle-"));
  mkdirSync(join(dir, "txns"), { recursive: true });
  writeFileSync(join(dir, "base.json"), '{"markOps":[],"runs":[],"v":1}');
  return dir;
};

const listen = (srv: Server): Promise<number> =>
  new Promise((res) => srv.listen(0, "127.0.0.1", () => res((srv.address() as AddressInfo).port)));

/** An SSE client held open exactly the way a browser or `zettel watch` holds one. */
const connect = async (port: number, as?: string): Promise<{ close: () => void }> => {
  const ac = new AbortController();
  const qs = as === undefined ? "" : `?as=${encodeURIComponent(as)}`;
  const res = await fetch(`http://127.0.0.1:${port}/events${qs}`, { signal: ac.signal });
  // Drain in the background; without a reader the socket can stay unestablished.
  void res.body?.getReader().read().catch(() => {});
  await delay(50); // let the server register the connection before anyone asserts on it
  return { close: () => ac.abort() };
};

test("a butler with no client exits after the idle window, and says why", { timeout: 15_000 }, async () => {
  const dir = bootDoc();
  let exits = 0;
  const server = createButler(dir, { idleExit: { afterMs: 200, onExit: () => { exits++; } } });
  try {
    await listen(server);
    assert.equal(exits, 0);
    await delay(600);
    assert.equal(exits, 1, "nobody ever connected: this butler has no reason to exist");
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a connected client keeps the butler alive indefinitely -- and proves the mechanism was live", { timeout: 15_000 }, async () => {
  const dir = bootDoc();
  let exits = 0;
  const server = createButler(dir, { idleExit: { afterMs: 150, onExit: () => { exits++; } } });
  let client: { close: () => void } | undefined;
  try {
    const port = await listen(server);
    client = await connect(port, "cc/resident");
    await delay(700); // several windows
    assert.equal(exits, 0, "a resident agent must never be reaped out from under its doorbell");
    // Proof the mechanism was actually live, not merely absent: an unwired createButler would
    // pass the assertion above trivially, because exits never increments regardless of who is
    // connected. Disconnecting now and requiring the SAME countdown to fire converts "nothing
    // happened" into "nothing happened, and here is proof something could have."
    client.close();
    client = undefined;
    await delay(400); // past afterMs, now that nobody is connected
    assert.equal(exits, 1, "the resident leaving must re-arm the very countdown its presence disarmed");
  } finally {
    client?.close();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("server.close() stops an armed countdown -- it must not outlive the server it belonged to", { timeout: 15_000 }, async () => {
  const dir = bootDoc();
  let exits = 0;
  const server = createButler(dir, { idleExit: { afterMs: 300, onExit: () => { exits++; } } });
  try {
    await listen(server);
    assert.equal(exits, 0);
    await delay(50); // nobody ever connects: the countdown arms and is running
    server.close();
    await delay(600); // past the ORIGINAL afterMs window
    assert.equal(
      exits,
      0,
      "closing the server must stop its countdown, not merely stop noticing it -- an " +
        "unstopped timer outlives the server it belonged to, firing later on a process with " +
        "nothing left to be idle from (and keeping the event loop alive to do it)",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an anonymous client (no ?as=) also counts as a reason to exist", { timeout: 15_000 }, async () => {
  const dir = bootDoc();
  let exits = 0;
  const server = createButler(dir, { idleExit: { afterMs: 150, onExit: () => { exits++; } } });
  let client: { close: () => void } | undefined;
  try {
    const port = await listen(server);
    client = await connect(port); // a reader that never claimed a seat is still a reader
    await delay(500);
    assert.equal(exits, 0);
  } finally {
    client?.close();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the last client leaving starts the countdown", { timeout: 15_000 }, async () => {
  const dir = bootDoc();
  let exits = 0;
  const server = createButler(dir, { idleExit: { afterMs: 200, onExit: () => { exits++; } } });
  try {
    const port = await listen(server);
    const client = await connect(port, "cc/leaving");
    await delay(300);
    assert.equal(exits, 0);
    client.close();
    await delay(700);
    assert.equal(exits, 1);
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// PIN 4's GATE, at unit scale: a reconnect inside the window must not cost the butler its life.
test("a client that disconnects and returns inside the window finds the butler serving", { timeout: 15_000 }, async () => {
  const dir = bootDoc();
  let exits = 0;
  const server = createButler(dir, { idleExit: { afterMs: 1000, onExit: () => { exits++; } } });
  try {
    const port = await listen(server);
    const first = await connect(port, "cc/refresher");
    first.close();
    await delay(200); // well inside the 1000ms window -- a page reload's gap
    const second = await connect(port, "cc/refresher");
    await delay(1200); // past the ORIGINAL deadline
    assert.equal(exits, 0, "the reconnect renews the reason to exist");
    const res = await fetch(`http://127.0.0.1:${port}/doc`);
    assert.equal(res.ok, true, "and the butler is still serving, not merely un-exited");
    second.close();
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("without idleExit, createButler arms nothing at all", { timeout: 15_000 }, async () => {
  const dir = bootDoc();
  const server = createButler(dir);
  try {
    const port = await listen(server);
    await delay(400);
    const res = await fetch(`http://127.0.0.1:${port}/doc`);
    assert.equal(res.ok, true, "the bare butler's contract is unchanged");
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

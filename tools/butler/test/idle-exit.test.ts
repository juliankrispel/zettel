import { test } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { idleWatch } from "../src/idle.ts";
import { writeFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { serveRoots } from "../src/serve.ts";
import { recordDir } from "./one-record.ts";
import { spawn } from "node:child_process";
import { butlerLockPath } from "../src/lock.ts";

// Unit gates on the countdown itself. Real timers at tiny values rather than mocked ones: the
// thing under test IS a timer, and a mocked clock would gate the arithmetic around an
// abstraction instead of the behaviour that keeps a butler alive.

test("an absent idle-exit option arms nothing -- the bare butler's contract", async () => {
  // `exited` used to be declared and never reassigned, so `assert.equal(exited, false)` below
  // was a tautology -- it could not have failed no matter what idleWatch(undefined) did, because
  // nothing in the NEVER path (idle.ts's short-circuit for `exit === undefined`) has an onExit
  // to wire it to. Instrumenting the real mechanism arming USES -- setTimeout -- makes the
  // assertion actually reach idleWatch(undefined)'s behaviour: if a future edit ever lets the
  // undefined path fall through into the real countdown branch, that branch calls setTimeout to
  // arm, and this counter would move off zero. Proven red by temporarily bypassing the NEVER
  // short-circuit in idle.ts (see idle-exit-tautology-mutation-red.txt in the task report) --
  // both this assertion and `w.armed()` below caught it; restored afterward.
  const realSetTimeout = globalThis.setTimeout;
  let timersArmed = 0;
  // @ts-expect-error -- instrumenting a global for the duration of this test only, restored below
  globalThis.setTimeout = (...args: Parameters<typeof setTimeout>) => {
    timersArmed++;
    return realSetTimeout(...args);
  };
  try {
    const w = idleWatch(undefined);
    w.ready();
    w.reasonsChanged(0);
    assert.equal(w.armed(), false);
    await delay(60);
    assert.equal(timersArmed, 0, "idleWatch(undefined) must never schedule a countdown timer");
  } finally {
    globalThis.setTimeout = realSetTimeout;
  }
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
  w.reasonsChanged(1);
  assert.equal(w.armed(), false, "someone is connected: nothing should be counting");
  await delay(120);
  assert.equal(exited, 0, "a butler with a live client must never idle-exit");

  w.reasonsChanged(0);
  assert.equal(w.armed(), true);
  await delay(120);
  assert.equal(exited, 1);
  w.stop();
});

test("a reconnection inside the window resets the countdown rather than shortening it", async () => {
  let exited = 0;
  const w = idleWatch({ afterMs: 100, onExit: () => { exited++; } });
  w.ready();
  w.reasonsChanged(1);
  w.reasonsChanged(0);          // client leaves: 100ms starts
  await delay(60);              // 60ms elapsed
  w.reasonsChanged(1);          // client returns inside the window
  await delay(80);              // past the ORIGINAL deadline
  assert.equal(exited, 0, "the reconnect must cancel the countdown, not merely pause it");
  w.reasonsChanged(0);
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
  w.reasonsChanged(0);
  await delay(80);
  assert.equal(exited, 1, "a second firing would mean exiting a process that already exited");

  w.reasonsChanged(1);
  w.reasonsChanged(0);
  await delay(80);
  assert.equal(exited, 1, "a second firing would mean exiting a process that already exited");

  w.stop();
});

// Pin 2's readiness guard exists for a call ordering that is not hypothetical: a membership
// change can arrive before the socket is ever bound (a stale/duplicate report) or, on the real
// shutdown path, arrive AFTER stop() -- req.on("close") firing for still-connected clients as
// the server closes, wired by Task 4 to call reasonsChanged(0). Without "!serving" in the
// reassess() guard, either ordering arms a fresh countdown that ends in process.exit() on a
// butler with no socket to be idle from.

test("a membership change before readiness must not arm -- nothing has been bound yet", async () => {
  let exited = 0;
  const w = idleWatch({ afterMs: 40, onExit: () => { exited++; } });
  w.reasonsChanged(0);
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
  w.reasonsChanged(1);
  w.stop();
  w.reasonsChanged(0);          // the closing server's clients disconnecting, arriving late
  assert.equal(w.armed(), false, "a closed server must not schedule an exit");
  await delay(80);
  assert.equal(exited, 0, "stop() must be final, not merely a pause");
});

// In-process gates through the real server. These are the acceptance walk's items 1, 2, 4 and 5
// at unit speed; item 3 (the hand-started butler) is Task 5's process-level gate.

const bootDoc = (): string => {
  const dir = recordDir();
  writeFileSync(join(dir, "base.json"), '{"markOps":[],"runs":[],"v":1}');
  return dir;
};

// The countdown's arming surface is serveRoots's own `idleExit` (the same shared idleWatch these
// gates used to arm through the retired per-document factory -- row 73).
const serverFor = (dir: string, opts: Parameters<typeof serveRoots>[1] = {}): Server =>
  serveRoots(() => ({ kind: "ok", roots: [dirname(dir)] }), opts);

const listen = (srv: Server): Promise<number> =>
  new Promise((res) => srv.listen(0, "127.0.0.1", () => res((srv.address() as AddressInfo).port)));

/**
 * The prefix every route hangs off: the origin PLUS the document's name.
 *
 * The name is shelf.ts's rule -- the directory's last segment with `.zettel` stripped -- derived
 * here rather than spelled out, because each of these tests boots its own temp record.
 */
const docBase = (port: number, dir: string): string =>
  `http://127.0.0.1:${port}/${basename(dir, ".zettel")}`;

/**
 * An SSE client held open exactly the way a browser or `zettel watch` holds one.
 *
 * `docDir`, when given, is what makes a seat claim REAL (`claimsSeat` in server.ts requires
 * `?doc=` to resolve to the served directory, per `sameDoc`) -- most callers here only need a
 * connection to count against the idle watch, which happens regardless of `?as=` or `?doc=`, so
 * this stays optional rather than forcing every call site to plumb a directory it doesn't need.
 */
const connect = async (base: string, as?: string, docDir?: string): Promise<{ close: () => void }> => {
  const ac = new AbortController();
  const params = new URLSearchParams();
  if (as !== undefined) params.set("as", as);
  if (docDir !== undefined) params.set("doc", docDir);
  const qs = params.size === 0 ? "" : `?${params.toString()}`;
  const res = await fetch(`${base}/events${qs}`, { signal: ac.signal });
  // Drain in the background; without a reader the socket can stay unestablished.
  void res.body?.getReader().read().catch(() => {});
  await delay(50); // let the server register the connection before anyone asserts on it
  return { close: () => ac.abort() };
};

test("a butler with no client exits after the idle window, and says why", { timeout: 15_000 }, async () => {
  const dir = bootDoc();
  let exits = 0;
  const server = serverFor(dir, { idleExit: { afterMs: 200, onExit: () => { exits++; } } });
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
  const server = serverFor(dir, { idleExit: { afterMs: 150, onExit: () => { exits++; } } });
  let client: { close: () => void } | undefined;
  try {
    const port = await listen(server);
    client = await connect(docBase(port, dir), "cc/resident");
    await delay(700); // several windows
    assert.equal(exits, 0, "a resident agent must never be reaped out from under its doorbell");
    // Proof the mechanism was actually live, not merely absent: an unwired server would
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
  const server = serverFor(dir, { idleExit: { afterMs: 300, onExit: () => { exits++; } } });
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

// Nothing structural stops a future edit from moving registerClient above the seat check --
// nothing FAILS if that happens, it just silently leaves a refused connection's `res` in
// `clients` forever, with no close handler ever attached to remove it. The client set then never
// reaches zero, so the countdown never arms: an immortal butler.
test("a refused second claim on a live seat must not be registered -- an immortal butler otherwise", { timeout: 15_000 }, async () => {
  const dir = bootDoc();
  let exits = 0;
  const server = serverFor(dir, { idleExit: { afterMs: 200, onExit: () => { exits++; } } });
  let client: { close: () => void } | undefined;
  try {
    const port = await listen(server);
    client = await connect(docBase(port, dir), "cc/incumbent", dir); // ?doc= is what makes claimsSeat true
    const refused = await fetch(
      `${docBase(port, dir)}/events?as=${encodeURIComponent("cc/incumbent")}&doc=${encodeURIComponent(dir)}`,
    );
    assert.equal(refused.status, 423, "a duplicate seat claim must be refused");
    await refused.text(); // drain the completed error response -- it was never a held-open stream
    client.close();
    client = undefined;
    await delay(500); // past afterMs
    assert.equal(
      exits,
      1,
      "the incumbent leaving must still start the countdown -- if the refused connection had " +
        "been registered, the client set would never reach zero and this butler would never " +
        "idle-exit (an immortal butler)",
    );
  } finally {
    client?.close();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// Idle means NO CONNECTED SSE CLIENTS -- never "no recent requests". /working and /working/clear
// are fire-and-forget, exactly like /txn and /selection; letting any of them extend a life would
// keep a butler alive for a writer who is not reading (idle.ts's own header comment). This is
// structurally true today because nothing in these handlers touches `idle` -- this test is what
// keeps it true if someone later wires one of them to reset the countdown as a "liveness" signal.
test("one-shot POST traffic with no SSE client never extends the idle window", { timeout: 15_000 }, async () => {
  const dir = bootDoc();
  let exits = 0;
  const server = serverFor(dir, { idleExit: { afterMs: 300, onExit: () => { exits++; } } });
  try {
    const port = await listen(server);
    const seat = "cc/no-sse-writer";
    for (let i = 0; i < 4; i++) {
      await fetch(`${docBase(port, dir)}/working`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ seat, thread: "t", file: "f" }),
      });
      await fetch(`${docBase(port, dir)}/working/clear`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ seat }),
      });
      await delay(80); // spacing tighter than afterMs -- if POSTs reset the countdown like a
      // heartbeat would, this spacing keeps re-arming it and it would never fire during the loop
    }
    await delay(200); // give the (real) countdown, armed since listen(), time to have long fired
    assert.equal(exits, 1, "one-shot POST traffic with no SSE client must not keep this butler alive");
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an anonymous client (no ?as=) also counts as a reason to exist", { timeout: 15_000 }, async () => {
  const dir = bootDoc();
  let exits = 0;
  const server = serverFor(dir, { idleExit: { afterMs: 150, onExit: () => { exits++; } } });
  let client: { close: () => void } | undefined;
  try {
    const port = await listen(server);
    client = await connect(docBase(port, dir)); // a reader that never claimed a seat is still a reader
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
  const server = serverFor(dir, { idleExit: { afterMs: 200, onExit: () => { exits++; } } });
  // Declared OUTSIDE try, closed in finally alongside the server -- an assertion failure below
  // must not leak a live socket and its uncleared heartbeat interval. A finally that closes only
  // the server does not: server.close() does not destroy live connections, so a client held in a
  // try-scoped const that never runs its close() line turns a red assertion into a hang.
  let client: { close: () => void } | undefined;
  try {
    const port = await listen(server);
    client = await connect(docBase(port, dir), "cc/leaving");
    await delay(300);
    assert.equal(exits, 0);
    client.close();
    client = undefined;
    await delay(700);
    assert.equal(exits, 1);
  } finally {
    client?.close();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// PIN 4's GATE, at unit scale: a reconnect inside the window must not cost the butler its life.
test("a client that disconnects and returns inside the window finds the butler serving", { timeout: 15_000 }, async () => {
  const dir = bootDoc();
  let exits = 0;
  const server = serverFor(dir, { idleExit: { afterMs: 1000, onExit: () => { exits++; } } });
  // Same reasoning as "the last client leaving" above: declared outside try, closed in finally.
  let client: { close: () => void } | undefined;
  try {
    const port = await listen(server);
    client = await connect(docBase(port, dir), "cc/refresher");
    client.close();
    client = undefined;
    await delay(200); // well inside the 1000ms window -- a page reload's gap
    client = await connect(docBase(port, dir), "cc/refresher");
    await delay(1200); // past the ORIGINAL deadline
    assert.equal(exits, 0, "the reconnect renews the reason to exist");
    const res = await fetch(`${docBase(port, dir)}/doc`);
    assert.equal(res.ok, true, "and the butler is still serving, not merely un-exited");
  } finally {
    client?.close();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("without idleExit, serveRoots arms nothing at all", { timeout: 15_000 }, async () => {
  const dir = bootDoc();
  const server = serverFor(dir);
  try {
    const port = await listen(server);
    await delay(400);
    const res = await fetch(`${docBase(port, dir)}/doc`);
    assert.equal(res.ok, true, "the bare butler's contract is unchanged");
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// Process-level gates. The flag parse and the exit live in index.ts's startup sequence, which
// in-process server tests never reach -- the same reason single-instance.test.ts exists.

const CLI_HERE = dirname(fileURLToPath(import.meta.url));
const BUTLER_ENTRY = join(CLI_HERE, "..", "src", "index.ts");
const TSX = fileURLToPath(import.meta.resolve("tsx"));

const exitOf = (proc: ReturnType<typeof spawn>): Promise<{ code: number | null; stderr: string }> =>
  new Promise((res) => {
    let stderr = "";
    proc.stderr?.on("data", (b) => { stderr += String(b); });
    proc.on("exit", (code) => res({ code, stderr }));
  });

// The butler binds an EPHEMERAL port and says which one it got; this reads that back.
//
// It used to ask the OS for a free port by binding one, closing it, and handing the number on --
// which leaves a window between the close and the butler's own bind where anything else on the
// machine can take it. Under a parallel suite that window is not theoretical. Binding `0` once,
// in the process that actually wants the socket, has no window at all: the port is never
// unheld between being chosen and being used.
const startButler = async (dir: string, args: string[] = []) => {
  const proc = spawn("node", ["--import", TSX, BUTLER_ENTRY, dir, "0", ...args], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  const done = exitOf(proc);
  let out = "";
  const port = await new Promise<number>((res, rej) => {
    const timer = setTimeout(() => rej(new Error(`butler never announced a port:\n${out}`)), 20_000);
    timer.unref();
    proc.stdout?.on("data", (b) => {
      out += String(b);
      const m = /on http:\/\/127\.0\.0\.1:(\d+)/.exec(out);
      if (m) { clearTimeout(timer); res(Number(m[1])); }
    });
    proc.on("exit", (code) => {
      clearTimeout(timer);
      rej(new Error(`butler exited (${code}) before announcing a port:\n${out}`));
    });
  });
  // Announcing is not serving: the readiness poll stays, and now has a port it knows is real.
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${docBase(port, dir)}/doc`)).ok) break;
    } catch { /* not up yet */ }
    await delay(100);
  }
  return { proc, done, port };
};

test("a spawned butler with --idle-exit exits 0 when nobody ever connects", { timeout: 30_000 }, async () => {
  const dir = bootDoc();
  const { proc, done } = await startButler(dir, ["--idle-exit", "1"]);
  try {
    const { code, stderr } = await Promise.race([
      done,
      delay(10_000).then(() => { throw new Error("butler never exited"); }),
    ]);
    assert.equal(code, 0, "an idle-exit is an ordinary end, not a failure");
    // NOT /idle/i: that regex was satisfied for its whole life by the fixture path
    // ("butler-idle-…") interpolated into the message, never by the message itself.
    assert.match(stderr, /nobody has been connected/, "the exit must say why it happened");
    assert.match(stderr, /zettel edit/, "and must name the way back");
    // The lock is released on the way out, so the next butler need not wait to discover it.
    assert.equal(existsSync(butlerLockPath(dir)), false);
  } finally {
    proc.kill("SIGKILL");
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a hand-started butler (no flag) is still running after two idle windows", { timeout: 30_000 }, async () => {
  const dir = bootDoc();
  const { proc, port } = await startButler(dir);
  try {
    await delay(3000); // 2N against the 1s used above, and 25x the largest value in these tests
    assert.equal(proc.exitCode, null, "nothing armed a countdown, so nothing may end it");
    assert.equal((await fetch(`${docBase(port, dir)}/doc`)).ok, true);
  } finally {
    proc.kill("SIGKILL");
    rmSync(dir, { recursive: true, force: true });
  }
});

test("--idle-exit refuses a value that is not a positive number, loudly and non-zero", { timeout: 30_000 }, async () => {
  const dir = bootDoc();
  // No port is allocated: this gate never gets as far as a socket. `--idle-exit` is validated
  // during the startup sequence, ahead of the bind, which is why all four bad values can run
  // back-to-back without ever contending for anything.
  for (const bad of ["0", "-5", "soon", ""]) {
    const proc = spawn("node", ["--import", TSX, BUTLER_ENTRY, dir, "0", "--idle-exit", bad], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    const { code, stderr } = await exitOf(proc);
    assert.equal(code, 1, `--idle-exit ${JSON.stringify(bad)} must refuse, not guess`);
    assert.match(stderr, /--idle-exit/);
  }
  rmSync(dir, { recursive: true, force: true });
});

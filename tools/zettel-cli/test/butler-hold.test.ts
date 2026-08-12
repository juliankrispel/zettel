import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer, type ServerResponse } from "node:http";
import * as net from "node:net";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { holdButler, decideAfterFailedHold } from "../src/butler-hold.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));
const DRIVER = join(HERE, "hold-unref-driver.ts");

// The frame butler actually writes, byte for byte: `eventFrame` in tools/butler/src/server.ts:282
// is `event: ${e.event}\ndata: ${JSON.stringify(e)}\n\n`. The stub must not paraphrase it -- a
// stub that emits a shape butler never emits would let the parser be wrong and the gate be green.
const HELLO = `event: hello\ndata: {"event":"hello","seq":0,"epoch":"stub"}\n\n`;

/** A stub butler. `onConnect` decides what (if anything) it says on /events. */
const stub = async (
  onConnect: (res: ServerResponse) => void,
): Promise<{ port: number; close: () => Promise<void> }> => {
  const open = new Set<ServerResponse>();
  const srv = createServer((_req, res) => {
    open.add(res);
    res.on("close", () => open.delete(res));
    onConnect(res);
  });
  // Final review, Finding B: unref'd so this stub is never the reason the process stays alive.
  // node:test ABANDONS a timed-out test without aborting it -- the test body's own `finally {
  // await s.close() }` then never runs, and a referenced server here would keep listening
  // forever, failing the process to exit AFTER the timeout has already been reported (the
  // hang-instead-of-fail class this task keeps finding elsewhere). Safe: unref only tells the
  // event loop this handle alone should not keep it alive -- a LIVE test still has its own
  // `await`s pinning the loop for as long as it's actually running, so this only matters once
  // nothing else is.
  srv.unref();
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
  const { port } = srv.address() as net.AddressInfo;
  return {
    port,
    close: () => new Promise<void>((r) => {
      for (const res of open) res.destroy();
      srv.close(() => r());
    }),
  };
};

const sse = (res: ServerResponse): void => {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  res.write(HELLO);
};

/** A port nothing is listening on: bind one, read it, give it back. */
const closedPort = (): Promise<number> =>
  new Promise((res) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address() as net.AddressInfo;
      srv.close(() => res(port));
    });
  });

// INVARIANT for every { timeout: N } in this file: N is a HANG-catcher, not a performance budget,
// so it must sit STRICTLY and COMFORTABLY above the largest wall-clock tolerance the test's own
// body can legitimately take -- an internal `setTimeout` wait, an `assert.ok(elapsed < X)` bound,
// `holdButler`'s own default HOLD_TIMEOUT_MS ceiling when a test doesn't override it, or (test 7)
// a 15s internal SIGKILL bomb. Get the direction backwards and the outer bound kills the test
// before its own diagnostic assertion ever runs -- a real regression then looks identical to a
// timeout, and you learn nothing about which one happened. (Fix round 2: test 2 originally had
// this backwards -- see task-1-report.md.)
test("a hello frame is what makes the hold ok", { timeout: 10_000 }, async () => {
  const s = await stub(sse);
  try {
    const hold = await holdButler(`http://127.0.0.1:${s.port}`);
    assert.equal(hold.ok, true, hold.ok ? "" : `${hold.failure}: ${hold.reason}`);
  } finally {
    await s.close();
  }
});

test("a butler that accepts and never speaks is a bounded timeout, not a hang", { timeout: 15_000 }, async () => {
  const s = await stub(() => { /* accept, write nothing, ever */ });
  const started = Date.now();
  try {
    const hold = await holdButler(`http://127.0.0.1:${s.port}`, 150);
    assert.equal(hold.ok, false);
    if (hold.ok) return;
    assert.equal(hold.failure, "timeout");
    assert.match(hold.reason, /hello/, "the reason must name what did not arrive");
    // The point of the gate is BOUNDED, not fast: the upper bound is loose on purpose so load
    // cannot make it lie. Without the timeout this test does not fail, it never returns.
    //
    // This 5_000ms is the largest tolerance this test's body can legitimately take, which is why
    // the test's own outer `{ timeout: 15_000 }` sits well above it rather than below: an outer
    // bound tighter than this assertion's own tolerance would kill the test before this line ever
    // ran, turning a legitimately-slow-under-load pass into an outer-timeout failure with no
    // diagnostic -- the exact flake class this loose bound exists to prevent (fix round 2).
    assert.ok(Date.now() - started < 5_000, `the hold ran ${Date.now() - started}ms past a 150ms budget`);
  } finally {
    await s.close();
  }
});

test("a refused connection is refused, and never mistaken for slow", { timeout: 10_000 }, async () => {
  const hold = await holdButler(`http://127.0.0.1:${await closedPort()}`);
  assert.equal(hold.ok, false);
  if (hold.ok) return;
  assert.equal(hold.failure, "refused");
});

test("a butler that answers with something other than an event stream is unusable", { timeout: 10_000 }, async () => {
  const s = await stub((res) => { res.writeHead(500); res.end("no"); });
  try {
    const hold = await holdButler(`http://127.0.0.1:${s.port}`);
    assert.equal(hold.ok, false);
    if (hold.ok) return;
    assert.equal(hold.failure, "unusable");
    assert.match(hold.reason, /500/, "the reason must name what it answered");
  } finally {
    await s.close();
  }
});

test("a stream that ends after hello is a loss, reported exactly once", { timeout: 10_000 }, async () => {
  let cut: (() => void) | null = null;
  const s = await stub((res) => { sse(res); cut = () => res.destroy(); });
  try {
    const hold = await holdButler(`http://127.0.0.1:${s.port}`);
    assert.equal(hold.ok, true);
    if (!hold.ok) return;
    const reasons: string[] = [];
    hold.held.onLost((r) => reasons.push(r));
    cut!();
    // `end` and `close` can both fire for one dropped stream; the caller must hear one loss.
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(reasons.length, 1, `expected exactly one loss, got ${reasons.length}: ${reasons.join(" | ")}`);
  } finally {
    await s.close();
  }
});

test("a connection WE closed is not a loss", { timeout: 10_000 }, async () => {
  const s = await stub(sse);
  try {
    const hold = await holdButler(`http://127.0.0.1:${s.port}`);
    assert.equal(hold.ok, true);
    if (!hold.ok) return;
    const reasons: string[] = [];
    hold.held.onLost((r) => reasons.push(r));
    hold.held.release();
    hold.held.release(); // idempotent
    await new Promise((r) => setTimeout(r, 300));
    assert.deepEqual(reasons, [], "release() must not be reported to the caller as the butler vanishing");
  } finally {
    await s.close();
  }
});

// Finding 2 (fix round 1): Task 3 registers onLost only AFTER awaiting Promise.all on an esbuild
// bundle and a browser launch -- a window of SECONDS, not microseconds. If the loss already landed
// by the time onLost is called, the old code's `lostFired` latch meant the callback that arrives
// afterward can never fire: the caller would see silence, not the reason. This must red against
// the pre-fix source (the callback is registered well after `cut()` and the 300ms settle window).
test("a loss that lands before onLost is registered is still delivered, exactly once", { timeout: 10_000 }, async () => {
  let cut: (() => void) | null = null;
  const s = await stub((res) => { sse(res); cut = () => res.destroy(); });
  try {
    const hold = await holdButler(`http://127.0.0.1:${s.port}`);
    assert.equal(hold.ok, true);
    if (!hold.ok) return;
    cut!();
    // Let the loss land on the wire BEFORE anyone is listening for it -- this is the seconds-long
    // window Task 3 actually hits (spawn + Promise.all on a bundle and a browser launch), not just
    // an artificial ordering.
    await new Promise((r) => setTimeout(r, 300));
    const reasons: string[] = [];
    hold.held.onLost((r) => reasons.push(r));
    // The delivery on a loss that already landed must be synchronous (or at least not require a
    // second wire event to arrive), since there is no second event coming.
    assert.equal(reasons.length, 1, `expected exactly one loss delivered on late registration, got ${reasons.length}: ${reasons.join(" | ")}`);
  } finally {
    await s.close();
  }
});

test("the hold's socket is unref'd: a process holding one still exits on its own", { timeout: 20_000 }, async () => {
  const s = await stub(sse);
  try {
    const child = spawn("node", ["--import", TSX_LOADER, DRIVER, `http://127.0.0.1:${s.port}`], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    child.stdout.on("data", (b) => { out += String(b); });
    child.stderr.on("data", (b) => { out += String(b); });
    const code = await new Promise<number | null>((r) => {
      // If the socket were ref'd the child would never exit; kill it so this reports a FAILURE
      // rather than the suite's own timeout, which says nothing about why.
      const bomb = setTimeout(() => child.kill("SIGKILL"), 15_000);
      child.on("exit", (c) => { clearTimeout(bomb); r(c); });
    });
    assert.equal(code, 0, `the driver did not exit cleanly on its own (code ${code}):\n${out}`);
    assert.match(out, /held/);
  } finally {
    await s.close();
  }
});

// G-4. No process, no timing, no sleeps -- the judgment was extracted from the I/O precisely so
// it could be driven like this.
const LOCK = { pid: 111, port: 14321, startedAt: 1_700_000_000_000 };

test("a lock whose pid is gone means the butler exited in the gap: spawn, and say so", () => {
  const out = decideAfterFailedHold("/tmp/r.zettel", LOCK, null, "ECONNREFUSED");
  assert.equal(out.kind, "spawn");
  if (out.kind !== "spawn") return;
  assert.match(out.note, /pid 111/, "name the butler that went away");
  assert.match(out.note, /14321/, "and the port it was on");
  assert.match(out.note, /\/tmp\/r\.zettel/, "and the record, since a user may have several open");
  assert.match(out.note, /ECONNREFUSED/, "and why we could not reach it");
  assert.match(out.note, /Starting a fresh one/, "and what happens next, in this invocation");
});

test("a lock whose pid is alive means something is there and mute: refuse, and start nothing", () => {
  const out = decideAfterFailedHold("/tmp/r.zettel", LOCK, LOCK, "no hello frame within 5000ms");
  assert.equal(out.kind, "refuse");
  if (out.kind !== "refuse") return;
  assert.match(out.message, /pid 111/);
  assert.match(out.message, /Nothing was started/, "the consequence, stated rather than inferred");
  assert.match(out.message, /wait for it to finish starting/, "the honest half of the ambiguity");
});

test("the refusal names the pid that holds the claim NOW, not the one we first read", () => {
  // Between our lock read and our failed hold, a different butler may have taken the claim.
  // Sending a human to kill 111 when 222 owns the record is worse than saying nothing.
  const now = { pid: 222, port: 14999, startedAt: 1_700_000_009_000 };
  const out = decideAfterFailedHold("/tmp/r.zettel", LOCK, now, "no hello frame within 5000ms");
  assert.equal(out.kind, "refuse");
  if (out.kind !== "refuse") return;
  assert.match(out.message, /pid 222/);
  assert.match(out.message, /14999/);
  assert.doesNotMatch(out.message, /pid 111/, "the stale pid must not appear at all");
});

test("neither message leaks a raw exception shape at a human", () => {
  const ugly = "Error: connect ECONNREFUSED 127.0.0.1:14321\n    at TCPConnectWrap.afterConnect";
  for (const out of [
    decideAfterFailedHold("/tmp/r.zettel", LOCK, null, ugly),
    decideAfterFailedHold("/tmp/r.zettel", LOCK, LOCK, ugly),
  ]) {
    const text = out.kind === "spawn" ? out.note : out.message;
    assert.doesNotMatch(text, /\n\s+at /, "a stack frame reached a sentence meant for a person");
  }
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cmdServe, type ServeVerbOpts } from "../src/serve-verb.ts";
import { defaultStateDir, discoveryPath, readServer, replaceServer } from "../src/discovery.ts";
import { defaultHeldRoot } from "../src/custody.ts";
import { defaultKeysRoot } from "../src/keystore.ts";
import { defaultConfigDir } from "../src/seat.ts";
import { addRoot } from "../src/roots.ts";
import { serveConfigPath } from "../src/serve-config.ts";
import { saveBinding, type SyncBinding } from "../src/sync-state.ts";
import { PROTOCOL_VERSION } from "../../butler/src/protocol.ts";

const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(CLI_DIR, "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));

// Same containment rules as serve-verb.test.ts: every fixture injects configDir, stateDir,
// heldRoot, keysRoot, staticDir so nothing touches the developer's real XDG homes.
//
// syncRoot BELONGS IN THAT LIST and was missing (2026-09-21). Without it `cmdServe` subscribed to
// the DEVELOPER'S OWN sync bindings, so results depended on whose machine ran the suite — gate 4b
// failed only for a developer who happened to have a relay that was down. A test that reads live
// personal state is not isolated even while it passes.
interface Sandbox extends ServeVerbOpts { readonly configDir: string; readonly stateDir: string; readonly lines: string[]; }
const sandbox = (): Sandbox => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "stable-port-")));
  const lines: string[] = [];
  return {
    configDir: join(base, "config"), stateDir: join(base, "state"), staticDir: join(base, "static"),
    heldRoot: join(base, "held"), keysRoot: join(base, "keys"), syncRoot: join(base, "sync"),
    noBrowser: true,
    lines, log: (line: string) => { lines.push(line); },
  };
};
const withRoot = (opts: Sandbox): void => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "stable-root-")));
  const dir = join(root, "r.zettel");
  mkdirSync(join(dir, "txns"), { recursive: true });
  writeFileSync(join(dir, "base.json"), JSON.stringify({ blocks: [] }));
  assert.equal(addRoot(root, opts).kind, "added");
};
// The gate is ABOUT the port, so it may not use 0 — probe a free one. The bind-close-reuse race
// is real and accepted: the window is microseconds and the assertion below is origin EQUALITY
// across restarts, which a lost race fails loudly, not silently.
const probePort = (): Promise<number> => new Promise((resolve, reject) => {
  const s = createServer();
  s.once("error", reject);
  s.listen(0, "127.0.0.1", () => {
    const port = (s.address() as AddressInfo).port;
    s.close(() => resolve(port));
  });
});

test("gate 1: the port is stable across restarts, and the discovery note agrees, both times", async () => {
  const opts = sandbox();
  withRoot(opts);
  const port = await probePort();
  mkdirSync(opts.configDir, { recursive: true });
  writeFileSync(serveConfigPath(opts), JSON.stringify({ port }));

  const first = await cmdServe(opts);
  const firstOrigin = first.origin;
  assert.equal(firstOrigin, `http://127.0.0.1:${port}`);
  assert.equal(readServer(opts)?.port, port, "the note says what the server GOT");
  await first.stop();

  const second = await cmdServe(opts);
  assert.equal(second.origin, firstOrigin, "same origin after a restart — the motivating claim");
  assert.equal(readServer(opts)?.port, port);
  await second.stop();
});

test("gate 1a: opts.port overrides serve.json, and 0 still means the OS picks", async () => {
  const opts = sandbox();
  withRoot(opts);
  mkdirSync(opts.configDir, { recursive: true });
  writeFileSync(serveConfigPath(opts), JSON.stringify({ port: 1 })); // would refuse to bind; the override must win
  const handle = await cmdServe({ ...opts, port: 0 });
  assert.notEqual(new URL(handle.origin).port, "1");
  await handle.stop();
});

test("gate 6: a malformed serve.json refuses at boot, naming the file, starting nothing", async () => {
  const opts = sandbox();
  withRoot(opts);
  mkdirSync(opts.configDir, { recursive: true });
  writeFileSync(serveConfigPath(opts), "{broken");
  await assert.rejects(cmdServe(opts), (err: Error) => {
    assert.match(err.message, /serve\.json/u);
    assert.ok(err.message.includes(serveConfigPath(opts)));
    assert.match(err.message, /Nothing was started\./u);
    assert.doesNotMatch(err.message, /^zettel: /u, "index.ts adds the prefix; two is a stutter");
    return true;
  });
  assert.equal(readServer(opts), null, "no note was written");
});

test("gates 2+3: a second serve on the same port adopts — receipt, browser, no second server, note untouched", async () => {
  const opts = sandbox();
  withRoot(opts);
  const port = await probePort();
  const first = await cmdServe({ ...opts, port });
  try {
    const noteBefore = readFileSync(discoveryPath(opts), "utf8");
    const opened: string[] = [];
    // HERMETIC, not just sandboxed dirs: without `env: {}` this reads the developer's REAL
    // ZETTEL_NO_BROWSER (house pattern, serve-verb.test.ts:305-307). `log` is not overridden here
    // -- `opts.log` (from `sandbox()`) already routes into `opts.lines`, the spread above.
    const second = await cmdServe({
      ...opts, port, env: {},
      noBrowser: false, openBrowser: (url: string) => { opened.push(url); },
    });
    // Gate 2: the receipt, and nothing started.
    const said = opts.lines.join("\n");
    // Only "." is a regex metacharacter in an origin like "http://127.0.0.1:PORT" -- ":" and "/"
    // need no escaping, and escaping them under the "u" flag is an invalid identity escape.
    assert.match(said, new RegExp(`a zettel server is already running at ${first.origin.replace(/\./gu, "\\$&")} \\(pid ${process.pid}\\), serving 1 document\\.`, "u"));
    assert.equal(second.adopted, true);
    assert.equal(second.origin, first.origin);
    assert.equal(readFileSync(discoveryPath(opts), "utf8"), noteBefore, "the note is byte-identical — same pid, same epoch");
    // Gate 3: the browser opened on the LIVE host's shelf, exactly once.
    assert.deepEqual(opened, [`${first.origin}/`]);
    // The adopted handle is inert: stopping it must not stop the real host.
    await second.stop();
    const res = await fetch(`${first.origin}/.well-known/zettel`);
    assert.equal(res.status, 200, "the live host survived the adopted handle's stop()");
    await res.body?.cancel();
  } finally { await first.stop(); }
});

test("gate 2 (healing): a wiped note is restored from the completed handshake — pid and epoch are the live host's own", async () => {
  const opts = sandbox();
  withRoot(opts);
  const port = await probePort();
  const first = await cmdServe({ ...opts, port });
  try {
    unlinkSync(discoveryPath(opts));
    const second = await cmdServe({ ...opts, port, noBrowser: true });
    assert.equal(second.adopted, true);
    const healed = readServer(opts);
    assert.equal(healed?.pid, first.record.pid);
    assert.equal(healed?.epoch, first.record.epoch, "healed with the LIVE host's epoch, so ITS releaseServer still matches");
    assert.equal(healed?.port, port);
    assert.equal(healed?.startedAt, first.record.startedAt, "startedAt from the handshake, not invented");
  } finally { await first.stop(); }
});

test("gate 2 (claim-taken arm): a live host on ANOTHER port is adopted too, and the receipt names the drift", async () => {
  const opts = sandbox();
  withRoot(opts);
  const first = await cmdServe({ ...opts, port: 0 }); // ephemeral live host, note claimed
  try {
    const other = await probePort();
    const second = await cmdServe({ ...opts, port: other, noBrowser: true });
    assert.equal(second.adopted, true);
    assert.equal(second.origin, first.origin, "the live host wins; nothing was killed");
    const said = opts.lines.join("\n");
    assert.match(said, new RegExp(`it is serving on port ${new URL(first.origin).port}, not the configured ${other}`, "u"));
  } finally { await first.stop(); }
});

test("gate 4b: the healthy heartbeat tick is a genuine no-op — exit-0 path, no browser, note byte-identical, receipt only", async () => {
  const opts = sandbox();
  withRoot(opts);
  const port = await probePort();
  const first = await cmdServe({ ...opts, port });
  try {
    const noteBefore = readFileSync(discoveryPath(opts), "utf8");
    const opened: string[] = [];
    const tickLines: string[] = [];
    // The unit's exact posture: same port, --no-browser (spec § 6 ProgramArguments).
    const tick = await cmdServe({ ...opts, port, noBrowser: true, log: (l: string) => tickLines.push(l), openBrowser: (u: string) => opened.push(u) });
    assert.equal(tick.adopted, true);
    assert.deepEqual(opened, []);
    assert.equal(readFileSync(discoveryPath(opts), "utf8"), noteBefore);
    assert.ok(tickLines.length <= 2, `the receipt and the browser line, nothing more — got:\n${tickLines.join("\n")}`);
    await tick.whenStopped; // already resolved — an adopted handle holds nothing open
  } finally { await first.stop(); }
});

test("a NON-zettel squatter on the port refuses, naming port, chooser, and both doors out", async () => {
  const opts = sandbox();
  withRoot(opts);
  // A raw TCP listener that is not a zettel server.
  const squatter = createServer();
  // TRACKED AND DESTROYED, not left to close on their own. `handshake`'s fetch connects, then
  // times out at 2s and aborts -- but the squatter never speaks HTTP, so the socket undici opened
  // is left idle rather than torn down, and `server.close()`'s callback does not fire until every
  // connection is gone. Without this, the idle socket lingers for undici's OWN keep-alive timeout
  // (~4s) before self-closing, and this test was OBSERVED to get cancelled by the runner while
  // still waiting on that -- a fixture problem, not a `cmdServe` one: a raw `net.Server`, unlike
  // `http.Server`, has no built-in `closeAllConnections`.
  const sockets = new Set<import("node:net").Socket>();
  squatter.on("connection", (s) => { sockets.add(s); s.on("close", () => sockets.delete(s)); });
  const port = await new Promise<number>((resolve) => squatter.listen(0, "127.0.0.1", () => resolve((squatter.address() as AddressInfo).port)));
  try {
    await assert.rejects(cmdServe({ ...opts, port }), (err: Error) => {
      assert.match(err.message, new RegExp(`port ${port} \\(--port\\) is in use by something that is not a zettel server`, "u"));
      assert.match(err.message, /Nothing was started\./u);
      assert.ok(err.message.includes(serveConfigPath(opts)), "names the durable remedy");
      assert.match(err.message, /--port 0/u, "names the one-off remedy");
      return true;
    });
  } finally {
    for (const s of sockets) s.destroy();
    await new Promise((r) => squatter.close(r));
  }
});

test("a version-mismatched zettel host on the configured port refuses with the handshake's own mismatch message, never 'not a zettel server'", async () => {
  // CONTROLLER RULING (amends spec §3 Path B, 2026-08-30): a peer that answers the well-known
  // route with a DIFFERENT protocol integer is still a zettel server -- the three handshake
  // failures (unreachable, not-a-zettel-server, version-mismatch) must stay apart on this arm
  // exactly as they do everywhere else `handshake()` is consulted.
  const opts = sandbox();
  withRoot(opts);
  const theirs = PROTOCOL_VERSION + 1;
  const stranger = createHttpServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ protocol: theirs, pid: 999999 }));
  });
  const port = await new Promise<number>((resolve) => stranger.listen(0, "127.0.0.1", () => resolve((stranger.address() as AddressInfo).port)));
  try {
    await assert.rejects(cmdServe({ ...opts, port }), (err: Error) => {
      assert.match(err.message, new RegExp(`protocol ${theirs};`, "u"), `must name the peer's protocol, got: ${err.message}`);
      assert.match(err.message, new RegExp(`speaks ${PROTOCOL_VERSION}\\.`, "u"), `must name this install's protocol, got: ${err.message}`);
      assert.doesNotMatch(err.message, /not a zettel server/u, `a version-mismatched HOST answered the handshake -- it IS a zettel server, got: ${err.message}`);
      assert.match(err.message, /Nothing was started\./u);
      return true;
    });
  } finally { await new Promise((r) => stranger.close(r)); }
});

test("adoption aborts the SSE retry loop of every sync binding it opened, not just the closed listener", async () => {
  // FINDING 1 (review round): `for (const c of sseAborts) c.abort()` had no gate -- every OTHER
  // fixture has zero sync bindings, so deleting it left the suite green. A binding whose relay
  // nothing answers makes `subscribeSse`'s loop observable: its fetch throws (connection
  // refused), the catch logs "... dropped (...); retrying", and it re-arms a RETRY_MS (2000ms)
  // timer -- unless aborted, in which case `if (controller.signal.aborted) return;` suppresses
  // the log and the `while` loop's own condition ends it, for good, at whatever point the abort
  // actually lands (no race: the check happens at settle-time, not at abort-time).
  const opts = sandbox();
  withRoot(opts);
  const syncRoot = mkdtempSync(join(tmpdir(), "adopt-sync-"));
  const port = await probePort();
  const first = await cmdServe({ ...opts, port, syncRoot });
  try {
    const deadPort = await probePort(); // bound-then-freed: nothing answers here
    const binding: SyncBinding = {
      recordId: "adoption-sse-gate", relay: `http://127.0.0.1:${deadPort}`, dir: syncRoot,
      collisions: [], pendingInvites: [],
    };
    // Saved AFTER `first` boots, so `first`'s own boot-time `listBindings` scan never sees it --
    // only the ADOPTING second `cmdServe` (which re-scans `syncRoot` at its own boot) does.
    saveBinding(syncRoot, binding);

    const tickLines: string[] = [];
    const second = await cmdServe({ ...opts, port, syncRoot, noBrowser: true, log: (l: string) => tickLines.push(l) });
    assert.equal(second.adopted, true);

    const RETRY_MS = 2000; // subscribeSse's own constant (serve-verb.ts) -- mirrored, not imported
    const before = tickLines.length;
    await new Promise((r) => setTimeout(r, RETRY_MS + 500));
    const after = tickLines.slice(before);
    assert.ok(
      after.every((l) => !l.includes("retrying")),
      "adoption must abort the SSE retry loop it opened for this binding -- a live loop re-arms " +
      `and keeps logging past adoption. New lines:\n${after.join("\n")}`,
    );
  } finally { await first.stop(); }
});

test("gate: the exit-0 adoption path is real end to end — a spawned CLI process exits 0 in budget, printing the receipt and the --no-browser line", async () => {
  // FINDING 2 (controller ruling, extends the brief): exit 0 is the launchd contract, and no
  // gate anywhere observed a REAL exit code -- every other gate reads `.adopted` off an
  // in-process handle. This spawns the actual CLI entry point against a live in-process host on
  // the SAME serve.json-configured port, the unit's own posture (spec §6 ProgramArguments: same
  // port, `--no-browser`).
  const base = realpathSync(mkdtempSync(join(tmpdir(), "adopt-exit0-")));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    XDG_CONFIG_HOME: join(base, "config"),
    XDG_STATE_HOME: join(base, "state"),
    XDG_DATA_HOME: join(base, "data"),
  };
  const configDir = defaultConfigDir(env);
  const stateDir = defaultStateDir(env);
  const heldRoot = defaultHeldRoot(env);
  const keysRoot = defaultKeysRoot(env);

  const root = realpathSync(mkdtempSync(join(tmpdir(), "adopt-exit0-root-")));
  const dir = join(root, "r.zettel");
  mkdirSync(join(dir, "txns"), { recursive: true });
  writeFileSync(join(dir, "base.json"), JSON.stringify({ blocks: [] }));
  assert.equal(addRoot(root, { configDir }).kind, "added");

  const port = await probePort();
  mkdirSync(configDir, { recursive: true });
  writeFileSync(serveConfigPath({ configDir }), JSON.stringify({ port }));

  // `staticDir` is injected for the IN-PROCESS host only, skipping the newsprint build it would
  // otherwise trigger -- the spawned child below has no such flag and builds its own, exactly
  // like a real invocation.
  const first = await cmdServe({
    configDir, stateDir, heldRoot, keysRoot, port, noBrowser: true, env: {},
    staticDir: join(base, "static"), log: () => {},
  });
  try {
    const BUDGET_MS = 30_000;
    const started = Date.now();
    const child = spawn("node", ["--import", TSX_LOADER, CLI_ENTRY, "serve", "--no-browser"], {
      env, stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    child.stdout?.on("data", (d: Buffer) => { out += String(d); });
    child.stderr?.on("data", (d: Buffer) => { out += String(d); });
    const code = await new Promise<number | null>((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        reject(new Error(`the heartbeat's exit-0 path did not exit within its ${BUDGET_MS}ms budget. Output so far:\n${out}`));
      }, BUDGET_MS);
      child.on("exit", (c) => { clearTimeout(timer); resolve(c); });
    });
    const elapsed = Date.now() - started;
    assert.ok(elapsed < BUDGET_MS, `exited at ${elapsed}ms, inside the ${BUDGET_MS}ms budget -- not merely killed at the deadline`);
    // THE LAUNCHD CONTRACT ITSELF -- a real subprocess, a real exit code, not an in-process
    // handle's `.adopted` field standing in for it.
    assert.equal(
      code, 0,
      `the launchd heartbeat's KeepAlive:{SuccessfulExit:false} depends on this exit code; got ${code}. Output:\n${out}`,
    );
    assert.match(out, /a zettel server is already running at/u, `must print the adoption receipt, got:\n${out}`);
    assert.match(out, /not opened \(--no-browser\)/u, `must print the --no-browser line, got:\n${out}`);
  } finally {
    await first.stop();
  }
});

test("gate 4a: a heartbeat tick where the host DIED starts a fresh one — dead note and all", async () => {
  const opts = sandbox();
  withRoot(opts);
  const port = await probePort();
  const first = await cmdServe({ ...opts, port });
  await first.stop(); // the port is free and the note is released — "the adopted host died"
  // A tick with the unit's exact posture (same argv semantics: configured port, no browser)
  // must produce a live server again, not an adoption of a ghost.
  const tick = await cmdServe({ ...opts, port, noBrowser: true });
  assert.equal(tick.adopted, false, "nothing to adopt: this tick IS the recovery");
  assert.equal(tick.origin, `http://127.0.0.1:${port}`);
  // Stale-note variant: the host died WITHOUT releasing (a real crash leaves the note).
  const staleNote = { ...tick.record, pid: 99999999, epoch: "gone" };
  await tick.stop();
  replaceServer(staleNote, opts);
  const tick2 = await cmdServe({ ...opts, port, noBrowser: true });
  assert.equal(tick2.adopted, false, "a note pointing at nothing alive is taken over, not adopted");
  assert.equal(readServer(opts)?.epoch, tick2.record.epoch);
  await tick2.stop();
});

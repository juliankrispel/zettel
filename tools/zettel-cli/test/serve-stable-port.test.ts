import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cmdServe, type ServeVerbOpts } from "../src/serve-verb.ts";
import { discoveryPath, readServer } from "../src/discovery.ts";
import { addRoot } from "../src/roots.ts";
import { serveConfigPath } from "../src/serve-config.ts";

// Same containment rules as serve-verb.test.ts: every fixture injects configDir, stateDir,
// heldRoot, keysRoot, staticDir so nothing touches the developer's real XDG homes.
interface Sandbox extends ServeVerbOpts { readonly configDir: string; readonly stateDir: string; readonly lines: string[]; }
const sandbox = (): Sandbox => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "stable-port-")));
  const lines: string[] = [];
  return {
    configDir: join(base, "config"), stateDir: join(base, "state"), staticDir: join(base, "static"),
    heldRoot: join(base, "held"), keysRoot: join(base, "keys"), noBrowser: true,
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
    const second = await cmdServe({
      ...opts, port, log: (l: string) => { opts.lines.push(l); },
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
      assert.match(err.message, new RegExp(`port ${port} is in use by something that is not a zettel server`, "u"));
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

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cmdServe, type ServeVerbOpts } from "../src/serve-verb.ts";
import { readServer } from "../src/discovery.ts";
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

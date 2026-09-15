import { test, after, type TestContext } from "node:test";
import assert from "node:assert/strict";
import fs, { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { createServer, Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cmdServe, type ServeVerbOpts } from "../src/serve-verb.ts";
import { discoveryPath, readServer, replaceServer, type ServerRecord } from "../src/discovery.ts";
import { addRoot, rootsPath } from "../src/roots.ts";
import { PROTOCOL_VERSION } from "../../butler/src/protocol.ts";
import { defaultKeysRoot } from "../src/keystore.ts";
import { custodyHandlers } from "../src/custody.ts";
import { readDir, writeTxn } from "../src/doc-io.ts";
import { recordIdOf } from "@zettel/collaboration";
import { saveBinding } from "../src/sync-state.ts";

// `zettel serve` -- the one way a server starts.
//
// Every test here injects BOTH a config dir (where roots live) and a state dir (where the
// discovery file lives), so nothing in this file can read or write the developer's real
// ~/.config/zettel or ~/.local/state/zettel. Realpathed on the way in: macOS `mkdtemp` hands back
// /var/... for /private/var/..., `shelfFor` realpaths what it scans, and the banner assertions
// compare strings.
//
// Every fixture ALSO injects `keysRoot` (see `sandbox()` below): cmdServe now resolves a default
// keystore whenever a caller injects none (Kasten Ruling 1 -- signed-by-default lands via
// cmdServe), and that default is the developer's real `~/.local/share/zettel/keys`. The
// snapshot/`after` pair right below is the proof that held, not merely intended: every fixture
// really did pin its own sandbox, because the real default is byte-for-byte what it was before
// this file ran a single test.
const REAL_KEYS_ROOT = defaultKeysRoot(process.env);
const realKeysSnapshot = (): readonly string[] | null =>
  existsSync(REAL_KEYS_ROOT) ? [...readdirSync(REAL_KEYS_ROOT)].sort() : null;
const beforeSuite = realKeysSnapshot();
after(() => {
  assert.deepEqual(
    realKeysSnapshot(), beforeSuite,
    "this suite must never create or grow the developer's real ~/.local/share/zettel/keys",
  );
});

interface Sandbox extends ServeVerbOpts {
  readonly configDir: string;
  readonly stateDir: string;
  readonly staticDir: string;
  readonly lines: string[];
  readonly log: (line: string) => void;
  readonly noBrowser: boolean;
}

const sandbox = (): Sandbox => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "serve-verb-")));
  const lines: string[] = [];
  return {
    configDir: join(base, "config"),
    stateDir: join(base, "state"),
    // Not newsprint's real chrome: what is under test is the verb, and an empty directory keeps
    // the fixture from depending on a built surface.
    staticDir: join(base, "static"),
    // cmdServe mkdirs this unconditionally at startup (spec §3, production behaviour): every
    // fixture that does not deliberately test heldRoot must still keep it OUT of the developer's
    // real $XDG_DATA_HOME/zettel/held.
    heldRoot: join(base, "held"),
    // Same reason, same shape, for the keystore (spec §5): cmdServe now resolves a default
    // keysRoot whenever one is not injected (Kasten Ruling 1 — signed-by-default lands via
    // cmdServe), so every fixture here must keep it OUT of the developer's real
    // $XDG_DATA_HOME/zettel/keys too.
    keysRoot: join(base, "keys"),
    noBrowser: true,
    // Port 0 ALWAYS in tests: node runs test files concurrently, and an unpinned fixture would
    // claim the real default (9388) — colliding with sibling suites and with any live host on
    // the developer's machine (and, worse, ADOPTING one — Task 4). See the plan's global rule.
    port: 0,
    lines,
    log: (line: string) => { lines.push(line); },
  };
};

/** A folder holding `names` as real records, added as a root of `opts`. */
const rootWith = (opts: Sandbox, ...names: readonly string[]): string => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "serve-root-")));
  for (const name of names) {
    const dir = join(root, `${name}.zettel`);
    mkdirSync(join(dir, "txns"), { recursive: true });
    writeFileSync(join(dir, "base.json"), JSON.stringify({ blocks: [] }));
  }
  assert.equal(addRoot(root, opts).kind, "added");
  return root;
};

/** A port nothing is listening on: bound to learn a free number, then given straight back. */
const deadPort = async (): Promise<number> => {
  const s = createServer(() => {});
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));
  const { port } = s.address() as AddressInfo;
  await new Promise<void>((r) => s.close(() => r()));
  return port;
};

/**
 * How many HTTP servers this process still has BOUND. "We left no socket behind" is a countable
 * claim, and this is the counter.
 *
 * NOT `process.getActiveResourcesInfo()`, which is the documented API and the wrong instrument:
 * measured, it still reports a `TCPServerWrap` for a server whose `close()` has already completed,
 * so a refusal that leaked a listener and one that cleaned up read identically -- the assertion
 * below passed under the very mutation it exists to catch. `_getActiveHandles()` hands back the
 * objects, and `listening` is a public property that flips the moment a server stops, so the count
 * means what the assertion says it means.
 */
const boundServers = (): number =>
  (process as unknown as { _getActiveHandles: () => readonly unknown[] })._getActiveHandles()
    .filter((h): h is Server => h instanceof Server && h.listening).length;

/**
 * The origin, replaced by a word.
 *
 * Load-bearing, not tidy: `http://127.0.0.1:51713` contains a `1`, a `2`, a `7` and a `0`, so an
 * assertion that a refusal "names pid 4242" or "names port 51713" can be satisfied by the ADDRESS
 * rather than by the thing under test. That exact mistake -- a message asserted to name "version 1"
 * being satisfied by the 1 in 127.0.0.1 -- has already been made in this codebase. Substitute the
 * origin out, then match numbers on word boundaries.
 */
const withoutOrigin = (message: string, origin: string): string => message.split(origin).join("<origin>");

test("serving with no roots configured refuses, and names 'zettel roots add' as the way out", async () => {
  // A REFUSAL WITH NO DOOR IS A WALL. The failure here is not an error so much as an unfinished
  // setup, so the refusal has to carry the one command that finishes it.
  const opts = sandbox();
  await assert.rejects(
    () => cmdServe(opts),
    (err: Error) => {
      assert.match(err.message, /no folders are configured/, `the reason must be the missing roots, got: ${err.message}`);
      assert.match(err.message, /zettel roots add/, `the refusal must name the remedy, got: ${err.message}`);
      return true;
    },
  );
  assert.equal(existsSync(discoveryPath(opts)), false, "a refusal must not leave a discovery file behind");
  assert.equal(opts.lines.length, 0, "nothing was served, so nothing may be announced");
});

test("serve binds an ephemeral loopback port, and the note carries the BOUND port, never the 0 it asked for", async (t: TestContext) => {
  // `listen(0)` means "you choose". The requested port is 0 and the useful one exists only in
  // `address()`; a discovery file carrying the 0 would publish an address nobody can connect to.
  const opts = sandbox();
  rootWith(opts, "margin");
  const handle = await cmdServe(opts);
  t.after(() => handle.stop());

  assert.notEqual(handle.record.port, 0, "port 0 is a request, not an address");
  assert.ok(handle.record.port > 1024, `an ephemeral port, got ${handle.record.port}`);
  assert.equal(handle.origin, `http://127.0.0.1:${handle.record.port}`, "loopback and nothing else");

  const noted = readServer(opts);
  assert.ok(noted, "serve must write a discovery file");
  assert.equal(noted!.port, handle.record.port, "the note must carry the port that was actually bound");
  assert.equal(noted!.pid, process.pid);
  assert.equal(noted!.protocol, PROTOCOL_VERSION);

  const res = await fetch(`${handle.origin}/`);
  assert.equal(res.status, 200, "and something is really listening at the address it published");
  assert.deepEqual(((await res.json()) as Array<{ name: string }>).map((d) => d.name), ["margin"]);
});

test("the running server reports the SAME epoch the discovery file carries", async (t: TestContext) => {
  // ONE EPOCH, TWO READERS. The file's copy is what a client checks a park against; the server's
  // copy is what the park was minted in. Two definitions is exactly the drift the handshake exists
  // to catch, and it would be silent -- every resume would cold-start and nothing would say why.
  const opts = sandbox();
  rootWith(opts, "margin");
  const handle = await cmdServe(opts);
  t.after(() => handle.stop());

  const noted = readServer(opts);
  assert.ok(noted, "serve must write a discovery file");
  assert.equal(noted!.epoch, handle.record.epoch, "the note carries the epoch the verb minted");
  assert.match(noted!.epoch, /^[0-9a-f-]{36}$/, "a fresh uuid, not a derived or empty string");

  const facts = (await (await fetch(`${handle.origin}/.well-known/zettel`)).json()) as { epoch: string };
  assert.equal(facts.epoch, noted!.epoch, "the SERVER's epoch and the FILE's epoch must be one value");
});

test("the live host reports its build and start time at /.well-known/zettel", async (t: TestContext) => {
  const opts = sandbox();
  rootWith(opts, "r");
  const handle = await cmdServe(opts);
  t.after(() => handle.stop());
  const res = await fetch(`${handle.origin}/.well-known/zettel`);
  const body = await res.json() as { build?: unknown; startedAt?: unknown };
  assert.equal(typeof body.build, "string");
  assert.equal(body.startedAt, handle.record.startedAt, "one start, one timestamp — the note and the handshake agree");
});

test("a second serve on the same note adopts the live host, names it in the receipt, and leaves no socket behind", async (t: TestContext) => {
  const opts = sandbox();
  rootWith(opts, "margin");
  const first = await cmdServe(opts);
  t.after(() => first.stop());

  const before = boundServers();
  const second = await cmdServe(opts);
  assert.equal(second.adopted, true, "a live host on the claimed note is adopted, not refused");
  assert.equal(second.origin, first.origin, "the live host wins; nothing second was started");

  const said = opts.lines.join("\n");
  assert.ok(said.includes(first.origin), `the receipt must name where the running server is, got: ${said}`);
  const scrubbed = withoutOrigin(said, first.origin);
  assert.match(scrubbed, /already running/, `the receipt must say one is already up, got: ${scrubbed}`);
  assert.match(
    scrubbed, new RegExp(String.raw`\bpid ${process.pid}\b`),
    `the receipt must name the process, got: ${scrubbed}`,
  );
  // A HEALTHY SERVER IS STOPPED OVER HTTP, NEVER SIGNALLED. This branch fires only when the
  // handshake SUCCEEDED -- the comment beside the adoption arm in serve-verb.ts already promises
  // the pid is never killed. Suggesting `kill` here would contradict the one rule the whole
  // discovery design is built on.
  assert.doesNotMatch(scrubbed, /\bkill\b/, `a live server must not be killed by suggestion, got: ${scrubbed}`);

  assert.equal(boundServers(), before, "the adopted serve closed its own listener and left no second one behind");
  assert.deepEqual(readServer(opts), first.record, "the standing note must survive adoption untouched");

  // The adopted handle is inert: stopping it must not stop the real host.
  await second.stop();
  const res = await fetch(`${first.origin}/.well-known/zettel`);
  assert.equal(res.status, 200, "the live host survived the adopted handle's stop()");
  await res.body?.cancel();
});

test("a serve whose standing note points at nothing alive takes it over, and never signals the pid it found", async (t: TestContext) => {
  // THE FILE IS A HINT, NEVER A TRUTH: a failed handshake rewrites the note, and it NEVER kills
  // the pid. That number may have been recycled into somebody's editor an hour ago -- a process
  // signals only what it spawned.
  const opts = sandbox();
  const root = rootWith(opts, "margin");
  const dead = await deadPort();
  mkdirSync(opts.stateDir, { recursive: true });
  writeFileSync(discoveryPath(opts), JSON.stringify({
    protocol: PROTOCOL_VERSION, port: dead, pid: 424242, epoch: "a-dead-servers-memory",
    roots: [root], startedAt: "2026-08-13T10:00:00.000Z",
  }));

  const signalled: Array<{ pid: number; signal: unknown }> = [];
  const realKill = process.kill.bind(process);
  process.kill = ((pid: number, signal?: unknown) => {
    signalled.push({ pid, signal });
    return true;
  }) as typeof process.kill;
  t.after(() => { process.kill = realKill; });

  const handle = await cmdServe(opts);
  t.after(() => handle.stop());

  assert.deepEqual(signalled, [], "a failed handshake rewrites the note; it must not signal the pid in it");
  const noted = readServer(opts);
  assert.ok(noted, "the stale note must have been replaced, not left standing");
  assert.equal(noted!.epoch, handle.record.epoch, "the note is now OURS");
  assert.equal(noted!.port, handle.record.port);
  assert.notEqual(noted!.port, dead, "and no longer points at the port nothing answered on");
  assert.equal((await fetch(`${handle.origin}/.well-known/zettel`)).status, 200, "and we really are serving");
});

test("a serve that loses the claim to an UNREADABLE note takes it over too — there is no address to ask", async (t: TestContext) => {
  // A corrupt file is not a third case. There is nothing to handshake, which is the same answer as
  // handshaking and getting nothing: the note is wrong, and correcting it is all we may do.
  const opts = sandbox();
  rootWith(opts, "margin");
  mkdirSync(opts.stateDir, { recursive: true });
  writeFileSync(discoveryPath(opts), "{ half a record");

  const handle = await cmdServe(opts);
  t.after(() => handle.stop());

  const noted = readServer(opts);
  assert.ok(noted, "the unreadable note must have been replaced with a readable one");
  assert.equal(noted!.epoch, handle.record.epoch);
});

test("the startup receipt is compact, names the version and shelf, and counts documents", async (t: TestContext) => {
  // Startup is the at-a-glance receipt. The document-by-document inventory belongs to
  // `serve --status`; repeating it here made a shelf with many records bury the useful facts.
  const full = sandbox();
  const root = rootWith(full, "margin", "roadmap");
  const served = await cmdServe(full);
  t.after(() => served.stop());
  const banner = full.lines.join("\n");
  assert.match(banner, /zettel \d+\.\d+\.\d+ \([^)]+\)/, `the receipt must identify the running build, got:\n${banner}`);
  assert.ok(banner.includes(`${served.origin}/`), `the receipt must link the browser shelf, got:\n${banner}`);
  assert.match(banner, /documents\s+2\b/, `the receipt must summarize the shelf, got:\n${banner}`);
  assert.doesNotMatch(banner, /\b(?:margin|roadmap)\b/, `individual documents belong to serve --status, got:\n${banner}`);
  assert.ok(!banner.includes(root), `record paths belong to serve --status, got:\n${banner}`);
  assert.match(banner, /serve --status/, `the receipt must name where the inventory moved, got:\n${banner}`);
  assert.match(banner, /Ctrl-C/, `the banner must say how to stop it, got:\n${banner}`);

  const bare = sandbox();
  rootWith(bare); // a root, no documents
  const empty = await cmdServe(bare);
  t.after(() => empty.stop());
  assert.match(
    bare.lines.join("\n"), /documents\s+0\b/,
    `an empty shelf must be stated, not shown as a blank, got:\n${bare.lines.join("\n")}`,
  );
});

test("an explicit serve opens the Newsprint shelf, while --no-browser is visible and suppresses it", async (t: TestContext) => {
  const opened: string[] = [];
  const explicit = {
    ...sandbox(),
    noBrowser: false,
    env: {},
    openBrowser: (url: string) => { opened.push(url); },
  };
  rootWith(explicit, "margin");
  const handle = await cmdServe(explicit);
  t.after(() => handle.stop());
  assert.deepEqual(opened, [`${handle.origin}/`], "serve opens the shelf, not an arbitrary document");
  assert.match(explicit.lines.join("\n"), /newsprint\s+opening in your browser/);

  const mistakenlyOpened: string[] = [];
  const suppressed = {
    ...sandbox(),
    openBrowser: (url: string) => { mistakenlyOpened.push(url); },
  };
  rootWith(suppressed, "margin");
  const quiet = await cmdServe(suppressed);
  t.after(() => quiet.stop());
  assert.deepEqual(mistakenlyOpened, [], "--no-browser must be sufficient for automation");
  assert.match(suppressed.lines.join("\n"), /newsprint\s+not opened \(--no-browser\)/);

  const envOpened: string[] = [];
  const envSuppressed = {
    ...sandbox(),
    noBrowser: false,
    env: { ZETTEL_NO_BROWSER: "1" },
    openBrowser: (url: string) => { envOpened.push(url); },
  };
  rootWith(envSuppressed, "margin");
  const envQuiet = await cmdServe(envSuppressed);
  t.after(() => envQuiet.stop());
  assert.deepEqual(envOpened, [], "ZETTEL_NO_BROWSER must suppress the same automatic shelf tab");
});

test("the interactive receipt uses ANSI color, while injected logs stay plain by default", async (t: TestContext) => {
  const colored = { ...sandbox(), color: true };
  rootWith(colored, "margin");
  const handle = await cmdServe(colored);
  t.after(() => handle.stop());
  assert.match(colored.lines.join("\n"), /\u001b\[/u, "an interactive receipt should carry terminal styling");

  const plain = sandbox();
  rootWith(plain, "margin");
  const quiet = await cmdServe(plain);
  t.after(() => quiet.stop());
  assert.doesNotMatch(plain.lines.join("\n"), /\u001b\[/u, "redirected output stays script-friendly");
});

test("stopping takes OUR note with it, and leaves a note that has since become somebody else's", async () => {
  // Two halves of one property, and the second is the one with teeth: `releaseServer` compares pid
  // AND epoch, so a `stop` that simply unlinked would delete a SUCCESSOR's claim -- leaving a live
  // server nobody can find and a clean-looking state dir that invites a third.
  const opts = sandbox();
  rootWith(opts, "margin");
  const mine = await cmdServe(opts);
  assert.ok(readServer(opts), "a running server has a note");
  await mine.stop();
  assert.equal(existsSync(discoveryPath(opts)), false, "stopping must take the note with it");

  // Now the same again, except the name moves on while we are still up -- exactly what a stale-file
  // takeover by another server looks like from in here.
  const running = await cmdServe(opts);
  const successor: ServerRecord = {
    protocol: PROTOCOL_VERSION, port: running.record.port + 1, pid: process.pid,
    epoch: "somebody-elses-memory", roots: [...running.record.roots], startedAt: "2026-08-13T11:00:00.000Z",
  };
  replaceServer(successor, opts);
  await running.stop();
  assert.deepEqual(
    readServer(opts), successor,
    "a stopping server must never remove a note that is no longer its own — pid alone is not identity",
  );
});

test("GATE 8: an unreachable root refuses at STARTUP -- nothing is bound", async () => {
  const opts = sandbox();
  rootWith(opts, "margin");                                  // a real root, so roots.json exists
  writeFileSync(rootsPath(opts), JSON.stringify(["/no/such/root"]));
  // Captured rather than matched inline, so the SAME message can be checked twice: once for the
  // expected content, once for the defect this gate exists to catch (a doubled "zettel: " prefix).
  let message = "";
  await assert.rejects(
    () => cmdServe(opts),
    (err: Error) => {
      message = err.message;
      return /does not exist or cannot be read/u.test(message);
    },
    "tolerance is for a RUNNING server; a bad root at boot is a mistake to be told about",
  );
  // `scan()` throws a message that already begins "zettel: " for its OTHER callers. `cmdServe` is
  // called DIRECTLY here, below index.ts's top-level handler, so the doubled "zettel: zettel: "
  // a real CLI run shows cannot appear in THIS message -- only index.ts's own prefixing produces
  // the second one. What this layer can and must prove is the half that is cmdServe's to own: the
  // message it throws never carries a "zettel: " prefix of its own, matching the "NO `zettel: `
  // PREFIX" convention every other refusal in this file follows -- the same defect
  // server-address.ts records at its own `refuse`.
  assert.doesNotMatch(
    message, /^zettel:\s*/u,
    "cmdServe must never prefix its own message with 'zettel: ' -- index.ts is the only place " +
    "that adds it, and a second producer is the defect server-address.ts records",
  );
  assert.equal(boundServers(), 0, "a refusal must never leave a socket bound behind it");
});

test("GATE 8: an unreadable roots.json refuses at startup, naming the file", async () => {
  const opts = sandbox();
  mkdirSync(opts.configDir, { recursive: true });
  writeFileSync(rootsPath(opts), "[ truncated");
  await assert.rejects(
    () => cmdServe(opts),
    /roots\.json/u,
    "a typo must not become a server that quietly serves less than you asked for",
  );
});

test("zettel serve is the host: custody and MCP answer on the served origin", async () => {
  const opts = sandbox();
  rootWith(opts, "margin");
  const heldRoot = join(realpathSync(mkdtempSync(join(tmpdir(), "serve-held-"))), "held");
  const { origin, stop } = await cmdServe({ ...opts, heldRoot });
  try {
    const born = await fetch(`${origin}/.well-known/zettel/records`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "notebook", seat: "cc/serve-test" }),
    });
    assert.equal(born.status, 201, await born.text());
    const served = await fetch(`${origin}/notebook/doc`);
    assert.equal(served.status, 200, "born and immediately served");
    // `/doc` NAMES THE GRANTED SEATS of a signed record (2026-09-14): the page's `@` menu offers
    // them before they have spoken, the same union the doors link against (row 141). An unsigned
    // record has no grants and carries no field at all -- absence, never `[]`.
    const signedDoc = await served.json() as { granted?: readonly string[] };
    assert.ok(signedDoc.granted?.includes("cc/serve-test"), `the founder is granted: ${JSON.stringify(signedDoc.granted)}`);
    const unsignedDoc = await (await fetch(`${origin}/margin/doc`)).json() as { granted?: unknown };
    assert.equal(unsignedDoc.granted, undefined, "an unsigned record names no grants");

    const init = await fetch(`${origin}/.well-known/zettel/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
    });
    const facts = (await init.json()) as { result: { serverInfo: { name: string } } };
    assert.equal(facts.result.serverInfo.name, "colophon");
  } finally { await stop(); }
});

test("record lists reuse unchanged transaction reads and refresh nested landings and sync bindings", async (t) => {
  const opts = sandbox();
  const root = rootWith(opts, "notebook");
  const dir = join(root, "notebook.zettel");
  const syncRoot = join(opts.stateDir, "sync");
  const { origin, stop } = await cmdServe({ ...opts, syncRoot });
  const list = async () => {
    const response = await fetch(`${origin}/.well-known/zettel/records`);
    assert.equal(response.status, 200);
    return await response.json() as { signed: boolean; sync?: { relay: string } }[];
  };
  try {
    assert.equal((await list())[0]!.signed, false);
    const original = fs.readFileSync;
    let recordReads = 0;
    t.mock.method(fs, "readFileSync", (...args: Parameters<typeof original>) => {
      if (String(args[0]).startsWith(dir + "/")) recordReads++;
      return original(...args);
    });
    syncBuiltinESMExports();
    t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
    await list();
    assert.equal(recordReads, 0, "a warm listing must not reread record contents");

    const fixture = join(opts.stateDir, "fixture");
    custodyHandlers(fixture, { keysRoot: opts.keysRoot }).birth("signed", "agent/list-cache");
    const files = readDir(join(fixture, "signed.zettel")).txns;
    writeTxn(dir, files[0]!);
    assert.equal((await list())[0]!.signed, true, "a namespaced landing invalidates the unsigned reading");
    assert.ok(recordReads > 0);
    recordReads = 0;
    const binding = { recordId: recordIdOf(files)!, relay: "http://localhost:1", dir, collisions: [], pendingInvites: [] };
    saveBinding(syncRoot, binding);
    assert.equal((await list())[0]!.sync?.relay, binding.relay);
    saveBinding(syncRoot, { ...binding, relay: "http://localhost:2" });
    assert.equal((await list())[0]!.sync?.relay, "http://localhost:2", "bindings change independently of record transactions");
    assert.equal(recordReads, 0);

    // A second directory with that founding must not make the shelf endpoint fail.
    const copy = join(root, "copy.zettel");
    mkdirSync(join(copy, "txns"), { recursive: true });
    writeFileSync(join(copy, "base.json"), readDir(dir).baseJson);
    writeTxn(copy, files[0]!);
    const colliding = await list() as { sync?: { collisions: string[] } }[];
    assert.equal(colliding.length, 2);
    for (const entry of colliding) {
      assert.match(entry.sync!.collisions[0]!, /refused.*record ID/);
      assert.ok(entry.sync!.collisions[0]!.includes(dir));
      assert.ok(entry.sync!.collisions[0]!.includes(copy));
    }
  } finally { await stop(); }
});

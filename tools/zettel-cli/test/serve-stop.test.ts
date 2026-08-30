import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cmdServe, type ServeVerbOpts } from "../src/serve-verb.ts";
import { cmdServeStatus, cmdServeStop, staleBuildNag } from "../src/serve-control.ts";
import { discoveryPath, readServer } from "../src/discovery.ts";
import { addRoot, rootsPath } from "../src/roots.ts";
import { PROTOCOL_VERSION } from "../../butler/src/protocol.ts";

// `zettel serve --stop` AND `--status` -- finding a detached server, and ending it without a signal.
//
// The server outlives the shell that started it, so the two things a person needs from any other
// terminal are "where is it" and "make it stop". Both start from the discovery note and neither
// ever acts on it alone: a note is a HINT, and only a handshake makes it a fact.
//
// NOTHING IN THIS FILE, OR IN WHAT IT TESTS, SIGNALS A PID. Several tests replace `process.kill`
// with a recorder and assert it was never reached -- that is the property, not a precaution.
//
// Every test injects a config dir, a state dir AND a static dir. The first two keep the developer's
// real ~/.config/zettel and ~/.local/state/zettel out of it; the third is what keeps `cmdServe`
// from building newsprint's browser surface, which is a different property with its own file
// (serve-page.test.ts) and several seconds of esbuild.

interface Sandbox extends ServeVerbOpts {
  readonly configDir: string;
  readonly stateDir: string;
  readonly staticDir: string;
  readonly lines: string[];
  readonly log: (line: string) => void;
  readonly noBrowser: boolean;
}

const sandbox = (): Sandbox => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "serve-stop-")));
  const lines: string[] = [];
  return {
    configDir: join(base, "config"),
    stateDir: join(base, "state"),
    staticDir: join(base, "static"),
    // cmdServe mkdirs this unconditionally at startup (spec §3, production behaviour): keep it
    // OUT of the developer's real $XDG_DATA_HOME/zettel/held.
    heldRoot: join(base, "held"),
    // Same reason, for the keystore (spec §5, Kasten Ruling 1): keep it OUT of the developer's
    // real $XDG_DATA_HOME/zettel/keys.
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
  const root = realpathSync(mkdtempSync(join(tmpdir(), "serve-stop-root-")));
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
 * How many HTTP servers this process still has BOUND -- see serve-verb.test.ts for why this is
 * `_getActiveHandles()` filtered on `listening` and not `getActiveResourcesInfo()`, which reports a
 * closed server as active and so cannot tell a leak from a clean shutdown.
 */
const boundServers = (): number =>
  (process as unknown as { _getActiveHandles: () => readonly unknown[] })._getActiveHandles()
    .filter((h): h is Server => h instanceof Server && h.listening).length;

/**
 * The origin, replaced by a word.
 *
 * `http://127.0.0.1:51713` is full of digits, so "the report names pid 424242" or "names 1
 * document" can be satisfied by the ADDRESS rather than by the thing under test. That exact
 * mistake has been made in this codebase (a gate for "version 1" satisfied by the 1 in 127.0.0.1).
 * Substitute the origin out first, then match on word boundaries.
 */
const withoutOrigin = (text: string, origin: string): string => text.split(origin).join("<origin>");

/**
 * Await a promise, or FAIL rather than hang.
 *
 * `whenStopped` is the one assertion here that can hang instead of failing: a mutation that never
 * resolves it produces an empty TAP and a test run that has to be killed, which reads as
 * infrastructure trouble rather than as the gate doing its job.
 */
const settled = async (p: Promise<unknown>, ms: number, what: string): Promise<void> => {
  const timer = new Promise<"timeout">((r) => setTimeout(() => r("timeout"), ms).unref());
  assert.notEqual(await Promise.race([p.then(() => "done" as const), timer]), "timeout", what);
};

/** A recorder in place of `process.kill`, restored when the test ends. */
const watchSignals = (t: TestContext): Array<{ pid: number; signal: unknown }> => {
  const seen: Array<{ pid: number; signal: unknown }> = [];
  const real = process.kill.bind(process);
  process.kill = ((pid: number, signal?: unknown) => { seen.push({ pid, signal }); return true; }) as typeof process.kill;
  t.after(() => { process.kill = real; });
  return seen;
};

/** A note pointing at a port nothing answers on, written by nobody. */
const staleNote = async (opts: Sandbox, root: string, pid: number): Promise<number> => {
  const dead = await deadPort();
  mkdirSync(opts.stateDir, { recursive: true });
  writeFileSync(discoveryPath(opts), JSON.stringify({
    protocol: PROTOCOL_VERSION, port: dead, pid, epoch: "a-dead-servers-memory",
    roots: [root], startedAt: "2026-08-13T10:00:00.000Z",
  }));
  return dead;
};

test("a running server stops when asked over HTTP, releases its note, and leaves nothing bound", async (t: TestContext) => {
  // The whole point, in one line: no signal is sent, and the server is nevertheless gone. What
  // proves it went is not the acknowledgement -- it is the NOTE, released by the server itself,
  // which is the only correct way for a claim to disappear (pid AND epoch; see discovery.ts).
  const opts = sandbox();
  rootWith(opts, "margin");
  const before = boundServers();
  const handle = await cmdServe(opts);
  t.after(() => handle.stop());
  const signalled = watchSignals(t);
  opts.lines.length = 0; // the banner is another test's subject

  const outcome = await cmdServeStop(opts);

  assert.equal(outcome.kind, "stopped", `the server must report that it stopped, got ${JSON.stringify(outcome)}`);
  assert.deepEqual(signalled, [], "stopping must be an HTTP request, never a signal");

  const report = withoutOrigin(opts.lines.join("\n"), handle.origin);
  assert.ok(opts.lines.join("\n").includes(handle.origin), `the report must name where it stopped, got:\n${report}`);
  assert.match(report, new RegExp(String.raw`\bpid ${process.pid}\b`), `and which process, got:\n${report}`);
  assert.match(report, /\b1 document\b/, `and what it was serving, got:\n${report}`);

  assert.equal(existsSync(discoveryPath(opts)), false, "a stopped server's note must be released, not left standing");
  await settled(handle.whenStopped, 2000, "the owner must learn its server stopped — `whenStopped` never resolved");
  assert.equal(boundServers(), before, "the listener must be closed, not merely unclaimed");
});

test("stopping when nothing is running says so plainly, names `zettel serve`, and signals nothing", async (t: TestContext) => {
  const opts = sandbox();
  rootWith(opts, "margin");
  const signalled = watchSignals(t);

  const outcome = await cmdServeStop(opts);

  assert.equal(outcome.kind, "none", `nothing to stop is an outcome, not a failure, got ${JSON.stringify(outcome)}`);
  assert.deepEqual(signalled, [], "there was nothing to signal, and nothing may be signalled");
  const report = opts.lines.join("\n");
  assert.match(report, /no zettel server is running/, `the reason must be said plainly, got:\n${report}`);
  assert.match(report, /nothing to stop/, `and what did not happen, got:\n${report}`);
  assert.match(report, /`zettel serve`/, `a report with no door is a wall — name the way out, got:\n${report}`);
  assert.ok(report.includes(discoveryPath(opts)), `and where it looked, got:\n${report}`);
});

test("stopping a note nothing answers names the pid rather than killing it, and leaves the note standing", async (t: TestContext) => {
  // A failed handshake is NOT proof that nothing is there -- a version mismatch is a live server
  // this build cannot speak to. So the note survives, and the pid is handed to the person, who can
  // see their own machine. `zettel serve` is the one place entitled to rewrite a note it judged.
  const opts = sandbox();
  const root = rootWith(opts, "margin");
  const dead = await staleNote(opts, root, 424242);
  const before = readServer(opts);
  const signalled = watchSignals(t);

  const outcome = await cmdServeStop(opts);

  assert.equal(outcome.kind, "unreachable", `got ${JSON.stringify(outcome)}`);
  assert.deepEqual(signalled, [], "an unreachable server is reported, never signalled");

  const origin = `http://127.0.0.1:${dead}`;
  const report = withoutOrigin(opts.lines.join("\n"), origin);
  assert.ok(opts.lines.join("\n").includes(origin), `the report must name the address it tried, got:\n${report}`);
  assert.match(report, /\bpid 424242\b/, `and the pid, so the person can decide for themselves, got:\n${report}`);
  assert.match(report, /nothing was signalled/i, `and say out loud that it did not kill it, got:\n${report}`);
  assert.match(report, /note is left as it is/, `and that the note survives, got:\n${report}`);

  assert.deepEqual(readServer(opts), before, "the note must be untouched — removing it could strand a live server");
});

test("--status names the origin, the pid, the protocol, every document it serves, and how to stop it", async (t: TestContext) => {
  const opts = sandbox();
  rootWith(opts, "margin", "roadmap");
  const handle = await cmdServe(opts);
  t.after(() => handle.stop());
  opts.lines.length = 0;

  const outcome = await cmdServeStatus(opts);
  assert.equal(outcome.kind, "running", `got ${JSON.stringify(outcome)}`);

  const raw = opts.lines.join("\n");
  const report = withoutOrigin(raw, handle.origin);
  assert.ok(raw.includes(handle.origin), `the report must name where the server is, got:\n${report}`);
  assert.match(report, new RegExp(String.raw`\bpid ${process.pid}\b`), `and which process, got:\n${report}`);
  assert.match(report, new RegExp(String.raw`\bprotocol ${PROTOCOL_VERSION}\b`), `and what it speaks, got:\n${report}`);
  for (const name of ["margin", "roadmap"]) {
    assert.match(report, new RegExp(String.raw`\b${name}\b`), `and every document on the shelf — missing ${name}, got:\n${report}`);
  }
  assert.match(report, /zettel serve --stop/, `and how to stop it, got:\n${report}`);
});

test("--status with no server says so and names `zettel serve` as the remedy", async () => {
  // A REFUSAL WITH NO DOOR IS A WALL. "Nothing is running" is the answer to a question the person
  // asked; the next question is always "so how do I get one".
  const opts = sandbox();
  rootWith(opts, "margin");

  const outcome = await cmdServeStatus(opts);
  assert.equal(outcome.kind, "none", `got ${JSON.stringify(outcome)}`);
  const report = opts.lines.join("\n");
  assert.match(report, /no zettel server is running/, `the state must be said plainly, got:\n${report}`);
  assert.match(report, /`zettel serve`/, `and the remedy named, got:\n${report}`);
});

// THE THIRD OF THE THREE PLACES TROUBLE IS REPORTED -- and, since the front door replaced the shelf
// page (be1301a0), the ONLY one a human reads: the handshake still carries `unreachableRoots` and
// `rootsProblem` (gated in butler's live-roots.test.ts), but the front door's HTML
// (tools/butler/src/front-door.ts's `frontDoorPage`) does not render them -- it inherited the
// shelf page's palette, not its root-trouble banner, and no gate in butler/test/front-door.test.ts
// covers this. This command is the one a person reaches from a terminal, and it is the one whose
// whole job is "what is this server doing". A shelf that is short for a reason must say the reason
// HERE, or the person is left comparing a list against their memory.
//
// END TO END, THROUGH A REAL SERVER, because both fields are produced by machinery this command
// only reads: a hand-made handshake body would assert this file's own strings. The volume goes away
// AFTER boot and the config is corrupted AFTER boot for the same reason -- `zettel serve` is
// deliberately STRICT at startup, so neither state is constructible before it.
test("--status names an unreachable root and an unreadable roots file, so no absence is unexplained", async (t: TestContext) => {
  const opts = sandbox();
  rootWith(opts, "margin");
  const doomed = rootWith(opts, "on-a-dead-volume");
  const handle = await cmdServe(opts);
  t.after(() => handle.stop());

  rmSync(doomed, { recursive: true, force: true });     // the volume goes away
  writeFileSync(rootsPath(opts), "[ not json");          // and a text editor is mid-save
  opts.lines.length = 0;                                 // the banner is another test's subject

  const outcome = await cmdServeStatus(opts);
  assert.equal(outcome.kind, "running", `got ${JSON.stringify(outcome)}`);

  const report = withoutOrigin(opts.lines.join("\n"), handle.origin);
  assert.match(report, /\bmargin\b/, `the reachable root must keep being served, got:\n${report}`);
  assert.ok(report.includes(doomed), `the root that went away must be NAMED, got:\n${report}`);
  assert.match(report, /could not be read/, `and the reason given, got:\n${report}`);
  assert.match(report, /ENOENT|does not exist/, `and it must say WHICH failure, got:\n${report}`);
  assert.match(
    report, /your roots file could not be read/,
    `a config that cannot be read is a different problem with a different remedy, got:\n${report}`,
  );
  assert.match(
    report, /last ones this server could see/,
    `and the list above it must be explained rather than trusted, got:\n${report}`,
  );
});

test("--status on a note nothing answers reports the pid too, and signals nothing", async (t: TestContext) => {
  const opts = sandbox();
  const root = rootWith(opts, "margin");
  const dead = await staleNote(opts, root, 515151);
  const signalled = watchSignals(t);

  const outcome = await cmdServeStatus(opts);
  assert.equal(outcome.kind, "unreachable", `got ${JSON.stringify(outcome)}`);
  assert.deepEqual(signalled, [], "asking what is running must never signal anything");
  const report = withoutOrigin(opts.lines.join("\n"), `http://127.0.0.1:${dead}`);
  assert.match(report, /\bpid 515151\b/, `the report must name the pid the note claims, got:\n${report}`);
  assert.match(report, /no reachable zettel server/, `and that nothing answered there, got:\n${report}`);
});

/**
 * A server that ANSWERS but does not go away.
 *
 * A real `zettel serve` releases its note as part of stopping, so in-process the note is gone
 * before `--stop` could possibly look. That makes the happy path a poor witness for the WAIT: it
 * would pass whether or not `--stop` ever checked. This stub is the witness -- it shakes hands, it
 * acknowledges the stop, and it keeps running, which is what a build that predates the release, or
 * one wedged mid-shutdown, looks like from outside.
 */
const deafServer = async (record: { pid: number; epoch: string; documents: string[] }): Promise<{
  port: number; stops: number; close: () => Promise<void>;
}> => {
  let stops = 0;
  const server = createServer((req, res) => {
    if (req.url === "/.well-known/zettel/stop" && req.method === "POST") {
      stops++;
      res.writeHead(200, { "content-type": "application/json" });
      return void res.end(JSON.stringify({ stopping: true, pid: record.pid, epoch: record.epoch }));
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({
      protocol: PROTOCOL_VERSION, epoch: record.epoch, pid: record.pid,
      roots: [], documents: record.documents,
      unreachableRoots: [], rootsProblem: null,
    }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  return {
    port: (server.address() as AddressInfo).port,
    get stops() { return stops; },
    close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }),
  };
};

/**
 * A server that answers `/.well-known/zettel` with a complete handshake body and a note pointing
 * at it — for Task 5's `build`/`startedAt` gates, which read `cmdServeStatus`'s report of `facts`
 * and have no business with `--stop`'s wait-for-release machinery `deafServer` above exists for.
 *
 * `facts.build`/`facts.startedAt` are included in the body only when the caller names them, so
 * `stubStatusServer({})` reproduces a host that predates `§ 7` — the field is simply absent, never
 * `null` on the wire (`handshake.ts` reads "absent" as "the host did not say").
 */
const stubStatusServer = async (
  facts: { readonly build?: string; readonly startedAt?: string },
): Promise<{ readonly origin: string; readonly opts: Sandbox; readonly lines: string[]; readonly close: () => Promise<void> }> => {
  const opts = sandbox();
  const root = rootWith(opts, "margin");
  const server = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({
      protocol: PROTOCOL_VERSION, epoch: "stub-status", pid: 777777,
      roots: [root], documents: ["margin"],
      unreachableRoots: [], rootsProblem: null,
      ...(facts.build !== undefined ? { build: facts.build } : {}),
      ...(facts.startedAt !== undefined ? { startedAt: facts.startedAt } : {}),
    }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const { port } = server.address() as AddressInfo;
  const origin = `http://127.0.0.1:${port}`;
  mkdirSync(opts.stateDir, { recursive: true });
  writeFileSync(discoveryPath(opts), JSON.stringify({
    protocol: PROTOCOL_VERSION, port, pid: 777777, epoch: "stub-status",
    roots: [root], startedAt: "2026-08-13T10:00:00.000Z",
  }));
  return {
    origin, opts, lines: opts.lines,
    close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }),
  };
};

test("--status names the host's build, and nags when this CLI's stamp differs", async () => {
  // Stub host reporting build "aaaaaaa" while this CLI (source mode) cannot compare — no nag,
  // but the build line still prints.
  const { opts, lines, close } = await stubStatusServer({ build: "aaaaaaa", startedAt: "2026-08-30T00:00:00.000Z" });
  try {
    await cmdServeStatus(opts);
    const said = lines.join("\n");
    assert.match(said, /build\s+aaaaaaa/u);
    assert.match(said, /started\s+2026-08-30T00:00:00\.000Z/u);
    // Source-mode CLI (BUILD_SHA === "source") must NOT claim staleness it cannot judge.
    assert.doesNotMatch(said, /Restart it to serve the newer build/u);
  } finally { await close(); }
});

test("--status against a host that predates build reporting says so, and does not invent a stamp", async () => {
  const { opts, lines, close } = await stubStatusServer({});
  try {
    await cmdServeStatus(opts);
    assert.match(lines.join("\n"), /build\s+\(the host did not say — its build predates 0\.49\.0\)/u);
  } finally { await close(); }
});

test("staleBuildNag compares bare shas, dirty-insensitive, and stays silent on source/unknown", () => {
  assert.equal(staleBuildNag("aaa1111", "aaa1111"), null);
  assert.equal(staleBuildNag("aaa1111-dirty", "aaa1111"), null);
  assert.match(staleBuildNag("aaa1111", "bbb2222") ?? "", /the running host is build aaa1111; this install is bbb2222\. Restart it to serve the newer build: 'zettel serve install' \(installed hosts — reinstall is the restart\) or 'zettel serve --stop' and your next command starts a fresh one\./u);
  assert.equal(staleBuildNag(null, "bbb2222"), null);
  assert.equal(staleBuildNag("aaa1111", "source"), null);
  assert.equal(staleBuildNag("aaa1111", "unknown"), null);
});

test("a server that acknowledges the stop and keeps its note is reported as still standing, never as stopped", async (t: TestContext) => {
  // WAIT ON THE NOTE, NOT ON THE ACKNOWLEDGEMENT. The 200 says the request was heard; the note
  // going away says the server finished. Reporting the first as the second is a receipt for
  // something that did not happen — and the next `zettel serve` would then refuse, naming a server
  // this command has just told the person is gone.
  const opts = sandbox();
  const root = rootWith(opts, "margin");
  const deaf = await deafServer({ pid: 636363, epoch: "still-here", documents: ["margin"] });
  t.after(() => deaf.close());
  mkdirSync(opts.stateDir, { recursive: true });
  writeFileSync(discoveryPath(opts), JSON.stringify({
    protocol: PROTOCOL_VERSION, port: deaf.port, pid: 636363, epoch: "still-here",
    roots: [root], startedAt: "2026-08-13T10:00:00.000Z",
  }));
  const signalled = watchSignals(t);

  const outcome = await cmdServeStop({ ...opts, releaseMs: 300, pollMs: 25 });

  assert.equal(deaf.stops, 1, "it must actually have asked, exactly once");
  assert.equal(outcome.kind, "still-noted", `got ${JSON.stringify(outcome)} — an acknowledgement is not a departure`);
  assert.deepEqual(signalled, [], "a server that will not stop is still not this command's to kill");
  const report = withoutOrigin(opts.lines.join("\n"), `http://127.0.0.1:${deaf.port}`);
  assert.match(report, /acknowledged the stop/, `the report must say what it did get, got:\n${report}`);
  assert.match(report, /still there/, `and what did not follow, got:\n${report}`);
  assert.ok(readServer(opts) !== null, "the note is still standing, which is the whole finding");
});

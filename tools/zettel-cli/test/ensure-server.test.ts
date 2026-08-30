import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { ensureServer } from "../src/ensure-server.ts";
import { discoveryPath, readServer, replaceServer, type ServerRecord } from "../src/discovery.ts";
import { addRoot } from "../src/roots.ts";
import { serveRoots } from "../../butler/src/serve.ts";
import { PROTOCOL_VERSION } from "../../butler/src/protocol.ts";

// THE PRECEDENCE CHAIN, GATED AS A CHAIN.
//
//     --server <origin>  →  ZETTEL_SERVER  →  the discovery file  →  start one
//
// Three happy paths tested separately would prove each address CAN be used and say nothing about
// which one WINS, which is the only thing a chain means. So the winners are asserted with all the
// losers standing and answering.
//
// Every test injects a state dir (via `env`, the way the real thing derives it) so nothing here
// reads or writes the developer's real ~/.local/state/zettel, and every server it starts is
// stopped in `t.after`. Nothing in this file signals a pid it did not cause to exist.

interface Started {
  readonly origin: string;
  readonly port: number;
  readonly stop: () => Promise<void>;
}

/** A real zettel server holding one document, so the handshake's `documents` says WHICH one. */
const startServer = async (name: string): Promise<Started> => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "ensure-root-")));
  const dir = join(root, `${name}.zettel`);
  mkdirSync(join(dir, "txns"), { recursive: true });
  writeFileSync(join(dir, "base.json"), JSON.stringify({ blocks: [] }));
  const server: Server = serveRoots(() => ({ kind: "ok", roots: [root] }));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    port,
    stop: async () => {
      const closed = new Promise<void>((r) => server.close(() => r()));
      server.closeAllConnections();
      await closed;
    },
  };
};

/** Something that answers the handshake route and is not a server this build can talk to. */
const startStranger = async (body: unknown): Promise<Started> => {
  const server = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    port,
    stop: async () => {
      const closed = new Promise<void>((r) => server.close(() => r()));
      server.closeAllConnections();
      await closed;
    },
  };
};

/** A port nothing is listening on: bound to learn a free number, then given straight back. */
const deadPort = async (): Promise<number> => {
  const s = createServer(() => {});
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));
  const { port } = s.address() as AddressInfo;
  await new Promise<void>((r) => s.close(() => r()));
  return port;
};

interface Sandbox {
  readonly stateDir: string;
  readonly configDir: string;
  readonly env: NodeJS.ProcessEnv;
}

/**
 * XDG_STATE_HOME and XDG_CONFIG_HOME inside a temp dir, and the env is what is HANDED TO
 * `ensureServer` -- including the child it spawns, which must see the same two folders or it would
 * serve one person's roots and write another person's note.
 */
const sandbox = (opts: { readonly roots?: boolean } = {}): Sandbox => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "ensure-server-")));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    XDG_STATE_HOME: join(base, "state"),
    XDG_CONFIG_HOME: join(base, "config"),
    // At least one gate here (the race test) never injects `spawn:`, so the REAL `ensureServer`
    // default spawns a REAL, detached `zettel serve` -- which now mkdirs a held root at startup
    // unconditionally (spec §3). Without this, that spawn creates the developer's real
    // ~/.local/share/zettel/held.
    XDG_DATA_HOME: join(base, "data"),
  };
  delete env["ZETTEL_SERVER"];
  const configDir = join(base, "config", "zettel");
  // Port 0 ALWAYS in tests: the race test above never injects `spawn:`, so the REAL default
  // spawns a REAL, detached `zettel serve` that would otherwise resolve the real 9388 default.
  mkdirSync(configDir, { recursive: true });
  writeFileSync(join(configDir, "serve.json"), JSON.stringify({ port: 0 }));
  // A CONFIGURED ROOT IS A PRECONDITION OF SPAWNING, so the default sandbox has one.
  //
  // It did not used to be, and every fallthrough-to-spawn gate here was written before it was:
  // when the "no folders configured" refusal landed, five of them went red at once, because a
  // fixture with an empty config dir was quietly modelling a machine nobody has finished setting
  // up. Passing `{roots: false}` is how a gate asks for that machine on purpose.
  if (opts.roots !== false) {
    mkdirSync(configDir, { recursive: true });
    writeFileSync(join(configDir, "roots.json"), JSON.stringify([realpathSync(mkdtempSync(join(tmpdir(), "ensure-root-")))]));
  }
  return { stateDir: join(base, "state", "zettel"), configDir, env };
};

const note = (port: number, over: Partial<ServerRecord> = {}): ServerRecord => ({
  protocol: PROTOCOL_VERSION, port, pid: 424242, epoch: "a-note-is-a-hint",
  roots: ["/somewhere"], startedAt: "2026-08-13T10:00:00.000Z", ...over,
});

/**
 * The origin, replaced by a word.
 *
 * Load-bearing, not tidy: `http://127.0.0.1:51713` contains a `1`, a `2`, a `7` and a `0`, so an
 * assertion that a message "names protocol 1" or "names port 51713" can be satisfied by the
 * ADDRESS rather than by the thing under test. That exact mistake -- "names version 1", satisfied
 * by the 1 in 127.0.0.1 -- has already been made in this codebase.
 */
const withoutOrigin = (message: string, ...origins: readonly string[]): string =>
  origins.reduce((acc, origin) => acc.split(origin).join("<origin>"), message);

/** A spawn hook that must never be called. */
const neverSpawn = (): never => {
  throw new Error("ensureServer started a server when it had an address it was told to use");
};

test("--server pointing at nothing refuses rather than falling through to spawn", async () => {
  // An explicit address is a STATEMENT OF INTENT. Falling through would talk to a different server
  // than the caller named, and the symptom -- stale text, a missing thread -- never points back at
  // the cause.
  const box = sandbox();
  const origin = `http://127.0.0.1:${await deadPort()}`;
  let spawned = 0;
  await assert.rejects(
    () => ensureServer(origin, { env: box.env, spawn: () => { spawned++; }, timeoutMs: 500 }),
    (err: Error) => {
      assert.ok(err.message.includes(origin), `the refusal must name the address given, got: ${err.message}`);
      const scrubbed = withoutOrigin(err.message, origin);
      assert.match(scrubbed, /--server names/, `the refusal must say WHICH address was given, got: ${scrubbed}`);
      assert.match(scrubbed, /could not reach|no answer from/, `the refusal must say what went wrong, got: ${scrubbed}`);
      assert.match(scrubbed, /statement of intent/, `and why it refuses instead of substituting, got: ${scrubbed}`);
      return true;
    },
  );
  assert.equal(spawned, 0, "an address that was NAMED must never fall through to starting a server");
});

test("ZETTEL_SERVER pointing at nothing refuses rather than falling through to spawn", async () => {
  const box = sandbox();
  const origin = `http://127.0.0.1:${await deadPort()}`;
  let spawned = 0;
  await assert.rejects(
    () => ensureServer(undefined, {
      env: { ...box.env, ZETTEL_SERVER: origin }, spawn: () => { spawned++; }, timeoutMs: 500,
    }),
    (err: Error) => {
      assert.ok(err.message.includes(origin), `the refusal must name the address given, got: ${err.message}`);
      const scrubbed = withoutOrigin(err.message, origin);
      assert.match(scrubbed, /ZETTEL_SERVER names/, `the refusal must name the ENV VAR that was set, got: ${scrubbed}`);
      assert.match(scrubbed, /statement of intent/, `and why it refuses instead of substituting, got: ${scrubbed}`);
      return true;
    },
  );
  assert.equal(spawned, 0, "an address that was NAMED must never fall through to starting a server");
});

test("--server pointing at a version-mismatched server refuses, naming both protocols", async (t: TestContext) => {
  // The other half of "falls through only on absence": something IS there, and it is not ours.
  const box = sandbox();
  const theirs = PROTOCOL_VERSION + 7;
  const stranger = await startStranger({ protocol: theirs, epoch: "x", pid: 1234, roots: [], documents: [] });
  t.after(() => stranger.stop());
  let spawned = 0;
  await assert.rejects(
    () => ensureServer(stranger.origin, { env: box.env, spawn: () => { spawned++; }, timeoutMs: 1000 }),
    (err: Error) => {
      const scrubbed = withoutOrigin(err.message, stranger.origin);
      assert.match(scrubbed, new RegExp(String.raw`\bprotocol ${theirs}\b`), `must name what the server speaks, got: ${scrubbed}`);
      assert.match(scrubbed, new RegExp(String.raw`\bspeaks ${PROTOCOL_VERSION}\b`), `must name what this build speaks, got: ${scrubbed}`);
      return true;
    },
  );
  assert.equal(spawned, 0);
});

test("--server beats ZETTEL_SERVER beats the discovery file", async (t: TestContext) => {
  // The chain, asserted WITH EVERY LOSER STANDING AND ANSWERING. Three happy paths would prove
  // each address can be used and nothing about which one wins.
  const box = sandbox();
  const flagged = await startServer("alpha");
  const environed = await startServer("bravo");
  const noted = await startServer("charlie");
  t.after(async () => { await flagged.stop(); await environed.stop(); await noted.stop(); });

  mkdirSync(box.stateDir, { recursive: true });
  replaceServer(note(noted.port), { stateDir: box.stateDir });
  const withEnv = { ...box.env, ZETTEL_SERVER: environed.origin };

  const first = await ensureServer(flagged.origin, { env: withEnv, spawn: neverSpawn });
  assert.equal(first.origin, flagged.origin, "--server outranks everything");
  assert.deepEqual([...first.facts.documents], ["alpha"], "and it really is that server answering");
  assert.equal(first.how, "--server");

  const second = await ensureServer(undefined, { env: withEnv, spawn: neverSpawn });
  assert.equal(second.origin, environed.origin, "with no flag, ZETTEL_SERVER outranks the file");
  assert.deepEqual([...second.facts.documents], ["bravo"]);
  assert.equal(second.how, "ZETTEL_SERVER");

  const third = await ensureServer(undefined, { env: box.env, spawn: neverSpawn });
  assert.equal(third.origin, noted.origin, "with neither, the file is used");
  assert.deepEqual([...third.facts.documents], ["charlie"]);
  assert.equal(third.how, "discovered");
});

test("an ABSENT discovery file falls through to spawn", async (t: TestContext) => {
  const box = sandbox();
  const started = await startServer("late");
  t.after(() => started.stop());
  let spawned = 0;
  const found = await ensureServer(undefined, {
    env: box.env, spawnTimeoutMs: 5_000, pollMs: 20,
    spawn: () => { spawned++; mkdirSync(box.stateDir, { recursive: true }); replaceServer(note(started.port), { stateDir: box.stateDir }); },
  });
  assert.equal(spawned, 1, "no file at all means start one");
  assert.equal(found.how, "spawned");
  assert.deepEqual([...found.facts.documents], ["late"]);
});

test("a STALE discovery file — one pointing at nothing alive — falls through to spawn", async (t: TestContext) => {
  // The file is a CACHE, not an instruction. Absent, stale and mismatched are one answer to a
  // caller, which is why all three are gated: a version that treated them differently would be
  // inventing a distinction nobody can act on.
  const box = sandbox();
  const started = await startServer("fresh");
  t.after(() => started.stop());
  mkdirSync(box.stateDir, { recursive: true });
  replaceServer(note(await deadPort()), { stateDir: box.stateDir });

  let spawned = 0;
  const found = await ensureServer(undefined, {
    env: box.env, spawnTimeoutMs: 5_000, pollMs: 20, timeoutMs: 1_000,
    spawn: () => { spawned++; replaceServer(note(started.port), { stateDir: box.stateDir }); },
  });
  assert.equal(spawned, 1, "a note pointing at nothing means start one");
  assert.equal(found.how, "spawned");
  assert.deepEqual([...found.facts.documents], ["fresh"]);
});

test("a VERSION-MISMATCHED discovery file falls through to spawn, exactly like absence", async (t: TestContext) => {
  const box = sandbox();
  const stranger = await startStranger({ protocol: PROTOCOL_VERSION + 7, epoch: "x", pid: 1234, roots: [], documents: [] });
  const started = await startServer("ours");
  t.after(async () => { await stranger.stop(); await started.stop(); });
  mkdirSync(box.stateDir, { recursive: true });
  replaceServer(note(stranger.port), { stateDir: box.stateDir });

  let spawned = 0;
  const found = await ensureServer(undefined, {
    env: box.env, spawnTimeoutMs: 5_000, pollMs: 20, timeoutMs: 1_000,
    spawn: () => { spawned++; replaceServer(note(started.port), { stateDir: box.stateDir }); },
  });
  assert.equal(spawned, 1, "a note in a protocol we do not speak means start one — refusing here would be a wall");
  assert.equal(found.how, "spawned");
  assert.deepEqual([...found.facts.documents], ["ours"]);
});

test("'how' names the route actually taken, for all four routes", async (t: TestContext) => {
  // The banner reports this to a person, so a wrong `how` is a wrong statement about their machine.
  const box = sandbox();
  const flagged = await startServer("byflag");
  const environed = await startServer("byenv");
  const noted = await startServer("byfile");
  const spawnedServer = await startServer("byspawn");
  t.after(async () => {
    await flagged.stop(); await environed.stop(); await noted.stop(); await spawnedServer.stop();
  });
  mkdirSync(box.stateDir, { recursive: true });

  replaceServer(note(noted.port), { stateDir: box.stateDir });
  const routes: Array<{ how: string; documents: readonly string[] }> = [
    await ensureServer(flagged.origin, { env: box.env, spawn: neverSpawn }),
    await ensureServer(undefined, { env: { ...box.env, ZETTEL_SERVER: environed.origin }, spawn: neverSpawn }),
    await ensureServer(undefined, { env: box.env, spawn: neverSpawn }),
  ].map((e) => ({ how: e.how, documents: e.facts.documents }));

  replaceServer(note(await deadPort()), { stateDir: box.stateDir });
  const started = await ensureServer(undefined, {
    env: box.env, spawnTimeoutMs: 5_000, pollMs: 20, timeoutMs: 1_000,
    spawn: () => replaceServer(note(spawnedServer.port), { stateDir: box.stateDir }),
  });
  routes.push({ how: started.how, documents: started.facts.documents });

  assert.deepEqual(routes.map((r) => r.how), ["--server", "ZETTEL_SERVER", "discovered", "spawned"]);
  assert.deepEqual(
    routes.map((r) => [...r.documents]), [["byflag"], ["byenv"], ["byfile"], ["byspawn"]],
    "each `how` must be reported by the server that route actually reached",
  );
});

test("when nothing appears in time, the refusal names what was waited for and how long", async () => {
  const box = sandbox();
  await assert.rejects(
    () => ensureServer(undefined, { env: box.env, spawnTimeoutMs: 300, pollMs: 20, spawn: () => {} }),
    (err: Error) => {
      assert.match(err.message, /\b300ms\b/, `the refusal must say how long it waited, got: ${err.message}`);
      assert.ok(
        err.message.includes(discoveryPath({ stateDir: box.stateDir })),
        `the refusal must name the file it was watching, got: ${err.message}`,
      );
      return true;
    },
  );
});

test("two concurrent ensureServer calls yield ONE server, and both connect to it", async (t: TestContext) => {
  // THE SPAWN RACE, WITH REAL CHILDREN. Both invocations see no file, both start a `zettel serve`;
  // one child wins `claimServer`, the other handshakes the winner, refuses and exits. Neither
  // parent may error, and neither may end up talking to a second server.
  const box = sandbox();
  const root = realpathSync(mkdtempSync(join(tmpdir(), "ensure-race-root-")));
  const dir = join(root, "raced.zettel");
  mkdirSync(join(dir, "txns"), { recursive: true });
  writeFileSync(join(dir, "base.json"), JSON.stringify({ blocks: [] }));
  assert.equal(addRoot(root, { configDir: box.configDir }).kind, "added");

  // REAPED WHETHER OR NOT THIS TEST SUCCEEDS. The pid is taken from the handshake when there is
  // one, and otherwise from THIS SANDBOX'S OWN discovery file -- a fresh temp state dir nothing but
  // this test's children can have written, so it is identity, never "whatever is on that port".
  // Written this way because the first version returned early when the assertions had not got as
  // far as naming a winner, and a failing run then leaked a detached server: measured, one survived
  // a mutation run and had to be found by hand.
  let winner: number | null = null;
  // REAPED IN A LOOP, AND THE LOOP IS THE POINT. Three things this had to learn, each measured:
  //  * a FAILING run can arrive here before either child has written anything, so reading the note
  //    once and giving up leaks both (the first two versions did exactly that);
  //  * the process that must be stopped is not always the pid this test learned — the loser of the
  //    race handshakes the winner before exiting, and if the winner is already gone by then the
  //    loser CORRECTLY takes the note over and serves, so a new pid appears after the first kill;
  //  * every pid killed here comes from THIS SANDBOX'S OWN note, in a fresh temp state dir nothing
  //    but this test's children can have written. That is identity, never "whatever is on a port".
  // Bounded, and it stops when the note has stayed absent for a moment rather than on one read.
  t.after(async () => {
    const deadline = Date.now() + 20_000;
    let quiet = 0;
    while (Date.now() < deadline && quiet < 5) {
      const pid = winner ?? readServer({ stateDir: box.stateDir })?.pid ?? null;
      winner = null;
      if (pid === null) { quiet++; } else { quiet = 0; try { process.kill(pid, "SIGTERM"); } catch { /* gone */ } }
      await delay(200);
    }
  });

  const opts = { env: box.env, spawnTimeoutMs: 40_000, pollMs: 50 } as const;
  const [left, right] = await Promise.all([ensureServer(undefined, opts), ensureServer(undefined, opts)]);
  winner = left.facts.pid;

  assert.equal(left.origin, right.origin, "two invocations must not end up on two servers");
  assert.equal(left.facts.pid, right.facts.pid, "and it must be one PROCESS, not two sharing an address");
  assert.equal(
    left.facts.epoch, right.facts.epoch,
    "one epoch means one memory — a park minted in one is judgeable by both",
  );
  assert.deepEqual([...left.facts.documents], ["raced"], "and it is serving the sandbox's shelf, not the developer's");
  const standing = readServer({ stateDir: box.stateDir });
  assert.equal(standing?.pid, left.facts.pid, "the standing note names the one server, not a runner-up");
  assert.equal(standing?.epoch, left.facts.epoch);
  assert.notEqual(left.facts.pid, process.pid, "the server outlives this invocation, so it is a child, not us");
});

test("with no folders configured, nothing is spawned and the refusal names 'zettel roots add'", async () => {
  // THE FIRST RUN ON A NEW MACHINE, which is the one state every user passes through exactly
  // once and therefore the one worth getting right. Found by walking it rather than by testing:
  // `zettel edit` used to spawn a server that refused for this reason, see nothing (the child is
  // detached with its output discarded), and report a 20-second timeout naming the state file --
  // which is not where the problem was, and not something anyone can act on.
  //
  // Checked on THIS side of the spawn because this is the only side that can answer immediately.
  const box = sandbox({ roots: false });
  let spawned = 0;
  await assert.rejects(
    () => ensureServer(undefined, { env: box.env, spawnTimeoutMs: 500, pollMs: 20, spawn: () => { spawned++; } }),
    (err: Error) => {
      assert.match(err.message, /no folders are configured/i, err.message);
      assert.match(err.message, /zettel roots add/, `the refusal must name the way out:\n${err.message}`);
      return true;
    },
  );
  assert.equal(spawned, 0, "a server with nothing to serve must not be started at all");
});

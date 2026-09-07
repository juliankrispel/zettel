import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { handshake, mismatchMessage } from "../src/handshake.ts";
import { PROTOCOL_VERSION } from "../../butler/src/protocol.ts";
import { serveRoots } from "../../butler/src/serve.ts";

// THE HINT BECOMES A FACT, OR IT DOES NOT.
//
// A discovery file names a port. Anything can be on a port: a dead pid's successor, another
// person's dev server, a `zettel` from before a wire change. `handshake` is the one call that
// decides which, and its whole value is in DISTINGUISHING the failures -- callers may well treat
// all three as "no server" for the purposes of falling through, but a human being told "nothing is
// listening" when their own dev server is listening has been told a lie, and version mismatch has
// to be able to say what it saw or the refusal has nothing to name.

/** A server that answers however the test says. Port 0, loopback, closed in the same test. */
const stub = async (
  handler: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<{ origin: string; stop: () => Promise<void> }> => {
  const server: Server = createServer(handler);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    stop: () => new Promise<void>((r) => {
      // Sockets a stub deliberately never answered are still open; `close` alone waits on them.
      server.closeAllConnections();
      server.close(() => r());
    }),
  };
};

/** Answer the well-known route with a body of the test's choosing, and 404 everything else. */
const answering = (body: unknown, status = 200) =>
  stub((req, res) => {
    if (req.url === "/.well-known/zettel") {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(typeof body === "string" ? body : JSON.stringify(body));
      return;
    }
    res.writeHead(404).end();
  });

const realServer = async (): Promise<{ origin: string; root: string; stop: () => Promise<void> }> => {
  // Realpathed for the same reason every fixture here is: mkdtemp says /var, the shelf says
  // /private/var, and a comparison of the two fails on the shelf being right.
  const root = realpathSync(mkdtempSync(join(tmpdir(), "handshake-")));
  for (const name of ["margin", "roadmap"]) {
    mkdirSync(join(root, `${name}.zettel`, "txns"), { recursive: true });
    writeFileSync(join(root, `${name}.zettel`, "base.json"), JSON.stringify({ blocks: [] }));
  }
  const server = serveRoots(() => ({ kind: "ok", roots: [root] }));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const { port } = server.address() as AddressInfo;
  return { origin: `http://127.0.0.1:${port}`, root, stop: () => new Promise<void>((r) => server.close(() => r())) };
};

// --------------------------------------------------------------------------- it is us

test("a handshake with a real zettel server returns its facts", async () => {
  const { origin, root, stop } = await realServer();
  try {
    const shook = await handshake(origin);
    assert.equal(shook.ok, true, `handshake refused a real server: ${JSON.stringify(shook)}`);
    if (!shook.ok) return;
    assert.equal(shook.facts.protocol, PROTOCOL_VERSION);
    assert.equal(shook.facts.pid, process.pid, "the server is in this process, so its pid is ours");
    assert.ok(shook.facts.epoch.length > 0);
    assert.deepEqual([...shook.facts.roots], [root]);
    assert.deepEqual([...shook.facts.documents].sort(), ["margin", "roadmap"]);
  } finally { await stop(); }
});

// --------------------------------------------------------------------------- it is not us

test("a stranger's dev server is not-a-zettel-server, never unreachable", async () => {
  // THE GATE THAT STOPS A LIE. Told "unreachable", a person looks for a server that is not
  // running; told "something else is on that port", they look at the port. The two failures send
  // you to different places, so collapsing them costs a debugging session every time it happens.
  const { origin, stop } = await stub((_req, res) => {
    res.writeHead(200, { "content-type": "text/html" });
    res.end("<!doctype html><h1>my vite app</h1>");
  });
  try {
    const shook = await handshake(origin, { timeoutMs: 1000 });
    assert.equal(shook.ok, false);
    if (shook.ok) return;
    assert.equal(shook.reason, "not-a-zettel-server", "a live stranger is not an absent server");
    assert.match(shook.detail, /\S/, "the refusal says what it saw");
  } finally { await stop(); }
});

test("a body that parses but is missing a field is not-a-zettel-server, not a half-trusted fact", async () => {
  // Absence refuses; it never substitutes. A `documents` that is not there must not become an
  // empty shelf, and a missing `pid` must not become a process nobody can name.
  const whole = {
    protocol: PROTOCOL_VERSION, epoch: "e", pid: 7, roots: ["/r"], documents: ["margin"],
    unreachableRoots: [], rootsProblem: null,
  };
  // Prove the fixture first: the whole body IS accepted, so each refusal below is about the field
  // that was removed and not about a body this client could never have liked.
  const good = await answering(whole);
  try {
    assert.equal((await handshake(good.origin, { timeoutMs: 1000 })).ok, true, "the intact body is accepted");
  } finally { await good.stop(); }

  for (const [field, broken] of [
    ["pid", { ...whole, pid: undefined }],
    ["epoch", { ...whole, epoch: 9 }],
    ["roots", { ...whole, roots: "/r" }],
    ["documents", { ...whole, documents: [1, 2] }],
    ["unreachableRoots", { ...whole, unreachableRoots: "nope" }],
    ["rootsProblem", { ...whole, rootsProblem: 7 }],
  ] as const) {
    const { origin, stop } = await answering(broken);
    try {
      const shook = await handshake(origin, { timeoutMs: 1000 });
      assert.equal(shook.ok, false, `a body with a bad ${field} was accepted as fact`);
      if (shook.ok) return;
      assert.equal(shook.reason, "not-a-zettel-server", `bad ${field}`);
      assert.match(shook.detail, new RegExp(field), "the refusal names the field it choked on");
    } finally { await stop(); }
  }
});

test("handshake: build and startedAt ride along when the host says them, and are null when it does not", async () => {
  // Stub A: a current host.
  const a = await answering({
    protocol: PROTOCOL_VERSION, epoch: "e", pid: 1, roots: [], documents: [], unreachableRoots: [], rootsProblem: null,
    build: "abc1234", startedAt: "2026-08-30T00:00:00.000Z",
  });
  try {
    const shakeA = await handshake(a.origin, { timeoutMs: 1000 });
    assert.ok(shakeA.ok);
    if (!shakeA.ok) return;
    assert.equal(shakeA.facts.build, "abc1234");
    assert.equal(shakeA.facts.startedAt, "2026-08-30T00:00:00.000Z");
  } finally { await a.stop(); }

  // Stub B: an older host that predates the fields. Absence is an ANSWER, not a refusal.
  const b = await answering({
    protocol: PROTOCOL_VERSION, epoch: "e", pid: 1, roots: [], documents: [], unreachableRoots: [], rootsProblem: null,
  });
  try {
    const shakeB = await handshake(b.origin, { timeoutMs: 1000 });
    assert.ok(shakeB.ok);
    if (!shakeB.ok) return;
    assert.equal(shakeB.facts.build, null);
    assert.equal(shakeB.facts.startedAt, null);
  } finally { await b.stop(); }

  // Stub C: present but mistyped refuses -- strict when said, exactly like every other field.
  const c = await answering({
    protocol: PROTOCOL_VERSION, epoch: "e", pid: 1, roots: [], documents: [], unreachableRoots: [], rootsProblem: null,
    build: 42,
  });
  try {
    const shakeC = await handshake(c.origin, { timeoutMs: 1000 });
    assert.ok(!shakeC.ok && shakeC.reason === "not-a-zettel-server");
  } finally { await c.stop(); }
});

test("a non-200 from the well-known route is not-a-zettel-server", async () => {
  const { origin, stop } = await answering({ protocol: PROTOCOL_VERSION }, 500);
  try {
    const shook = await handshake(origin, { timeoutMs: 1000 });
    assert.equal(shook.ok, false);
    if (shook.ok) return;
    assert.equal(shook.reason, "not-a-zettel-server");
    assert.match(shook.detail, /500/, "the refusal quotes the status it got");
  } finally { await stop(); }
});

// --------------------------------------------------------------------------- nothing is there

test("a closed port is unreachable", async () => {
  // Bound at 0 and closed again, so the port is one the OS just handed out and nothing else has
  // taken -- never a guessed number, and never a pid this test did not spawn.
  const { origin, stop } = await stub((_req, res) => res.end());
  await stop();
  const shook = await handshake(origin, { timeoutMs: 1000 });
  assert.equal(shook.ok, false);
  if (shook.ok) return;
  assert.equal(shook.reason, "unreachable", "a refused connection is absence");
  assert.match(shook.detail, /\S/);
});

test("a socket that accepts and never answers times out as unreachable", async () => {
  // The failure this forbids is a CLI that hangs. A half-open socket answers the TCP question and
  // never the HTTP one, so anything waiting on a body waits forever; every verb sits behind this
  // call, so "forever" is the whole tool.
  const { origin, stop } = await stub(() => { /* accepted, and deliberately never answered */ });
  try {
    const started = Date.now();
    const shook = await handshake(origin, { timeoutMs: 250 });
    const took = Date.now() - started;
    assert.equal(shook.ok, false);
    if (shook.ok) return;
    assert.equal(shook.reason, "unreachable");
    // BOUNDED BY THE TIMEOUT THIS CALLER PASSED, not merely bounded. 250ms asked for, and the
    // built-in default is 2000ms -- so a version that ignores `opts.timeoutMs` and quietly uses
    // its own default still finishes, and would pass a loose bound while the knob was unwired.
    assert.ok(took < 1500, `the handshake waited ${took}ms after being given a 250ms timeout`);
  } finally { await stop(); }
});

// --------------------------------------------------------------------------- it is us, but wrong

test("a different protocol version refuses, naming both versions and a remedy", async () => {
  const theirs = PROTOCOL_VERSION + 1;
  const { origin, stop } = await answering({
    protocol: theirs, epoch: "e", pid: 4242, roots: ["/r"], documents: ["margin"],
    unreachableRoots: [], rootsProblem: null,
  });
  try {
    const shook = await handshake(origin, { timeoutMs: 1000 });
    assert.equal(shook.ok, false);
    if (shook.ok || shook.reason !== "version-mismatch") {
      return assert.fail(`expected a version mismatch, got ${JSON.stringify(shook)}`);
    }
    assert.equal(shook.theirs, theirs, "the refusal carries what the server said");
    assert.equal(shook.ours, PROTOCOL_VERSION, "...and what this build speaks");

    const said = mismatchMessage(shook, origin);
    assert.ok(said.includes(origin), `the message must name the server it is refusing: ${said}`);
    // THE ORIGIN IS REMOVED BEFORE LOOKING FOR NUMBERS, and that is not fussiness: the loopback
    // address contains a literal "1", so `said.includes("1")` was satisfied by `127.0.0.1` and the
    // "names our version" assertion passed a build whose message had no version in it at all.
    // Measured — a mutation removing `${h.ours}` from the message left this test green.
    const beyondTheAddress = said.split(origin).join("<origin>");
    assert.match(beyondTheAddress, new RegExp(`\\b${theirs}\\b`), `the message must name the server's version: ${said}`);
    assert.match(beyondTheAddress, new RegExp(`\\b${PROTOCOL_VERSION}\\b`), `the message must name our version: ${said}`);
    assert.match(beyondTheAddress, /\b4242\b/, `the message must name the pid to act on: ${said}`);
    // A refusal with no door is a wall: the remedy has to be IN the message, not implied by it.
    assert.match(said, /upgrade|update|reinstall|stop|kill|restart/i, `no remedy in: ${said}`);
  } finally { await stop(); }
});

test("a mismatch is decided by the protocol number alone, even when the rest of the body is unrecognisable", async () => {
  // ORDER OF JUDGEMENT, and it is the whole reason the mismatch branch can ever fire. A protocol
  // this client does not know may well carry a body it cannot validate -- that is what a version
  // change IS. Validating the shape first would file every genuine mismatch as "not a zettel
  // server", and the refusal that names both versions would be dead code.
  const { origin, stop } = await answering({ protocol: PROTOCOL_VERSION + 3, greeting: "hi" });
  try {
    const shook = await handshake(origin, { timeoutMs: 1000 });
    assert.equal(shook.ok, false);
    if (shook.ok) return;
    assert.equal(shook.reason, "version-mismatch", "a strange body from a known-different protocol is a MISMATCH");
  } finally { await stop(); }
});

test("the refusal names which side to act on", async () => {
  // Both directions are real: a server older than the client (an install that has not been
  // rebuilt) and a server newer than it (a stale `zettel` on the PATH). Telling someone to upgrade
  // when they should be stopping a process is a door into a wall.
  const older = mismatchMessage(
    { ok: false, reason: "version-mismatch", theirs: PROTOCOL_VERSION - 1, ours: PROTOCOL_VERSION, pid: 111 },
    "http://127.0.0.1:4321",
  );
  const newer = mismatchMessage(
    { ok: false, reason: "version-mismatch", theirs: PROTOCOL_VERSION + 1, ours: PROTOCOL_VERSION, pid: 222 },
    "http://127.0.0.1:4321",
  );
  // ASSERTED ON A CLAUSE THAT ONLY EVER SAYS IT ONE WAY. A bare /older/ is worthless here: the
  // advice for a NEWER server is "upgrade this older install", so both messages contain both
  // words. A mutation pinning the direction to "newer" left a /older/i assertion green.
  assert.match(older, /the server is the older of the two/, `an older server must be named as the older one: ${older}`);
  assert.match(newer, /the server is the newer of the two/, `a newer server must be named as the newer one: ${newer}`);
  assert.doesNotMatch(older, /the server is the newer/, older);
  assert.doesNotMatch(newer, /the server is the older/, newer);
  assert.notEqual(older, newer, "the two directions must not produce the same advice");
  for (const said of [older, newer]) {
    const beyondTheAddress = said.split("http://127.0.0.1:4321").join("<origin>");
    assert.match(beyondTheAddress, new RegExp(`\\b${PROTOCOL_VERSION}\\b`), said);
    assert.ok(said.includes("127.0.0.1:4321"), said);
  }
  assert.match(older.split("http://127.0.0.1:4321").join("<origin>"), /\b111\b/, "the older server's pid is the one to act on");
  assert.match(newer.split("http://127.0.0.1:4321").join("<origin>"), /\b222\b/, "the newer server's pid is the one to act on");
});


test("additive desktop facts distinguish an absent seat from null and reject malformed fields", async () => {
  const base = { protocol: PROTOCOL_VERSION, epoch: "e", pid: 7, roots: [], documents: [], unreachableRoots: [], rootsProblem: null };
  for (const fields of [{}, { version: "0.86.2", seat: "julian" }, { version: "0.86.2", seat: null }, { version: 7 }, { seat: "" }, { seat: false }]) {
    const host = await answering({ ...base, ...fields });
    try {
      const result = await handshake(host.origin);
      const valid = !(typeof fields.version === "number" || fields.seat === "" || fields.seat === false);
      assert.equal(result.ok, valid);
      if (result.ok) {
        assert.equal(result.facts.version, fields.version);
        assert.equal(result.facts.seat, fields.seat);
      }
    } finally { await host.stop(); }
  }
});

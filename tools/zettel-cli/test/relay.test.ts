import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn, type ChildProcess } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { doc as emptyDocOf, serialize } from "@zettel/model";
import { Client, classifyRecord, hashOf, mintKeypair, recordIdOf, signTxnFile } from "@zettel/collaboration";
import { relayHandlers } from "../src/relay-handlers.ts";
import { ContainmentRefusal, defaultRelayStateRoot, makeRelayStore, type TxnFile } from "../src/relay-store.ts";
import { serveRoots } from "../../butler/src/serve.ts";

// THE RELAY'S GATE (spec §3, task-3 brief) — real files, real fold, no butler HTTP involved
// here: tools/butler/test/relay-routes.test.ts covers the ROUTES with fakes; this file covers
// the real store and the real spam gate against `@zettel/collaboration`'s `classifyRecord`, plus
// one spawn test proving `zettel relay` actually serves.

const tmp = (label: string): string => realpathSync(mkdtempSync(join(tmpdir(), label)));

// ---- fixtures, adapted from packages/collaboration/src/identity-fold.test.ts (same helpers,
// node:test/assert instead of vitest) ---------------------------------------------------------

const base = serialize(emptyDocOf());
const founder = mintKeypair();

const birthOf = (seat: string, kp = founder): TxnFile =>
  signTxnFile(new Client(seat, base).birth("test/relay", 0), { key: kp.publicKey, grant: { seat, keys: [kp.publicKey] } }, kp.privateKeyPem);

const grantBy = (
  granter: string, granterKp: { publicKey: string; privateKeyPem: string }, grantee: string, granteeKey: string,
  seq = 3, carrier = ".",
): TxnFile => {
  const c = new Client(granter, base);
  const f = c.append(carrier, "test/relay", 0);
  const bumped = { name: f.name, json: f.json.replace(/"seq":\s*\d+/, `"seq": ${seq}`) };
  return signTxnFile(bumped, { key: granterKp.publicKey, grant: { seat: grantee, keys: [granteeKey] } }, granterKp.privateKeyPem);
};

const writeAt = (
  seat: string, kp: { publicKey: string; privateKeyPem: string },
  seq: number, range: string, name: string, text = "x",
): TxnFile => {
  const c = new Client(seat, base);
  const f = c.append(text, "test/relay", 0);
  const edited = f.json
    .replace(/"range":"[^"]*"/, `"range":"${range}"`)
    .replace(/"seq":\s*\d+/, `"seq": ${seq}`);
  return signTxnFile({ name, json: edited }, { key: kp.publicKey }, kp.privateKeyPem);
};

const revokeBy = (
  revoker: string, revokerKp: { publicKey: string; privateKeyPem: string },
  grantFile: string, frontier: number, seq = 3, carrier = ".",
): TxnFile => {
  const c = new Client(revoker, base);
  const f = c.append(carrier, "test/relay", 0);
  const bumped = { name: f.name, json: f.json.replace(/"seq":\s*\d+/, `"seq": ${seq}`) };
  return signTxnFile(bumped, { key: revokerKp.publicKey, revoke: { grant: grantFile, frontier } }, revokerKp.privateKeyPem);
};

/** Flips the FIRST character of `sig`, breaking the signature while leaving valid JSON —
 *  producing a tampered-but-parseable founding file. NOT the last character: an ed25519
 *  signature is 64 bytes, and base64url's trailing 2-character group for a 1-byte remainder
 *  carries only 2 significant bits in its second character — 'A' (000000) and 'B' (000001)
 *  decode to the IDENTICAL byte there (proved empirically: `Buffer.from(x, "base64url")` is
 *  byte-equal for both), so flipping the last character is a silent no-op tamper, caught only
 *  by actually running this against `verifySignature` rather than assumed from the string
 *  looking different. The first character sits in a full 4-character group and always carries
 *  6 significant bits, so this flip is never a no-op regardless of signature length. */
const tamperSignature = (f: TxnFile): TxnFile => ({
  name: f.name,
  json: f.json.replace(/"sig":"([^"]+)"/, (_m, sig: string) => {
    const first = sig.at(0)!;
    return `"sig":"${first === "A" ? "B" : "A"}${sig.slice(1)}"`;
  }),
});

// ---- store-level containment -------------------------------------------------------------

test("relay-store: path containment refuses an escaping recordId and an escaping txn name", () => {
  const store = makeRelayStore(tmp("relay-store-containment-"));
  assert.throws(() => store.exists("../evil"), ContainmentRefusal);
  assert.throws(() => store.readBase("../evil"), ContainmentRefusal);
  assert.throws(() => store.readTxns("../evil"), ContainmentRefusal);
  assert.throws(() => store.readTxn("../evil", "a.0.json"), ContainmentRefusal);
  assert.throws(() => store.writeMailbox("../evil", "{}", { name: "a.0.json", json: "{}" }), ContainmentRefusal);
  assert.throws(() => store.writeTxn("../evil", { name: "a.0.json", json: "{}" }), ContainmentRefusal);
  assert.throws(() => store.appendJoin("../evil", { x: 1 }), ContainmentRefusal);
  assert.throws(() => store.appendEvent("../evil", "a.0.json"), ContainmentRefusal);

  // A real mailbox, then an escaping NAME within it.
  const founding = birthOf("julian");
  const recordId = recordIdOf([founding])!;
  store.writeMailbox(recordId, "{}", founding);
  assert.throws(() => store.readTxn(recordId, "../../evil.json"), ContainmentRefusal);
  assert.throws(() => store.writeTxn(recordId, { name: "../../evil.json", json: "{}" }), ContainmentRefusal);
});

test("defaultRelayStateRoot honours XDG_DATA_HOME and falls back to ~/.local/share", () => {
  assert.equal(defaultRelayStateRoot({ XDG_DATA_HOME: "/x/data" }), join("/x/data", "zettel", "relay"));
  assert.match(defaultRelayStateRoot({}), /\.local\/share\/zettel\/relay$/);
});

// ---- create --------------------------------------------------------------------------------

test("create: a valid founding self-grant mints the mailbox at recordIdOf's own id", () => {
  const handlers = relayHandlers(tmp("relay-create-valid-"));
  const founding = birthOf("julian");
  const r = handlers.create({ base, founding: { name: founding.name, json: founding.json } });
  assert.equal(r.status, 201);
  assert.deepEqual(r.body, { recordId: recordIdOf([founding]) });
});

test("create: a tampered founding self-grant refuses (4xx), never mints a mailbox", () => {
  const handlers = relayHandlers(tmp("relay-create-tampered-"));
  const tampered = tamperSignature(birthOf("julian"));
  const r = handlers.create({ base, founding: { name: tampered.name, json: tampered.json } }) as { status: number; body: { error: string } };
  assert.ok(r.status >= 400 && r.status < 500, `expected 4xx, got ${r.status}`);
  assert.match(r.body.error, /refused:/);
});

test("create: re-creating the identical mailbox is idempotent (200), a differing base is a 409 collision", () => {
  const handlers = relayHandlers(tmp("relay-create-idempotent-"));
  const founding = birthOf("julian");
  const first = handlers.create({ base, founding: { name: founding.name, json: founding.json } });
  assert.equal(first.status, 201);
  const recordId = (first.body as { recordId: string }).recordId;

  const again = handlers.create({ base, founding: { name: founding.name, json: founding.json } });
  assert.equal(again.status, 200);
  assert.deepEqual(again.body, { recordId, ok: true, idempotent: true });

  const differentBase = handlers.create({ base: "{\"different\":true}", founding: { name: founding.name, json: founding.json } }) as
    { status: number; body: { error: string; hereHash: string; thereHash: string } };
  assert.equal(differentBase.status, 409);
  assert.match(differentBase.body.error, /collision/);
  assert.notEqual(differentBase.body.hereHash, differentBase.body.thereHash);
});

// ---- txnPost: the spam gate -----------------------------------------------------------------

const mailboxWithFounding = (label: string): { handlers: ReturnType<typeof relayHandlers>; recordId: string; founding: TxnFile } => {
  const handlers = relayHandlers(tmp(label));
  const founding = birthOf("julian");
  const created = handlers.create({ base, founding: { name: founding.name, json: founding.json } }) as { status: number; body: { recordId: string } };
  assert.equal(created.status, 201);
  return { handlers, recordId: created.body.recordId, founding };
};

test("txnPost: a valid signed append, from the founder's own key, lands (201)", () => {
  const { handlers, recordId } = mailboxWithFounding("relay-txnpost-valid-");
  const write = writeAt("julian", founder, 5, "0-1", "julian.0-1.json");
  const r = handlers.txnPost(recordId, { name: write.name, json: write.json });
  assert.equal(r.status, 201);
  assert.deepEqual(r.body, { ok: true });
  assert.equal(handlers.manifest(recordId).status, 200);
});

test("txnPost: a tv:0 (unsigned) post into a signed mailbox is refused, quoting the fold's own reason", () => {
  const { handlers, recordId } = mailboxWithFounding("relay-txnpost-tv0-");
  const unsigned = new Client("julian", base).append("plain text", "test/relay", 0);
  const r = handlers.txnPost(recordId, { name: unsigned.name, json: unsigned.json }) as { status: number; body: { error: string } };
  assert.equal(r.status, 403);
  assert.match(r.body.error, /refused:.*tv:0 transaction in a signed record is not chain-valid/);
});

test("txnPost: a write signed by an unauthorized (never-granted) key is refused, quoting the fold's own reason", () => {
  const { handlers, recordId } = mailboxWithFounding("relay-txnpost-unauthorized-");
  const intruder = mintKeypair();
  const write = writeAt("intruder", intruder, 5, "0-1", "intruder.0-1.json");
  const r = handlers.txnPost(recordId, { name: write.name, json: write.json }) as { status: number; body: { error: string } };
  assert.equal(r.status, 403);
  assert.match(r.body.error, /refused:.*key not authorized for seat intruder/);
});

test("txnPost: a post above a revocation's frontier is refused with the VERBATIM frontier sentence", () => {
  const { handlers, recordId } = mailboxWithFounding("relay-txnpost-frontier-");
  const nik = mintKeypair();
  const grant = grantBy("julian", founder, "nik", nik.publicKey, 3);
  assert.equal(handlers.txnPost(recordId, { name: grant.name, json: grant.json }).status, 201, "the grant lands");

  const below = writeAt("nik", nik, 5, "10-12", "nik.10-12.json");
  assert.equal(handlers.txnPost(recordId, { name: below.name, json: below.json }).status, 201, "at-or-under the frontier lands");

  const revoke = revokeBy("julian", founder, grant.name, 12, 7, "rv1");
  assert.equal(handlers.txnPost(recordId, { name: revoke.name, json: revoke.json }).status, 201, "the revoke itself lands");

  const above = writeAt("nik", nik, 6, "13-15", "nik.13-15.json");
  const r = handlers.txnPost(recordId, { name: above.name, json: above.json }) as { status: number; body: { error: string } };
  assert.equal(r.status, 403);
  // Task-1's exact fragment, quoted verbatim — never paraphrased.
  assert.match(r.body.error, /revoked at frontier 12: range ends above it/);
});

test("txnPost: a renamed file (filename does not match its envelope) is refused, naming both", () => {
  const { handlers, recordId } = mailboxWithFounding("relay-txnpost-renamed-");
  const write = writeAt("julian", founder, 5, "0-1", "julian.0-1.json");
  const renamed = { name: "julian.99-100.json", json: write.json }; // envelope still says 0-1
  const r = handlers.txnPost(recordId, renamed) as { status: number; body: { error: string } };
  assert.equal(r.status, 403);
  assert.match(r.body.error, /filename julian\.99-100\.json does not match its envelope's julian\.0-1\.json/);
});

test("txnPost: re-posting an existing name with identical bytes is 200 idempotent; different bytes is 409, naming both hashes", () => {
  const { handlers, recordId } = mailboxWithFounding("relay-txnpost-collision-");
  const write = writeAt("julian", founder, 5, "0-1", "julian.0-1.json");
  assert.equal(handlers.txnPost(recordId, { name: write.name, json: write.json }).status, 201);

  const again = handlers.txnPost(recordId, { name: write.name, json: write.json });
  assert.equal(again.status, 200);
  assert.deepEqual(again.body, { ok: true, idempotent: true });

  // A DIFFERENT valid transaction, crafted under the SAME filename (spec §4's tripwire) —
  // never adjudicated, never overwritten.
  const other = writeAt("julian", founder, 6, "0-1", "julian.0-1.json", "a different text entirely");
  const collide = handlers.txnPost(recordId, { name: other.name, json: other.json }) as
    { status: number; body: { error: string; hereHash: string; thereHash: string } };
  assert.equal(collide.status, 409);
  assert.match(collide.body.error, /collision: julian\.0-1\.json exists with different bytes/);
  assert.equal(collide.body.hereHash, hashOf(write.json));
  assert.equal(collide.body.thereHash, hashOf(other.json));
});

test("txnPost and create: containment refuses an escaping recordId or an escaping posted name", () => {
  const { handlers, recordId } = mailboxWithFounding("relay-txnpost-containment-");
  const escapeId = handlers.txnPost("../evil", { name: "a.0.json", json: "{}" }) as { status: number; body: { error: string } };
  assert.equal(escapeId.status, 400);
  const escapeName = handlers.txnPost(recordId, { name: "../../evil.0.json", json: "{}" }) as { status: number; body: { error: string } };
  assert.equal(escapeName.status, 400);
  assert.equal(handlers.manifest("../evil").status, 400);
  assert.equal(handlers.base("../evil").status, 400);
  assert.equal(handlers.txnGet(recordId, "../../evil.json").status, 400);
});

// ---- joins: bounded, oldest evicted first ---------------------------------------------------

test("joins: 64 fit, the 65th evicts the first, and an oversize entry is refused rather than truncated", () => {
  const { handlers, recordId } = mailboxWithFounding("relay-joins-cap-");
  for (let i = 0; i < 65; i++) {
    const r = handlers.joinPost(recordId, { claim: i });
    assert.equal(r.status, 201, `entry ${i}`);
  }
  const listed = handlers.joinList(recordId) as { status: number; body: { joins: readonly { body: { claim: number } }[] } };
  assert.equal(listed.status, 200);
  assert.equal(listed.body.joins.length, 64);
  assert.equal(listed.body.joins[0]!.body.claim, 1, "the 0th claim was evicted");
  assert.equal(listed.body.joins.at(-1)!.body.claim, 64, "the most recent claim survives");

  const oversize = handlers.joinPost(recordId, { claim: "x".repeat(9000) }) as { status: number; body: { error: string } };
  assert.equal(oversize.status, 400);
  assert.match(oversize.body.error, /8192-byte cap/);
});

// ---- events ----------------------------------------------------------------------------------

test("eventsSince: create and each landed txn advance the cursor, and it slices from where asked", () => {
  const { handlers, recordId, founding } = mailboxWithFounding("relay-events-");
  const write = writeAt("julian", founder, 5, "0-1", "julian.0-1.json");
  handlers.txnPost(recordId, { name: write.name, json: write.json });

  const all = handlers.eventsSince(recordId, 0) as { status: number; body: { cursor: number; names: readonly string[] } };
  assert.equal(all.status, 200);
  assert.deepEqual(all.body.names, [founding.name, write.name]);
  assert.equal(all.body.cursor, 2);

  const fromOne = handlers.eventsSince(recordId, 1) as { status: number; body: { cursor: number; names: readonly string[] } };
  assert.deepEqual(fromOne.body.names, [write.name]);
});

// A streamed SSE body, read chunk-by-chunk until a wanted pattern arrives, bounded by a
// deadline — never a bare sleep. `reader.read()` itself blocks on real bytes; this is this
// suite's `until` (see watch-verb.test.ts, watch-leave.test.ts, etc.) built on the stream's own
// backpressure instead of a polled condition function, for the same "bounded, no blind sleep"
// reason those use theirs.
const sseReader = (body: ReadableStream<Uint8Array>): { waitFor: (pattern: string, ms?: number) => Promise<string> } => {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  return {
    waitFor: async (pattern: string, ms = 5000): Promise<string> => {
      const deadline = Date.now() + ms;
      while (!buf.includes(pattern)) {
        if (Date.now() >= deadline) throw new Error(`timed out waiting for ${JSON.stringify(pattern)} in:\n${buf}`);
        const { value, done } = await reader.read();
        if (done) throw new Error(`stream ended before ${JSON.stringify(pattern)} arrived:\n${buf}`);
        buf += decoder.decode(value, { stream: true });
      }
      return buf;
    },
  };
};

test("events: the REAL relay (relayHandlers + serveRoots, no fakes) pushes a landed txn to an open SSE connection with no second request", async () => {
  const stateDir = tmp("relay-sse-real-");
  const handlers = relayHandlers(stateDir);
  const server: Server = serveRoots(() => ({ kind: "ok", roots: [] }), { relay: handlers });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;
  const origin = `http://127.0.0.1:${port}`;
  try {
    const founding = birthOf("julian");
    const created = await fetch(`${origin}/.well-known/zettel/relay/records`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ base, founding: { name: founding.name, json: founding.json } }),
    });
    assert.equal(created.status, 201);
    const { recordId } = await created.json() as { recordId: string };

    const es = await fetch(`${origin}/.well-known/zettel/relay/records/${recordId}/events`);
    assert.equal(es.status, 200);
    assert.equal(es.headers.get("content-type"), "text/event-stream");
    const stream = sseReader(es.body!);
    // The founding's own landing replays first — proves the connection is genuinely live and
    // caught up before the write below, so what follows can only be the LIVE push.
    await stream.waitFor(founding.name);

    const write = writeAt("julian", founder, 5, "0-1", "julian.0-1.json");
    const posted = await fetch(`${origin}/.well-known/zettel/relay/records/${recordId}/txns`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: write.name, json: write.json }),
    });
    assert.equal(posted.status, 201);

    // No second request against /events -- the frame has to arrive on the ALREADY-OPEN stream.
    const buf = await stream.waitFor(write.name);
    assert.ok(
      buf.includes(`event: txn\ndata: ${JSON.stringify({ name: write.name })}\n\n`),
      `expected an SSE frame naming ${write.name}, got:\n${buf}`,
    );
  } finally {
    await new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); });
  }
});

// ---- the verb, spawned for real --------------------------------------------------------------

const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(CLI_DIR, "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));

const reap = (child: ChildProcess | undefined): void => {
  if (!child?.pid) return;
  try { process.kill(-child.pid, "SIGKILL"); } catch { /* already gone */ }
};

test("zettel relay: spawned for real, serves a manifest over HTTP, and never touches XDG_DATA_HOME", async () => {
  const stateDir = tmp("relay-spawn-state-");
  // A DECOY XDG_DATA_HOME — never the real one. If `--state-dir` were silently ignored, the
  // fallback (`defaultRelayStateRoot`) would write HERE instead of `stateDir`, and this test
  // catches exactly that by asserting this directory stays untouched.
  const decoyXdg = tmp("relay-spawn-decoy-xdg-");
  const child = spawn("node", ["--import", TSX_LOADER, CLI_ENTRY, "relay", "--port", "0", "--state-dir", stateDir], {
    cwd: CLI_DIR,
    env: { ...process.env, XDG_DATA_HOME: decoyXdg },
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  let out = "";
  child.stdout?.on("data", (d: Buffer) => { out += d.toString(); });
  child.stderr?.on("data", (d: Buffer) => { out += d.toString(); });

  try {
    const port = await (async (): Promise<number | null> => {
      const deadline = Date.now() + 15_000;
      for (;;) {
        const m = /listening on http:\/\/[^:]+:(\d+)/.exec(out);
        if (m) return Number(m[1]);
        if (Date.now() >= deadline) return null;
        await delay(50);
      }
    })();
    assert.ok(port, `relay never printed a listening line. Output:\n${out}`);

    const founding = birthOf("nik");
    const created = await fetch(`http://127.0.0.1:${port}/.well-known/zettel/relay/records`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ base, founding: { name: founding.name, json: founding.json } }),
    });
    assert.equal(created.status, 201);
    const { recordId } = await created.json() as { recordId: string };
    assert.equal(recordId, recordIdOf([founding]));

    const manifest = await fetch(`http://127.0.0.1:${port}/.well-known/zettel/relay/records/${recordId}/manifest`);
    assert.equal(manifest.status, 200);
    const { manifest: entries } = await manifest.json() as { manifest: { name: string; hash: string }[] };
    assert.deepEqual(entries, [{ name: founding.name, hash: hashOf(founding.json) }]);

    assert.ok(existsSync(join(stateDir, recordId, "base.json")), "the mailbox actually lives under --state-dir");
    assert.equal(existsSync(join(decoyXdg, "zettel", "relay")), false, "XDG_DATA_HOME was never consulted — --state-dir won");
  } finally {
    reap(child);
    child.stdout?.destroy();
    child.stderr?.destroy();
  }
});

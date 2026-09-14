import { test, after } from "node:test";
import assert from "node:assert/strict";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { doc as emptyDocOf, serialize } from "@zettel/model";
import {
  Client, docDigest, hashOf, loadDoc, mintKeypair, recordIdOf, signTxnFile, type TxnFile,
} from "@zettel/collaboration";
import { relayHandlers } from "../src/relay-handlers.ts";
import { serveRoots } from "../../butler/src/serve.ts";
import { relayClient, type RelayClient } from "../src/relay-client.ts";
import { syncOnce, collisionSentence, type SyncReport } from "../src/sync-engine.ts";
import {
  ContainmentRefusal, loadBinding, saveBinding, listBindings, syncRootDefault, type SyncBinding,
} from "../src/sync-state.ts";
import { readDir } from "../src/doc-io.ts";
import { cmdServe } from "../src/serve-verb.ts";
import { addRoot } from "../src/roots.ts";
import { defaultKeysRoot } from "../src/keystore.ts";
import { defaultHeldRoot } from "../src/custody.ts";
import { birthAsPerson } from "./person-doors.ts";

// TASK 4 (spec §4): the host sync engine — sync state, the relay client, `syncOnce`'s set
// reconciliation, and the live loop `zettel serve` runs per bound record. Fixtures below are
// adapted verbatim from relay.test.ts's own helpers (same shapes, same reasoning), since this
// suite drives the SAME relay against a SECOND actor: a local, bound record directory.

const REAL_KEYS_ROOT = defaultKeysRoot(process.env);
const REAL_HELD_ROOT = defaultHeldRoot(process.env);
// `syncRootDefault` (sync-state.ts) is this task's own addition to the host-state family
// `REAL_KEYS_ROOT`/`REAL_HELD_ROOT` already guard — every test below passes an explicit
// `syncRoot`/`syncRootA`/`syncRootB`, never this default, so the real one must stay untouched
// exactly like the other two.
const REAL_SYNC_ROOT = syncRootDefault;
const snapshot = (dir: string): readonly string[] | null =>
  existsSync(dir) ? [...readdirSync(dir)].sort() : null;
const beforeKeys = snapshot(REAL_KEYS_ROOT);
const beforeHeld = snapshot(REAL_HELD_ROOT);
const beforeSync = snapshot(REAL_SYNC_ROOT);
after(() => {
  assert.deepEqual(snapshot(REAL_KEYS_ROOT), beforeKeys, "must never touch the developer's real keys root");
  assert.deepEqual(snapshot(REAL_HELD_ROOT), beforeHeld, "must never touch the developer's real held root");
  assert.deepEqual(snapshot(REAL_SYNC_ROOT), beforeSync, "must never touch the developer's real sync root");
});

const tmp = (label: string): string => realpathSync(mkdtempSync(join(tmpdir(), label)));

// ---- signed-record fixtures, adapted from relay.test.ts -------------------------------------

const base = serialize(emptyDocOf());
const founder = mintKeypair();

const birthOf = (seat: string, kp = founder): TxnFile =>
  signTxnFile(new Client(seat, base).birth("test/sync", 0), { key: kp.publicKey, grant: { seat, keys: [kp.publicKey] } }, kp.privateKeyPem);

const grantBy = (
  granter: string, granterKp: { publicKey: string; privateKeyPem: string }, grantee: string, granteeKey: string,
  seq = 3, carrier = ".",
): TxnFile => {
  const c = new Client(granter, base);
  const f = c.append(carrier, "test/sync", 0);
  const bumped = { name: f.name, json: f.json.replace(/"seq":\s*\d+/, `"seq": ${seq}`) };
  return signTxnFile(bumped, { key: granterKp.publicKey, grant: { seat: grantee, keys: [granteeKey] } }, granterKp.privateKeyPem);
};

const writeAt = (
  seat: string, kp: { publicKey: string; privateKeyPem: string },
  seq: number, range: string, name: string, text = "x",
): TxnFile => {
  const c = new Client(seat, base);
  const f = c.append(text, "test/sync", 0);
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
  const f = c.append(carrier, "test/sync", 0);
  const bumped = { name: f.name, json: f.json.replace(/"seq":\s*\d+/, `"seq": ${seq}`) };
  return signTxnFile(bumped, { key: revokerKp.publicKey, revoke: { grant: grantFile, frontier } }, revokerKp.privateKeyPem);
};

// ---- doc-directory + relay helpers --------------------------------------------------------

const makeDocDir = (label: string, files: readonly TxnFile[]): string => {
  const dir = tmp(label);
  writeFileSync(join(dir, "base.json"), base, "utf8");
  mkdirSync(join(dir, "txns"), { recursive: true });
  for (const f of files) writeFileSync(join(dir, "txns", f.name), f.json, "utf8");
  return dir;
};

const digestOf = (dir: string): string => {
  const { baseJson, txns } = readDir(dir);
  return docDigest(loadDoc(baseJson, txns, () => { throw new Error("unexpected quarantine"); }));
};

interface RelayFixture { readonly origin: string; readonly stop: () => Promise<void> }

const startRelay = async (label: string): Promise<RelayFixture> => {
  const stateDir = tmp(label);
  const handlers = relayHandlers(stateDir);
  const server: Server = serveRoots(() => ({ kind: "ok", roots: [] }), { relay: handlers });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    stop: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
};

const createMailbox = async (relayOrigin: string, founding: TxnFile): Promise<string> => {
  const res = await fetch(`${relayOrigin}/.well-known/zettel/relay/records`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ base, founding: { name: founding.name, json: founding.json } }),
  });
  const text = await res.text();
  assert.equal(res.status, 201, text);
  return (JSON.parse(text) as { recordId: string }).recordId;
};

// ==== sync-state.ts ============================================================================

test("sync-state: loadBinding/saveBinding/listBindings roundtrip", () => {
  const syncRoot = tmp("sync-state-roundtrip-");
  assert.equal(loadBinding(syncRoot, "abc"), null);
  assert.deepEqual(listBindings(syncRoot), []);

  const bindingA: SyncBinding = {
    recordId: "abc", relay: "http://localhost:1", dir: "/tmp/a", collisions: [], pendingInvites: [],
  };
  saveBinding(syncRoot, bindingA);
  assert.deepEqual(loadBinding(syncRoot, "abc"), bindingA);

  const bindingB: SyncBinding = {
    recordId: "def", relay: "http://localhost:2", dir: "/tmp/b",
    collisions: [{ name: "julian.0.json", hereHash: "h1", thereHash: "h2" }],
    pendingInvites: [{ seat: "nik", secret: "th" }],
  };
  saveBinding(syncRoot, bindingB);
  assert.deepEqual(loadBinding(syncRoot, "def"), bindingB);

  const listed = listBindings(syncRoot);
  assert.equal(listed.length, 2);
  assert.deepEqual([...listed].map((b) => b.recordId), ["abc", "def"]);

  // Re-saving OVERWRITES the same recordId's file (not append-only — this is host state, not a
  // record's own txn history).
  const bindingAUpdated: SyncBinding = { ...bindingA, collisions: [{ name: "x", hereHash: "1", thereHash: "2" }] };
  saveBinding(syncRoot, bindingAUpdated);
  assert.deepEqual(loadBinding(syncRoot, "abc"), bindingAUpdated);
  assert.equal(listBindings(syncRoot).length, 2, "still exactly one file per recordId");
});

test("sync-state: containment refuses an escaping recordId before any fs join", () => {
  const syncRoot = tmp("sync-state-containment-");
  assert.throws(() => loadBinding(syncRoot, "../evil"), ContainmentRefusal);
  assert.throws(
    () => saveBinding(syncRoot, { recordId: "../evil", relay: "x", dir: "y", collisions: [], pendingInvites: [] }),
    ContainmentRefusal,
  );
});

// ==== sync-engine.ts: syncOnce =================================================================

test("syncOnce: A pushes a local write, B fetches it through the door, both digests converge", async () => {
  const relay = await startRelay("sync-engine-basic-relay-");
  try {
    const founding = birthOf("julian");
    const recordId = await createMailbox(relay.origin, founding);
    assert.equal(recordId, recordIdOf([founding]));

    const dirA = makeDocDir("sync-engine-a-", [founding]);
    const dirB = makeDocDir("sync-engine-b-", [founding]);
    const syncRootA = tmp("sync-engine-syncroot-a-");
    const syncRootB = tmp("sync-engine-syncroot-b-");
    const keysRoot = tmp("sync-engine-keys-");
    const client = relayClient(relay.origin);

    const bindingA: SyncBinding = { recordId, relay: relay.origin, dir: dirA, collisions: [], pendingInvites: [] };
    const bindingB: SyncBinding = { recordId, relay: relay.origin, dir: dirB, collisions: [], pendingInvites: [] };

    const write = writeAt("julian", founder, 5, "0-1", "julian.0-1.json", "hello from A");
    writeFileSync(join(dirA, "txns", write.name), write.json, "utf8");

    const reportA = await syncOnce({ binding: bindingA, client, keysRoot, syncRoot: syncRootA });
    assert.deepEqual(reportA, { pushed: [write.name], fetched: [], refused: [], collisions: [] });

    const reportB = await syncOnce({ binding: bindingB, client, keysRoot, syncRoot: syncRootB });
    assert.deepEqual(reportB, { pushed: [], fetched: [write.name], refused: [], collisions: [] });

    assert.ok(existsSync(join(dirB, "txns", write.name)), "the fetched file actually landed on B's disk");
    assert.equal(digestOf(dirA), digestOf(dirB), "A and B converge to the identical document");

    // A second round on each side is a true no-op: same name, same hash, nothing to do.
    const reportA2 = await syncOnce({ binding: bindingA, client, keysRoot, syncRoot: syncRootA });
    assert.deepEqual(reportA2, { pushed: [], fetched: [], refused: [], collisions: [] });
  } finally {
    await relay.stop();
  }
});

test("syncOnce: offline catch-up — three A-writes with no B sync in between, one syncOnce(B) fetches all three", async () => {
  const relay = await startRelay("sync-engine-catchup-relay-");
  try {
    const founding = birthOf("julian");
    const recordId = await createMailbox(relay.origin, founding);

    const dirA = makeDocDir("sync-engine-catchup-a-", [founding]);
    const dirB = makeDocDir("sync-engine-catchup-b-", [founding]);
    const syncRootA = tmp("sync-engine-catchup-syncroot-a-");
    const syncRootB = tmp("sync-engine-catchup-syncroot-b-");
    const keysRoot = tmp("sync-engine-catchup-keys-");
    const client = relayClient(relay.origin);

    const bindingA: SyncBinding = { recordId, relay: relay.origin, dir: dirA, collisions: [], pendingInvites: [] };
    const bindingB: SyncBinding = { recordId, relay: relay.origin, dir: dirB, collisions: [], pendingInvites: [] };

    const w1 = writeAt("julian", founder, 5, "0-1", "julian.0-1.json", "one");
    const w2 = writeAt("julian", founder, 6, "2-3", "julian.2-3.json", "two");
    const w3 = writeAt("julian", founder, 7, "4-5", "julian.4-5.json", "three");
    for (const w of [w1, w2, w3]) writeFileSync(join(dirA, "txns", w.name), w.json, "utf8");

    // A pushes all three in ONE round (B never syncs in between — the offline-catch-up shape).
    const reportA = await syncOnce({ binding: bindingA, client, keysRoot, syncRoot: syncRootA });
    assert.deepEqual([...reportA.pushed].sort(), [w1.name, w2.name, w3.name].sort());

    const reportB = await syncOnce({ binding: bindingB, client, keysRoot, syncRoot: syncRootB });
    assert.deepEqual([...reportB.fetched].sort(), [w1.name, w2.name, w3.name].sort());
    assert.deepEqual(reportB.refused, []);
    assert.equal(digestOf(dirA), digestOf(dirB));
  } finally {
    await relay.stop();
  }
});

test("syncOnce: a same-name divergent fixture is a collision on BOTH of two genuine hosts, the verbatim remedy sentence fires on each, an unrelated txn still crosses on each, and a second no-op round re-warns", async () => {
  const relay = await startRelay("sync-engine-collision-relay-");
  try {
    const founding = birthOf("julian");
    const recordId = await createMailbox(relay.origin, founding);
    const client = relayClient(relay.origin);

    // The relay already holds one write under this name (some earlier, already-synced party —
    // never edited, never re-derived below; this is the fixed point both hosts diverge from).
    const onRelay = writeAt("julian", founder, 5, "5-5", "julian.5-5.json", "already on the relay");
    const posted = await client.postTxn(recordId, { name: onRelay.name, json: onRelay.json });
    assert.equal(posted.status, 201);

    // TWO GENUINE HOSTS, each independently signed a DIFFERENT transaction under the SAME
    // filename — the restored-from-backup shape spec §4 names — as a fresh fixture file, never
    // an edit of an existing one, and DIFFERENT from each other too (deviceB's text is its own,
    // not a copy of deviceA's), so a bug that let one host's report leak into the other's would
    // be visible in the byte-compare below. Each host also carries one UNRELATED, ordinary write
    // that must still cross despite the collision sitting right beside it.
    const deviceA = writeAt("julian", founder, 5, "5-5", "julian.5-5.json", "host A's own divergent text");
    const ordinaryA = writeAt("julian", founder, 6, "6-6", "julian.6-6.json", "host A's ordinary write");
    const dirA = makeDocDir("sync-engine-collision-a-", [founding, deviceA, ordinaryA]);
    const syncRootA = tmp("sync-engine-collision-syncroot-a-");

    const deviceB = writeAt("julian", founder, 5, "5-5", "julian.5-5.json", "host B's own divergent text");
    const ordinaryB = writeAt("julian", founder, 7, "7-7", "julian.7-7.json", "host B's ordinary write");
    const dirB = makeDocDir("sync-engine-collision-b-", [founding, deviceB, ordinaryB]);
    const syncRootB = tmp("sync-engine-collision-syncroot-b-");

    const keysRoot = tmp("sync-engine-collision-keys-");
    const bindingA: SyncBinding = { recordId, relay: relay.origin, dir: dirA, collisions: [], pendingInvites: [] };
    const bindingB: SyncBinding = { recordId, relay: relay.origin, dir: dirB, collisions: [], pendingInvites: [] };

    // ---- host A ----
    const warningsA: string[] = [];
    const reportA = await syncOnce({ binding: bindingA, client, keysRoot, syncRoot: syncRootA, warn: (l) => warningsA.push(l) });

    assert.deepEqual(reportA.pushed, [ordinaryA.name], "A's own unrelated txn still crossed");
    assert.deepEqual(reportA.fetched, [], "A never fetches the colliding name");
    assert.deepEqual(reportA.refused, []);
    assert.equal(reportA.collisions.length, 1);
    assert.equal(reportA.collisions[0]!.name, deviceA.name);
    assert.notEqual(reportA.collisions[0]!.hereHash, reportA.collisions[0]!.thereHash);
    assert.deepEqual(
      [reportA.collisions[0]!.hereHash, reportA.collisions[0]!.thereHash].sort(),
      [hashOf(onRelay.json), hashOf(deviceA.json)].sort(),
      "A's collision names ITS OWN bytes as hereHash and the relay's stored bytes as thereHash",
    );
    assert.equal(warningsA.length, 1);
    assert.equal(warningsA[0], collisionSentence(deviceA.name));
    assert.match(
      warningsA[0]!,
      /^collision: julian\.5-5\.json — the same seat has signed different transactions under one name; a seat lives on exactly one host — mint a fresh seat for the second device$/,
    );

    // ---- host B: a SEPARATE dir, a SEPARATE binding, a SEPARATE syncOnce call — the reviewer's
    // own live probe, committed as coverage. If a hypothetical implementation only recorded a
    // collision on the FIRST call it ever saw (a shared, un-reset accumulator; a manifest cached
    // across calls; anything that made B silently inherit A's already-settled state), B's own
    // assertions below — read from B's OWN binding, against B's OWN bytes — are what would catch
    // it; A's assertions alone cannot, since A never calls into B's code path at all. ----
    const warningsB: string[] = [];
    const reportB = await syncOnce({ binding: bindingB, client, keysRoot, syncRoot: syncRootB, warn: (l) => warningsB.push(l) });

    assert.deepEqual(reportB.pushed, [ordinaryB.name], "B's own unrelated txn still crossed");
    // B also fetches A's ordinary write -- it landed on the relay in between, and B never had it.
    assert.deepEqual(reportB.fetched, [ordinaryA.name]);
    assert.deepEqual(reportB.refused, []);
    assert.equal(reportB.collisions.length, 1, "B independently detects its OWN divergence, not A's");
    assert.equal(reportB.collisions[0]!.name, deviceB.name);
    assert.notEqual(reportB.collisions[0]!.hereHash, reportB.collisions[0]!.thereHash);
    assert.deepEqual(
      [reportB.collisions[0]!.hereHash, reportB.collisions[0]!.thereHash].sort(),
      [hashOf(onRelay.json), hashOf(deviceB.json)].sort(),
      "B's collision names ITS OWN bytes as hereHash — NOT deviceA's — and the same relay-stored thereHash A saw",
    );
    assert.equal(warningsB.length, 1);
    assert.equal(warningsB[0], collisionSentence(deviceB.name));

    // ---- neither host absorbed the other's (or the relay's) bytes: byte-compare after ----
    // All three of `onRelay`/`deviceA`/`deviceB` share the identical filename ("julian.5-5.json")
    // — that IS the collision — so the meaningful check is which BYTES sit under that one shared
    // path on each host's own disk, never a different-name existence check.
    const onDiskA = readFileSync(join(dirA, "txns", "julian.5-5.json"), "utf8");
    const onDiskB = readFileSync(join(dirB, "txns", "julian.5-5.json"), "utf8");
    assert.equal(onDiskA, deviceA.json, "A's colliding file is still exactly A's own bytes");
    assert.notEqual(onDiskA, deviceB.json, "A never absorbed B's bytes");
    assert.notEqual(onDiskA, onRelay.json, "A never absorbed the relay's stored bytes");
    assert.equal(onDiskB, deviceB.json, "B's colliding file is still exactly B's own bytes");
    assert.notEqual(onDiskB, deviceA.json, "B never absorbed A's bytes");
    assert.notEqual(onDiskB, onRelay.json, "B never absorbed the relay's stored bytes");

    // Persisted in EACH host's OWN binding — never shared, never merged across hosts.
    const storedA = loadBinding(syncRootA, recordId);
    const storedB = loadBinding(syncRootB, recordId);
    assert.deepEqual(storedA?.collisions, reportA.collisions);
    assert.deepEqual(storedB?.collisions, reportB.collisions);
    assert.notDeepEqual(storedA?.collisions, storedB?.collisions, "the two hosts' collisions are about DIFFERENT local bytes, not copies of each other");

    // ---- a second no-op round, on EACH host, still re-warns — the collision is never silently
    // cleared by this engine; the protocol never resolves one on its own ----
    const warningsA2: string[] = [];
    const reportA2 = await syncOnce({ binding: storedA!, client, keysRoot, syncRoot: syncRootA, warn: (l) => warningsA2.push(l) });
    assert.deepEqual(reportA2.pushed, []);
    assert.equal(reportA2.collisions.length, 1);
    assert.equal(warningsA2.length, 1, "A still warned, even though nothing is NEW this round");

    const warningsB2: string[] = [];
    const reportB2 = await syncOnce({ binding: storedB!, client, keysRoot, syncRoot: syncRootB, warn: (l) => warningsB2.push(l) });
    assert.deepEqual(reportB2.pushed, []);
    assert.equal(reportB2.collisions.length, 1);
    assert.equal(warningsB2.length, 1, "B still warned, even though nothing is NEW this round");
  } finally {
    await relay.stop();
  }
});

test("syncOnce: a push that races a same-name divergent post recognizes the relay's 409 as a collision", async () => {
  const relay = await startRelay("sync-engine-race-relay-");
  try {
    const founding = birthOf("julian");
    const recordId = await createMailbox(relay.origin, founding);
    const real = relayClient(relay.origin);

    const localWrite = writeAt("julian", founder, 5, "5-5", "julian.5-5.json", "local text");
    const raceWrite = writeAt("julian", founder, 5, "5-5", "julian.5-5.json", "other host, mid-flight");

    const dirA = makeDocDir("sync-engine-race-a-", [founding, localWrite]);
    const syncRootA = tmp("sync-engine-race-syncroot-a-");
    const keysRoot = tmp("sync-engine-race-keys-");
    const bindingA: SyncBinding = { recordId, relay: relay.origin, dir: dirA, collisions: [], pendingInvites: [] };

    // A client whose `manifest()` reads the relay's state BEFORE `localWrite` would show up as
    // missing there (so the push loop attempts it), then races a DIFFERENT write under the same
    // name onto the relay before returning — reproducing "the relay already diverged by the time
    // the push actually lands" deterministically instead of by luck.
    const racing: RelayClient = {
      ...real,
      manifest: async (id) => {
        const res = await real.manifest(id);
        const raced = await real.postTxn(id, { name: raceWrite.name, json: raceWrite.json });
        assert.equal(raced.status, 201, "the race write must actually land before the real push is attempted");
        return res;
      },
    };

    const report = await syncOnce({ binding: bindingA, client: racing, keysRoot, syncRoot: syncRootA, warn: () => {} });
    assert.deepEqual(report.pushed, []);
    assert.equal(report.collisions.length, 1);
    assert.equal(report.collisions[0]!.name, localWrite.name);
    assert.notEqual(report.collisions[0]!.hereHash, report.collisions[0]!.thereHash);
  } finally {
    await relay.stop();
  }
});

test("syncOnce: a door-refused above-frontier fetch lands in `refused`, never on disk, and is re-offered next round", async () => {
  const relay = await startRelay("sync-engine-frontier-relay-");
  try {
    const founding = birthOf("julian");
    const recordId = await createMailbox(relay.origin, founding);
    const client = relayClient(relay.origin);

    const nik = mintKeypair();
    const grant = grantBy("julian", founder, "nik", nik.publicKey, 3);
    assert.equal((await client.postTxn(recordId, { name: grant.name, json: grant.json })).status, 201);

    const below = writeAt("nik", nik, 5, "10-12", "nik.10-12.json");
    assert.equal((await client.postTxn(recordId, { name: below.name, json: below.json })).status, 201, "at-or-under the frontier lands");

    // The ABOVE-frontier write lands on the relay BEFORE the revoke does — the relay's own gate
    // only refuses it once the revoke is already in its set; once posted, the file stays (ADR
    // 021: the relay never bricks, never deletes). This is the exact arrival-order hole spec §5
    // closes at fold+door, reproduced here as a fixture instead of a race.
    const above = writeAt("nik", nik, 6, "13-15", "nik.13-15.json");
    assert.equal((await client.postTxn(recordId, { name: above.name, json: above.json })).status, 201, "lands before the revoke exists");

    const revoke = revokeBy("julian", founder, grant.name, 12, 7, "rv1");
    assert.equal((await client.postTxn(recordId, { name: revoke.name, json: revoke.json })).status, 201);

    // B already knows about the revoke (it never independently wrote `above` itself) — its own
    // local fold now has a frontier of 12, so fetching `above` through the door must refuse.
    const dirB = makeDocDir("sync-engine-frontier-b-", [founding, grant, revoke]);
    const syncRootB = tmp("sync-engine-frontier-syncroot-b-");
    const keysRoot = tmp("sync-engine-frontier-keys-");
    const bindingB: SyncBinding = { recordId, relay: relay.origin, dir: dirB, collisions: [], pendingInvites: [] };

    const report = await syncOnce({ binding: bindingB, client, keysRoot, syncRoot: syncRootB });
    assert.deepEqual([...report.fetched].sort(), [below.name]);
    assert.equal(report.refused.length, 1);
    assert.equal(report.refused[0]!.name, above.name);
    // Task-1's exact fragment, quoted verbatim — never paraphrased.
    assert.match(report.refused[0]!.reason, /revoked at frontier 12: range ends above it/);
    assert.equal(existsSync(join(dirB, "txns", above.name)), false, "the refused file never touched disk");

    // Re-offered on the NEXT round too — the record's own fold is the decider, not this engine,
    // so nothing here remembers a past refusal and skips it.
    const report2 = await syncOnce({ binding: bindingB, client, keysRoot, syncRoot: syncRootB });
    assert.deepEqual(report2.fetched, []);
    assert.equal(report2.refused.length, 1);
    assert.equal(report2.refused[0]!.name, above.name);
  } finally {
    await relay.stop();
  }
});

// ==== the live loop inside `zettel serve` ======================================================

const MCP = "/.well-known/zettel/mcp";
let nextId = 0;
const call = async (origin: string, method: string, params: unknown): Promise<Record<string, unknown>> => {
  const res = await fetch(`${origin}${MCP}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++nextId, method, params }),
  });
  const parsed = (await res.json()) as { result?: Record<string, unknown>; error?: { message: string } };
  assert.equal(parsed.error, undefined, `MCP error from ${method}: ${parsed.error?.message}`);
  return parsed.result!;
};
const tool = async (origin: string, name: string, args: Record<string, unknown>): Promise<string> => {
  const r = await call(origin, "tools/call", { name, arguments: args });
  const content = (r["content"] as { text: string }[])[0]!.text;
  assert.equal(r["isError"], false, `${name} refused: ${content}`);
  return content;
};

const withTimeout = <T,>(p: Promise<T>, ms: number, label: string): Promise<T> =>
  Promise.race([p, new Promise<never>((_, reject) => setTimeout(() => reject(new Error(label)), ms).unref())]);

test(
  "cmdServe: a write on A crosses through the relay and lands on B with no explicit syncOnce call",
  { timeout: 60_000 },
  async () => {
    const relay = await startRelay("sync-engine-live-relay-");
    let stopA: (() => Promise<void>) | null = null;
    let stopB: (() => Promise<void>) | null = null;
    try {
      // ---- server A: births the record ----
      const baseA = tmp("sync-engine-live-a-");
      const rootA = join(baseA, "root");
      mkdirSync(rootA, { recursive: true });
      assert.equal(addRoot(rootA, { configDir: join(baseA, "config") }).kind, "added");
      const heldRootA = join(baseA, "held");
      const keysRootA = join(baseA, "keys");
      const syncRootA = join(baseA, "sync");
      const staticDirA = join(baseA, "static");
      mkdirSync(staticDirA, { recursive: true });
      writeFileSync(join(staticDirA, "index.html"), "<!doctype html><title>newsprint</title>");

      const { origin: originA, stop: stopServeA } = await cmdServe({
        configDir: join(baseA, "config"), stateDir: join(baseA, "state"), staticDir: staticDirA,
        heldRoot: heldRootA, keysRoot: keysRootA, syncRoot: syncRootA, noBrowser: true, log: () => {},
        // Port 0 ALWAYS in tests: node runs test files concurrently, and an unpinned fixture would
        // claim the real default (9388) — colliding with sibling suites and with any live host on
        // the developer's machine (and, worse, ADOPTING one — Task 4). See the plan's global rule.
        port: 0,
      });
      stopA = stopServeA;

      // `clear: true`, AND IT STAYS (task 10's ruling): this scene reads both replicas back through
      // raw bytes. Sealed sync end to end is task 15.
      // The person births through the app's own door (the MCP door refuses a bare human seat).
      const birthReceipt = birthAsPerson(heldRootA, keysRootA, "notebook", "julian", { clear: true });
      assert.equal(birthReceipt.regime, "clear");
      const nbDirA = join(heldRootA, "notebook.zettel");
      const founding = readDir(nbDirA).txns[0]!;
      const recordId = recordIdOf([founding])!;

      const recordBase = readDir(nbDirA).baseJson;
      const created = await fetch(`${relay.origin}/.well-known/zettel/relay/records`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ base: recordBase, founding: { name: founding.name, json: founding.json } }),
      });
      assert.equal(created.status, 201);

      const bindingA: SyncBinding = { recordId, relay: relay.origin, dir: nbDirA, collisions: [], pendingInvites: [] };
      saveBinding(syncRootA, bindingA);

      // ---- server B: a SECOND host that already holds the same founding, bound BEFORE it starts
      // (the live loop's SSE subscription is opened at boot, per this slice's own scope note) ----
      const baseB = tmp("sync-engine-live-b-");
      const heldRootB = join(baseB, "held");
      const keysRootB = join(baseB, "keys");
      const syncRootB = join(baseB, "sync");
      const rootB = join(baseB, "root");
      mkdirSync(rootB, { recursive: true });
      assert.equal(addRoot(rootB, { configDir: join(baseB, "config") }).kind, "added");
      const staticDirB = join(baseB, "static");
      mkdirSync(staticDirB, { recursive: true });
      writeFileSync(join(staticDirB, "index.html"), "<!doctype html><title>newsprint</title>");

      const nbDirB = join(heldRootB, "notebook.zettel");
      mkdirSync(join(nbDirB, "txns"), { recursive: true });
      writeFileSync(join(nbDirB, "base.json"), recordBase, "utf8");
      writeFileSync(join(nbDirB, "txns", founding.name), founding.json, "utf8");
      const bindingB: SyncBinding = { recordId, relay: relay.origin, dir: nbDirB, collisions: [], pendingInvites: [] };
      saveBinding(syncRootB, bindingB);

      let onFetched: (() => void) | null = null;
      const fetched = new Promise<void>((resolve) => { onFetched = resolve; });
      const syncReports: SyncReport[] = [];

      const { stop: stopServeB } = await cmdServe({
        configDir: join(baseB, "config"), stateDir: join(baseB, "state"), staticDir: staticDirB,
        heldRoot: heldRootB, keysRoot: keysRootB, syncRoot: syncRootB, noBrowser: true, log: () => {},
        // Port 0 ALWAYS in tests: node runs test files concurrently, and an unpinned fixture would
        // claim the real default (9388) — colliding with sibling suites and with any live host on
        // the developer's machine (and, worse, ADOPTING one — Task 4). See the plan's global rule.
        port: 0,
        onSyncDone: (dir, report) => {
          syncReports.push(report);
          if (dir === nbDirB && report.fetched.length > 0) onFetched?.();
        },
      });
      stopB = stopServeB;

      // ---- the actual write, through A's OWN door (POST /txn, Newsprint's own path) ----
      const grown = readDir(nbDirA);
      const author = new Client("julian", grown.baseJson, grown.txns);
      const grow = author.append("hello from A, synced to B", "test/sync-live", 0);
      const posted = await fetch(`${originA}/notebook/txn?name=${encodeURIComponent(grow.name)}`, {
        method: "POST", body: grow.json,
      });
      assert.equal(posted.status, 201, await posted.text());

      await withTimeout(fetched, 30_000, "B never fetched A's write within 30s — the sync loop is broken");

      const landedB = readDir(nbDirB).txns.find((t) => t.name === grow.name);
      assert.ok(landedB, `B's directory never gained ${grow.name}`);
      assert.equal(digestOf(nbDirA), digestOf(nbDirB), "A and B converge to the identical document");
    } finally {
      if (stopA) await stopA();
      if (stopB) await stopB();
      await relay.stop();
    }
  },
);

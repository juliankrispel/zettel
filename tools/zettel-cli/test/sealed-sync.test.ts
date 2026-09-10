import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import {
  Client, classifyRecord, docDigest, epochsOf, foundingTxnFile, parseAnyTxn, recordIdOf,
} from "@zettel/collaboration";
import { serveRoots } from "../../butler/src/serve.ts";
import { custodyHandlers } from "../src/custody.ts";
import { readDir } from "../src/doc-io.ts";
import { viewsOf } from "../src/epoch-keys.ts";
import { grantAtDoor, revokeAtDoor, writeAtDoor } from "../src/identity-door.ts";
import { keyFor } from "../src/keystore.ts";
import { readRecord } from "../src/read-record.ts";
import { relayClient } from "../src/relay-client.ts";
import { relayHandlers } from "../src/relay-handlers.ts";
import { syncOnce } from "../src/sync-engine.ts";
import type { SyncBinding } from "../src/sync-state.ts";

const diskBytes = (dir: string): string => readdirSync(dir, { withFileTypes: true }).map((e) =>
  e.isDirectory() ? diskBytes(join(dir, e.name)) : readFileSync(join(dir, e.name), "utf8")).join("\n");

const scene = async () => {
  const root = mkdtempSync(join(tmpdir(), "sealed-wire-"));
  const replicas = ["julian", "nik", "maria", "cc/x", "cc/y"].map((seat, i) => {
    const home = join(root, String(i));
    const keysRoot = join(home, "keys");
    const key = keyFor(seat, keysRoot);
    return { seat, keysRoot, key, dir: join(home, "held", "record.zettel"), syncRoot: join(home, "sync") };
  });
  const [a] = replicas;
  custodyHandlers(join(root, "0", "held"), { keysRoot: a!.keysRoot }).birth("record", a!.seat);
  for (const r of replicas.slice(1)) {
    const grant = grantAtDoor({ resolveDir: () => ({ dir: a!.dir }) }, a!.keysRoot)({
      record: "record", seat: a!.seat, grantee: r.seat, key: r.key.publicKey, box: r.key.box.publicKey,
    });
    assert.equal(grant.ok, true, JSON.stringify(grant));
  }
  const seed = readDir(a!.dir);
  for (const r of replicas.slice(1)) {
    mkdirSync(join(r.dir, "txns"), { recursive: true });
    writeFileSync(join(r.dir, "base.json"), seed.baseJson);
    for (const file of seed.txns) {
      const path = join(r.dir, "txns", file.name);
      mkdirSync(join(path, ".."), { recursive: true });
      writeFileSync(path, file.json);
    }
  }
  const stateDir = join(root, "relay");
  const bodies: string[] = [];
  const logs: string[] = [];
  const openRelay = async () => {
    const server = serveRoots(() => ({ kind: "ok", roots: [] }), { relay: relayHandlers(stateDir) });
    server.on("request", (req) => {
      logs.push(`${req.method} ${req.url}`);
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => bodies.push(Buffer.concat(chunks).toString("utf8")));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    return { server, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
  };
  let relay = await openRelay();
  const id = recordIdOf(seed.txns)!;
  const create = await relayClient(relay.origin).create({ base: seed.baseJson, founding: foundingTxnFile(seed.txns)! });
  assert.equal(create.status, 201);
  const sync = async (r: typeof replicas[number]) => {
    const binding: SyncBinding = { dir: r.dir, recordId: id, relay: relay.origin, collisions: [], pendingInvites: [] };
    const report = await syncOnce({ binding, client: relayClient(relay.origin), keysRoot: r.keysRoot, syncRoot: r.syncRoot });
    assert.deepEqual(report.refused, []);
    assert.deepEqual(report.collisions, []);
    return report;
  };
  const write = (r: typeof replicas[number], text: string) => {
    const views = viewsOf(r.dir, r.keysRoot)!;
    const file = new Client(r.seat, views.baseJson, views.txns).append(text, "append", 0);
    return writeAtDoor(r.dir, file, r.seat, readDir(r.dir).txns, { keysRoot: r.keysRoot });
  };
  const revoke = (r: typeof replicas[number], target: string) => {
    const receipt = revokeAtDoor({ resolveDir: () => ({ dir: r.dir }) }, r.keysRoot)({ record: "record", seat: r.seat, target });
    assert.equal(receipt.ok, true, JSON.stringify(receipt));
    return receipt;
  };
  const epochs = (r: typeof replicas[number]) => {
    const txns = readDir(r.dir).txns;
    const cls = classifyRecord(txns);
    assert.equal(cls.kind, "signed");
    if (cls.kind !== "signed") throw new Error("fixture lost its chain");
    return epochsOf(cls, txns);
  };
  const stop = () => new Promise<void>((r) => { relay.server.closeAllConnections(); relay.server.close(() => r()); });
  await sync(a!);
  return {
    replicas, root, stateDir, bodies, logs, id, sync, write, revoke, epochs,
    client: () => relayClient(relay.origin),
    restart: async () => { await stop(); relay = await openRelay(); },
    close: async () => { await stop(); rmSync(root, { recursive: true, force: true }); },
  };
};

test("sealed wire: relay disk and request bodies reveal no sentinel; tampering refuses; replay and restart converge", async () => {
  const s = await scene();
  const [a, b] = s.replicas;
  try {
    const sentinel = "the quick sealed fox — private contents";
    const write = s.write(a!, sentinel);
    const file = readDir(a!.dir).txns.find((f) => f.name === write.name)!;
    const forged = JSON.parse(file.json);
    const ciphertext = Buffer.from(forged.enc, "base64url");
    ciphertext[15] = ciphertext[15]! ^ 1;
    forged.enc = ciphertext.toString("base64url");
    const refused = await s.client().postTxn(s.id, { name: file.name, json: JSON.stringify(forged) });
    assert.equal(refused.status, 403);
    assert.match(JSON.stringify(refused.body), /signature does not verify/);
    await s.sync(a!);
    await s.sync(b!);
    assert.equal(docDigest(readRecord(a!.dir, { keysRoot: a!.keysRoot }).doc), docDigest(readRecord(b!.dir, { keysRoot: b!.keysRoot }).doc));
    assert.equal((await s.client().postTxn(s.id, file)).status, 200);
    assert.equal((await s.client().postTxn(s.id, file)).status, 200);
    assert.ok(!diskBytes(s.stateDir).includes(sentinel));
    assert.ok(!s.bodies.join("\n").includes(sentinel));
    assert.ok(!s.logs.join("\n").includes(sentinel));
    const before = docDigest(readRecord(b!.dir, { keysRoot: b!.keysRoot }).doc);
    await s.restart();
    await s.sync(b!);
    assert.equal(docDigest(readRecord(b!.dir, { keysRoot: b!.keysRoot }).doc), before);
  } finally { await s.close(); }
});

test("sealed partition: concurrent revokes fork, the third replica heals, all converge and revoked keys cannot read the future", async () => {
  const s = await scene();
  const [a, b, c, x, y] = s.replicas;
  try {
    // Both doors decide against the same pre-partition set; neither can see the other's revoke.
    s.revoke(a!, x!.seat);
    s.revoke(b!, y!.seat);
    await s.sync(a!); await s.sync(b!); await s.sync(a!); await s.sync(c!);
    for (const r of [a!, b!, c!]) {
      const epochs = s.epochs(r);
      assert.equal(epochs.tips.length, 2);
      assert.equal(epochs.healOwed, true);
    }
    const written = s.write(c!, "only surviving members can read this");
    assert.equal(written.minted.length, 1, "the next write mints one heal before its content");
    await s.sync(c!);
    for (const r of s.replicas) await s.sync(r);
    const expected = docDigest(readRecord(c!.dir, { keysRoot: c!.keysRoot }).doc);
    for (const r of [a!, b!, c!]) {
      assert.equal(s.epochs(r).healOwed, false);
      assert.equal(docDigest(readRecord(r.dir, { keysRoot: r.keysRoot }).doc), expected);
    }
    for (const r of [x!, y!]) {
      const absent = readRecord(r.dir, { keysRoot: r.keysRoot }).sealedAbsent.map((a) => a.name);
      for (const name of [written.name, ...written.minted.map((f) => f.name)]) assert.ok(absent.includes(name));
    }
  } finally { await s.close(); }
});

test("concurrent grant and revoke: a heal supplies the missing history key to the new member", async () => {
  const s = await scene();
  const [a, b, c, x] = s.replicas;
  try {
    const keysRoot = join(s.root, "new-member-keys");
    const key = keyFor("ada", keysRoot);
    const grant = grantAtDoor({ resolveDir: () => ({ dir: a!.dir }) }, a!.keysRoot)({
      record: "record", seat: a!.seat, grantee: "ada", key: key.publicKey, box: key.box.publicKey,
    });
    assert.equal(grant.ok, true);
    s.revoke(b!, x!.seat); // B has not heard of ada, so its new epoch cannot include her.
    const history = s.write(b!, "history from the other partition");
    await s.sync(a!); await s.sync(b!); await s.sync(a!); await s.sync(c!);
    assert.equal(s.epochs(c!).healOwed, true);
    const before = readRecord(c!.dir, { keysRoot });
    assert.ok(before.sealedAbsent.some((a) => a.name === history.name));
    s.write(c!, "the write that heals missing coverage");
    await s.sync(c!); await s.sync(a!); await s.sync(b!);
    const after = readRecord(c!.dir, { keysRoot });
    assert.deepEqual(after.sealedAbsent, []);
    assert.equal(docDigest(after.doc), docDigest(readRecord(a!.dir, { keysRoot: a!.keysRoot }).doc));
    assert.equal(s.epochs(c!).healOwed, false);
  } finally { await s.close(); }
});

test("duplicate concurrent heals leave two safe tips and the next writer owes no further heal", async () => {
  const s = await scene();
  const [a, b, c, x, y] = s.replicas;
  try {
    s.revoke(a!, x!.seat); s.revoke(b!, y!.seat);
    await s.sync(a!); await s.sync(b!); await s.sync(a!); await s.sync(c!);
    assert.equal(s.write(a!, "first concurrent healer").minted.length, 1);
    assert.equal(s.write(c!, "second concurrent healer").minted.length, 1);
    await s.sync(a!); await s.sync(c!); await s.sync(a!); await s.sync(b!);
    assert.equal(s.epochs(b!).tips.length, 2);
    assert.equal(s.epochs(b!).healOwed, false);
    assert.equal(s.write(b!, "no third heal is needed").minted.length, 0);
    await s.sync(b!); await s.sync(a!); await s.sync(c!);
    const digests = [a!, b!, c!].map((r) => docDigest(readRecord(r.dir, { keysRoot: r.keysRoot }).doc));
    assert.equal(new Set(digests).size, 1);
  } finally { await s.close(); }
});

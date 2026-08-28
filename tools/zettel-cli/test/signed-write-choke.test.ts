import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { doc as emptyDocOf, serialize } from "@zettel/model";
import { Client, classifyRecord, signTxnFile } from "@zettel/collaboration";
import { custodyHandlers } from "../src/custody.ts";
import { readDir, writeTxn } from "../src/doc-io.ts";
import { keyFor } from "../src/keystore.ts";

// THE SIGNED-RECORD CHOKE (spec §8, task 5 deliverable A). `writeTxn` refuses a `tv:0` file into
// a record that classifies signed (or malformed-signed): filesystem-direct writes are the one
// place this slice names as still asymmetric — a `tv:0` file landing beside signed siblings
// would quarantine on the next load, a receipt that lied. `tv:1` files carry their own proof and
// always pass straight through, unclassified.

const tmp = (label: string): string => realpathSync(mkdtempSync(join(tmpdir(), label)));

test("writeTxn refuses a tv:0 file into a signed record, whole-write, with the exact sentence", () => {
  const held = tmp("choke-tv0-refuse-");
  const keysRoot = tmp("choke-tv0-refuse-keys-");
  const custody = custodyHandlers(held, { keysRoot });
  custody.birth("notebook", "julian");
  const dir = join(held, "notebook.zettel");

  const before = readDir(dir).txns;
  // A well-formed tv:0 file, unsigned — exactly the shape a plain filesystem-direct CLI write
  // would mint today. The choke must refuse it before anything touches disk.
  const rogue = new Client("nik", serialize(emptyDocOf())).append("sneaky", "cli", 0);
  assert.equal((JSON.parse(rogue.json) as { tv: unknown }).tv, 0);

  assert.throws(
    () => writeTxn(dir, rogue),
    /^Error: this record is signed; a tv:0 transaction cannot land in it — write through Kasten \(MCP or Newsprint\)$/,
  );

  const after = readDir(dir).txns;
  assert.deepEqual(after, before, "nothing was created — a whole-write refusal");
});

test("writeTxn on an unsigned record is unchanged: a tv:0 write still lands", () => {
  const held = tmp("choke-unsigned-ok-");
  const custody = custodyHandlers(held); // no keysRoot: unsigned birth, today's exact shape
  custody.birth("notebook", "julian");
  const dir = join(held, "notebook.zettel");

  const { baseJson, txns: before } = readDir(dir);
  assert.equal(classifyRecord(before).kind, "unsigned");

  // Seed the Client with the existing (tv:0) txn so its counter allocator continues cleanly,
  // exactly as any real second write would.
  const client = new Client("julian", baseJson, before);
  const file = client.append("hello", "cli", 0);
  assert.equal((JSON.parse(file.json) as { tv: unknown }).tv, 0);

  writeTxn(dir, file); // must NOT throw

  const after = readDir(dir).txns;
  assert.equal(after.length, before.length + 1);
});

test("a tv:1 file writes into a signed record fine — the choke passes signed writes straight through", () => {
  const held = tmp("choke-tv1-ok-");
  const keysRoot = tmp("choke-tv1-ok-keys-");
  const dir = join(held, "notebook.zettel");
  mkdirSync(dir, { recursive: true });
  const baseJson = serialize(emptyDocOf());
  writeFileSync(join(dir, "base.json"), baseJson);

  // One Client instance mints BOTH the birth and the follow-up write, so the allocator's
  // counter advances correctly across the two (two independently-minted Clients against the
  // same base would both start their own counter at the same place and collide on range/name).
  const client = new Client("julian", baseJson);
  const founderKey = keyFor("julian", keysRoot);

  const mintedBirth = client.birth("host/records", 0);
  const signedBirth = signTxnFile(
    mintedBirth,
    { key: founderKey.publicKey, grant: { seat: "julian", keys: [founderKey.publicKey] } },
    founderKey.privateKeyPem,
  );
  writeTxn(dir, signedBirth);

  const mintedWrite = client.append("hello from julian", "cli", 0);
  const signedWrite = signTxnFile(mintedWrite, { key: founderKey.publicKey }, founderKey.privateKeyPem);
  assert.equal((JSON.parse(signedWrite.json) as { tv: unknown }).tv, 1);

  writeTxn(dir, signedWrite); // must NOT throw — tv:1 bypasses the classification entirely

  const { txns } = readDir(dir);
  assert.equal(txns.length, 2);
  const cls = classifyRecord(txns);
  assert.equal(cls.kind, "signed");
  if (cls.kind === "signed") {
    assert.equal(cls.quarantined.length, 0);
    assert.equal(cls.valid.size, 2);
  }
});

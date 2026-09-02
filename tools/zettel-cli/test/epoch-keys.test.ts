// THE HOST KEY RING (spec §8.1, §8.2, task 8). What this host can OPEN, as opposed to what the
// record says it was wrapped for.
//
// Every fixture below is HAND-SIGNED: Task 9 (sealed birth through custody) does not exist yet,
// so there is no verb that mints one of these. The shapes are local reproductions of
// `identity-v2.test.ts`'s own `sealedFile`/`sealedBirth` and `sync-tracer.test.ts`'s
// `makeDocDir` — reproduced verbatim in shape, never imported across test files, per this
// repository's own convention for test fixtures.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { doc as emptyDocOf, serialize } from "@zettel/model";
import {
  Client, classifyRecord, mintEpochKey, mintRecordSalt, sealBase, sealContent, sealedHalfOf,
  signSealedTxnFile, signTxnFile, txnFromJson, wrapEpochKey,
  type RecordClass, type TxnFile, type Wrap,
} from "@zettel/collaboration";
import { keyFor } from "../src/keystore.ts";
import { heldEpochsFor, seatsWithKeys, unsealerFor } from "../src/epoch-keys.ts";

const tmp = (label: string): string => realpathSync(mkdtempSync(join(tmpdir(), label)));
const BASE = serialize(emptyDocOf());

type Signed = Extract<RecordClass, { readonly kind: "signed" }>;
const signedOf = (txns: readonly TxnFile[]): Signed => {
  const cls = classifyRecord(txns);
  if (cls.kind !== "signed") throw new Error(`expected a signed record, got ${cls.kind}`);
  return cls;
};

// One sealed record, hand-built. `wrapFounderTo` exists so one test can publish a founding wrap
// addressed to a box the founder does NOT hold — the tag-failure arm — without a second fixture.
const sealedRecord = (opts: { readonly wrapFounderTo?: string } = {}) => {
  const keysRoot = tmp("zettel-keys-");
  const founder = "julian";
  const key = keyFor(founder, keysRoot);
  const salt = mintRecordSalt();
  const epochKey = mintEpochKey();

  // Real ops from a real Client, so the sealed reading is a document and not an empty shell.
  const client = new Client(founder, BASE);
  const clear: TxnFile[] = [client.birth("test/epoch-keys", 0), client.append("hello", "test/epoch-keys", 0)];
  const epochName = clear[0]!.name; // epoch zero is named by the founding file (spec §4.2)

  const sealOne = (file: TxnFile, extra: {
    readonly grant?: { seat: string; keys: string[]; box?: string };
    readonly mint?: { parents: string[]; salt?: string };
    readonly wraps?: readonly Wrap[];
  } = {}): TxnFile => {
    const env = txnFromJson(file.json);
    return signSealedTxnFile(
      {
        name: file.name,
        sealed: {
          epoch: epochName,
          enc: sealContent({
            epochKey, recordSalt: salt, epochName, fileName: file.name,
            plaintext: sealedHalfOf({ meta: env.meta, ops: env.ops }),
          }),
        },
      },
      { agent: founder, range: env.range, seq: env.seq, key: key.publicKey, ...extra },
      key.privateKeyPem,
    );
  };

  const founderWrap = wrapEpochKey({
    epochKey, recordSalt: salt, epochName,
    granterSeat: founder, granteeSeat: founder,
    granteeBox: opts.wrapFounderTo ?? key.box.publicKey,
  });
  const txns: TxnFile[] = [
    sealOne(clear[0]!, {
      grant: { seat: founder, keys: [key.publicKey], box: key.box.publicKey },
      mint: { parents: [], salt },
      wraps: [founderWrap],
    }),
    sealOne(clear[1]!),
  ];

  const dirOf = (label: string): string => {
    const dir = tmp(label);
    writeFileSync(join(dir, "base.json"), sealBase({ epochKey, recordSalt: salt, epochName, baseJson: BASE }), "utf8");
    mkdirSync(join(dir, "txns"), { recursive: true });
    for (const f of txns) writeFileSync(join(dir, "txns", f.name), f.json, "utf8");
    return dir;
  };

  // A second member, granted a box but never wrapped: "granted, cannot read yet" (spec §4.5's
  // concurrent-grant case), which is a real state and not a defect.
  const grantUnwrapped = (grantee: string, granteeKeysRoot: string): TxnFile => {
    const granteeKey = keyFor(grantee, granteeKeysRoot);
    const carrier = new Client(founder, BASE);
    const file = carrier.append("carrier", "test/epoch-keys", 0);
    const env = txnFromJson(file.json);
    const name = `${founder}.9.json`;
    return signSealedTxnFile(
      {
        name,
        sealed: {
          epoch: epochName,
          enc: sealContent({
            epochKey, recordSalt: salt, epochName, fileName: name,
            plaintext: sealedHalfOf({ meta: env.meta, ops: [] }),
          }),
        },
      },
      {
        agent: founder, range: "9", seq: 9, key: key.publicKey,
        grant: { seat: grantee, keys: [granteeKey.publicKey], box: granteeKey.box.publicKey },
      },
      key.privateKeyPem,
    );
  };

  // The SAME transactions, signed CLEAR (tv:1). A clear signed record is the case that
  // separates "not signed" from "not sealed": both answer null/empty, for different reasons, and
  // a check that only asks `kind !== "signed"` passes every unsigned test while quietly building
  // a ring for a record that has no epochs to put in it.
  const clearSigned: TxnFile[] = [
    signTxnFile(clear[0]!, { key: key.publicKey, grant: { seat: founder, keys: [key.publicKey] } }, key.privateKeyPem),
    signTxnFile(clear[1]!, { key: key.publicKey }, key.privateKeyPem),
  ];

  return { keysRoot, founder, key, salt, epochKey, epochName, txns, clear, clearSigned, dirOf, grantUnwrapped };
};

test("the founder holds epoch zero, and a member with no wrap holds nothing", () => {
  const r = sealedRecord();
  const readerKeys = tmp("zettel-keys-reader-");
  const withGrant = [...r.txns, r.grantUnwrapped("cc/reader", readerKeys)];

  const founderHeld = heldEpochsFor(withGrant, r.founder, r.keysRoot, () => assert.fail("no wrap should fail"));
  assert.deepEqual([...founderHeld.keys()], [r.epochName]);
  assert.equal(founderHeld.get(r.epochName)!.equals(r.epochKey), true);

  // Granted, boxed, chain-valid — and holds nothing, because nobody wrapped epoch zero to it.
  const readerHeld = heldEpochsFor(withGrant, "cc/reader", readerKeys, () => assert.fail("no wrap should fail"));
  assert.equal(readerHeld.size, 0);
});

test("heldEpochsFor is empty for a clear record and for a seat this keystore has no key for", () => {
  const r = sealedRecord();
  // A clear (tv:0) record has no epochs at all, and neither does a SIGNED-but-clear one.
  assert.equal(heldEpochsFor(r.clear, r.founder, r.keysRoot).size, 0);
  assert.equal(signedOf(r.clearSigned).regime, "clear");
  assert.equal(heldEpochsFor(r.clearSigned, r.founder, r.keysRoot).size, 0);
  // A sealed record read from a keystore that holds nothing for the seat: empty, and — the point —
  // it never MINTS one, so a bare question cannot create a key file as a side effect.
  const empty = tmp("zettel-keys-empty-");
  assert.equal(heldEpochsFor(r.txns, r.founder, empty).size, 0);
  assert.equal(seatsWithKeys(signedOf(r.txns), empty).length, 0);
  // AND IT LEFT NO KEY BEHIND. `keyFor` mints on first use; asking "can this host read?" must
  // never be the first use. Without the `hasKeyFor` guard this directory would now hold a
  // julian.pem the host never asked for — and the emptiness above would still have "passed",
  // because a freshly minted key opens nobody's wraps either.
  assert.deepEqual(readdirSync(empty), []);
});

test("a wrap that will not open is skipped by name, loudly, and never throws", () => {
  const stranger = keyFor("stranger", tmp("zettel-keys-stranger-"));
  const r = sealedRecord({ wrapFounderTo: stranger.box.publicKey });
  const lines: string[] = [];
  const held = heldEpochsFor(r.txns, r.founder, r.keysRoot, (l) => lines.push(l));
  assert.equal(held.size, 0);
  assert.equal(lines.length, 1);
  assert.match(lines[0]!, /epoch-keys: the wrap of epoch julian\.[-0-9]+\.json to julian/);
  assert.match(lines[0]!, /skipped$/);
});

test("seatsWithKeys names the members this keystore can speak for, sorted", () => {
  const r = sealedRecord();
  const readerKeys = tmp("zettel-keys-reader-");
  const withGrant = [...r.txns, r.grantUnwrapped("cc/reader", readerKeys)];
  const cls = signedOf(withGrant);
  assert.deepEqual([...cls.authorized.keys()].sort(), ["cc/reader", "julian"]);
  // This keystore holds only the founder's key; the other member is a member all the same.
  assert.deepEqual(seatsWithKeys(cls, r.keysRoot), ["julian"]);
  // Both keys in one keystore: both seats, sorted.
  const both = tmp("zettel-keys-both-");
  keyFor("julian", both);
  keyFor("cc/reader", both);
  assert.deepEqual(seatsWithKeys(cls, both), ["cc/reader", "julian"]);
});

test("unsealerFor refuses (null) only when this keystore holds no member key", () => {
  const r = sealedRecord();
  assert.equal(unsealerFor(r.txns, tmp("zettel-keys-none-")), null); // spec §8.2's refusal
  assert.equal(unsealerFor(r.clear, r.keysRoot), null);              // an unsigned record needs none
  assert.equal(unsealerFor(r.clearSigned, r.keysRoot), null);        // a SIGNED-but-clear one too
  assert.notEqual(unsealerFor(r.txns, r.keysRoot), null);
});

test("the unsealer opens what it holds, names an absence for what it does not, and throws on a bad tag", () => {
  const r = sealedRecord();
  const unsealer = unsealerFor(r.txns, r.keysRoot)!;
  const env = JSON.parse(r.txns[1]!.json) as { epoch: string; enc: string };
  const half = unsealer.unsealTxn(env as never, r.txns[1]!.name);
  assert.notEqual(half, null);
  assert.equal(half!.ops.length > 0, true);

  // An epoch the ring does not hold is a NAMED ABSENCE, never an error (spec §4.6).
  assert.equal(unsealer.unsealTxn({ ...env, epoch: "nobody.0.json" } as never, r.txns[1]!.name), null);

  // Right epoch, wrong file name: the AAD binds the name, so this is a TAG FAILURE — a throw,
  // which doc-dir turns into a quarantine. The two outcomes must never be confused.
  assert.throws(() => unsealer.unsealTxn(env as never, "julian.999.json"));
});

test("the unsealer's reader id fingerprints the reading identity, not the record", () => {
  const r = sealedRecord();
  const one = unsealerFor(r.txns, r.keysRoot)!;
  assert.match(one.reader, /^julian:[0-9a-f]{64}$/);
  // A different keystore holding the same seat name is a DIFFERENT reader: the memo in
  // `loadDoc` is keyed on this, and two hosts' plaintext must never cross.
  const other = tmp("zettel-keys-other-");
  keyFor("julian", other);
  const two = unsealerFor(r.txns, other);
  assert.notEqual(two, null);
  assert.notEqual(two!.reader, one.reader);
});

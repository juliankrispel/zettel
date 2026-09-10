import { unsealCountForTests } from "@zettel/collaboration";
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
  Client, classifyRecord, mintEpochKey, mintRecordSalt, parseAnyTxn, sealBase, sealContent,
  sealedHalfOf, signSealedTxnFile, signTxnFile, txnFromJson, wrapEpochKey,
  type RecordClass, type TxnEnvelopeV2, type TxnFile, type Wrap,
} from "@zettel/collaboration";
import { keyFor } from "../src/keystore.ts";
import { readRecord } from "../src/read-record.ts";
import { heldEpochsFor, seatsWithKeys, unsealerFor, viewFor, viewsOf } from "../src/epoch-keys.ts";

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

  // `baseJson` is a parameter so one test can seal a NON-EMPTY base: a reader that cannot unseal
  // the base sees the empty document, and against a base that was empty anyway that rendering is
  // indistinguishable from a successful unseal.
  const dirOf = (label: string, baseJson: string = BASE): string => {
    const dir = tmp(label);
    writeFileSync(join(dir, "base.json"), sealBase({ epochKey, recordSalt: salt, epochName, baseJson }), "utf8");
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

// ---- unsealed views (spec §8.4, task 9 ruling 1) ----------------------------------------------
//
// A VIEW IS NOT A RECORD. `viewFor`/`viewsOf` produce the `tv:1`-SHAPED bytes a browser (§8.4) and
// a plaintext export (§8.3) read: `sig` omitted, because the signature covers the CIPHERTEXT and
// could never verify over the plaintext. Tasks 10 and 12 consume both; they are gated here.

// A base with actual content, so "the reader could not unseal the base" is distinguishable from
// "the base unsealed, and it was empty" — against `BASE` those two produce the same bytes.
const richBase = (): string => {
  const c = new Client("julian", BASE);
  c.append("a base with content in it", "test/epoch-keys", 0);
  return serialize(c.doc);
};

test("a view is the tv:1 shape without a sig, and its ops are the sealed file's plaintext", () => {
  const r = sealedRecord();
  const rich = richBase();
  const dir = r.dirOf("zettel-views-", rich);
  const views = viewsOf(dir, r.keysRoot);
  assert.notEqual(views, null);
  assert.equal(views!.baseJson, rich, "the base is served as its plaintext");
  assert.equal(views!.txns.length, r.txns.length);

  const second = views!.txns.find((t) => t.name === r.txns[1]!.name)!;
  const env = parseAnyTxn(second.json);
  assert.equal(env.tv, 1, "a view parses as tv:1");
  if (env.tv !== 1) throw new Error("unreachable");
  assert.equal(env.sig, undefined, "a view carries no signature — it would not verify");
  assert.equal(env.key, (JSON.parse(r.txns[1]!.json) as { key: string }).key, "the clear identity fields carry through");
  const clear = txnFromJson(r.clear[1]!.json);
  assert.deepEqual(env.ops, clear.ops, "the ops ARE the plaintext");
  assert.deepEqual(env.meta, clear.meta);

  // The founding view keeps the grant it carried in the clear.
  const first = parseAnyTxn(views!.txns.find((t) => t.name === r.txns[0]!.name)!.json);
  if (first.tv !== 1) throw new Error("expected tv:1");
  assert.equal(first.grant!.seat, r.founder);
});

test("a file sealed to others views as `ops: []` with `meta.origin: \"sealed\"`, and so does its base", () => {
  const r = sealedRecord();
  const readerKeys = tmp("zettel-views-reader-");
  const grant = r.grantUnwrapped("cc/reader", readerKeys);
  const rich = richBase();
  const dir = r.dirOf("zettel-views-others-", rich);
  writeFileSync(join(dir, "txns", grant.name), grant.json, "utf8");

  // cc/reader is a member, holds its own signing key, and holds no wrap for epoch zero.
  const views = viewsOf(dir, readerKeys);
  assert.notEqual(views, null, "a member with a key gets a reading, even when every file is absent");
  assert.notEqual(views!.baseJson, rich, "the base did NOT unseal");
  assert.equal(views!.baseJson, BASE, "a base sealed to this reader views as the empty document");
  assert.equal(views!.txns.length, 3);
  for (const v of views!.txns) {
    const env = parseAnyTxn(v.json);
    if (env.tv !== 1) throw new Error("expected tv:1");
    assert.deepEqual(env.ops, [], `${v.name} is sealed to this reader`);
    assert.equal(env.meta.origin, "sealed");
    assert.equal(env.meta.agent, r.founder);
    assert.equal(env.meta.message, r.epochName, "the epoch name rides in the marker");
  }
});

test("a sealed record refuses a substituted plaintext base", () => {
  const r = sealedRecord();
  const dir = r.dirOf("zettel-views-plain-base-");
  writeFileSync(join(dir, "base.json"), BASE);
  assert.throws(() => viewsOf(dir, r.keysRoot), /unsealed base/);
});

test("viewsOf refuses (null) with no member key, and hands back a clear record's bytes verbatim", () => {
  const r = sealedRecord();
  const dir = r.dirOf("zettel-views-null-");
  assert.equal(viewsOf(dir, tmp("zettel-views-nokeys-")), null);

  // An UNSIGNED record: nothing to unseal, so the bytes ARE the view.
  const plain = tmp("zettel-views-clear-");
  writeFileSync(join(plain, "base.json"), BASE, "utf8");
  mkdirSync(join(plain, "txns"), { recursive: true });
  for (const f of r.clear) writeFileSync(join(plain, "txns", f.name), f.json, "utf8");
  const asIs = viewsOf(plain, r.keysRoot);
  assert.notEqual(asIs, null);
  assert.equal(asIs!.baseJson, BASE);
  assert.deepEqual([...asIs!.txns].sort((a, b) => a.name.localeCompare(b.name)), [...r.clear].sort((a, b) => a.name.localeCompare(b.name)), "verbatim, byte for byte");
});

test("viewFor is the one-file form: held opens, unheld is the named absence", () => {
  const r = sealedRecord();
  const env = JSON.parse(r.txns[1]!.json) as TxnEnvelopeV2;
  const ring = heldEpochsFor(r.txns, r.founder, r.keysRoot);
  const opened = parseAnyTxn(viewFor(env, r.txns[1]!.name, ring, r.salt));
  if (opened.tv !== 1) throw new Error("expected tv:1");
  assert.deepEqual(opened.ops, txnFromJson(r.clear[1]!.json).ops);

  const absent = parseAnyTxn(viewFor(env, r.txns[1]!.name, new Map(), r.salt));
  if (absent.tv !== 1) throw new Error("expected tv:1");
  assert.deepEqual(absent.ops, []);
  assert.equal(absent.meta.origin, "sealed");
});

test("view reads memoize plaintext and quarantine a signature failure before any decrypt", () => {
  const r = sealedRecord();
  const dir = r.dirOf("view-quarantine");
  const first = viewsOf(dir, r.keysRoot)!;
  const count = unsealCountForTests();
  assert.deepEqual(viewsOf(dir, r.keysRoot), first);
  readRecord(dir, { keysRoot: r.keysRoot });
  assert.equal(unsealCountForTests(), count);
  const original = r.txns[1]!;
  const env = JSON.parse(original.json);
  const bytes = Buffer.from(env.enc, "base64url");
  bytes[15] = bytes[15]! ^ 1;
  env.enc = bytes.toString("base64url");
  writeFileSync(join(dir, "txns", original.name), JSON.stringify(env));
  const warnings: string[] = [];
  const view = viewsOf(dir, r.keysRoot, (line) => warnings.push(line))!;
  assert.ok(!view.txns.some((file) => file.name === original.name));
  assert.match(warnings.join("\n"), /signature/);
  assert.equal(unsealCountForTests(), count, "bad signatures never reach the decryptor");
});

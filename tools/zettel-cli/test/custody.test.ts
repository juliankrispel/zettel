import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { doc as emptyDocOf, serialize } from "@zettel/model";
import {
  Client, classifyRecord, docDigest, loadDoc, recordIdOf, parseAnyTxn, parseSealedBase, sealContent,
  sealedHalfOf, signSealedTxnFile, unsealBase, PLAINTEXT_EXPORT_SENTENCE,
} from "@zettel/collaboration";
import { bodyReadings } from "../src/reading.ts";
import { custodyHandlers, defaultHeldRoot } from "../src/custody.ts";
import { readDir, writeTxn } from "../src/doc-io.ts";
import { keyFor } from "../src/keystore.ts";
import { heldEpochsFor, SEALED_WITHOUT_SALT } from "../src/epoch-keys.ts";
import { readRecord } from "../src/read-record.ts";

const tmp = (label: string): string => realpathSync(mkdtempSync(join(tmpdir(), label)));

test("exports stay snapshots instead of becoming a second shelf record", () => {
  const root = tmp("custody-export-shelf-");
  try {
    const held = join(root, "held");
    const scanned = join(root, "projects");
    mkdirSync(scanned);
    const alias = join(root, "alias");
    symlinkSync(scanned, alias);
    let roots: string[] = [];
    const custody = custodyHandlers(held, { roots: () => roots });
    custody.birth("board", "julian");
    const source = join(held, "board.zettel");
    roots = [scanned]; // Configuration can change after the host starts.
    for (const dest of [join(scanned, "board.zettel"), join(alias, "nested", "board.zettel")]) {
      assert.throws(() => custody.exportTo(source, dest), /snapshot.*zettel_wait/s);
      assert.equal(existsSync(dest), false);
    }
    const backup = join(scanned, ".backups", "board.zettel");
    custody.exportTo(source, backup);
    assert.ok(existsSync(join(backup, "base.json")));
    roots = [join(scanned, ".backups")]; // Explicit roots aren't pruned.
    assert.throws(() => custody.exportTo(source, join(scanned, ".backups", "other.zettel")), /snapshot/);
    custody.exportTo(source, join(root, "elsewhere", "board.zettel"));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("birth makes a held record shaped exactly like zettel init's", () => {
  const held = tmp("custody-birth-");
  const custody = custodyHandlers(held);
  const receipt = custody.birth("notebook", "julian");
  assert.equal(receipt.name, "notebook");
  const dir = join(held, "notebook.zettel");
  assert.ok(existsSync(join(dir, "base.json")), "an empty serialized base");
  const { baseJson, txns } = readDir(dir);
  assert.equal(txns.length, 1, "one birth transaction, under the caller's seat");
  assert.match(txns[0]!.name, /^julian\.\d+(-\d+)?\.json$/, "range-token filename, allocator rules inherited");
  // The birth must replay: a base that cannot load is a record that cannot live.
  loadDoc(baseJson, txns, (bad) => assert.fail(`quarantined: ${JSON.stringify(bad)}`));
});

test("birth refuses a second record of the same name, a pathy name, and an empty seat", () => {
  const held = tmp("custody-refuse-");
  const custody = custodyHandlers(held);
  custody.birth("notebook", "julian");
  assert.throws(() => custody.birth("notebook", "julian"), /already/);
  assert.throws(() => custody.birth("a/b", "julian"), /single segment/);
  assert.throws(() => custody.birth("elsewhere", ""), /seat/);
});

test("export copies byte-faithfully and proves it by digest and count", () => {
  const held = tmp("custody-export-");
  const custody = custodyHandlers(held);
  custody.birth("notebook", "julian");
  const dir = join(held, "notebook.zettel");
  const dest = join(tmp("custody-dest-"), "notebook.zettel");
  const receipt = custody.exportTo(dir, dest);
  assert.equal(receipt.dest, dest);
  assert.equal(receipt.txns, 1);
  const a = readDir(dir); const b = readDir(dest);
  assert.equal(a.baseJson, b.baseJson, "base.json byte-identical");
  assert.deepEqual(a.txns, b.txns, "every txn file byte-identical");
  assert.equal(docDigest(loadDoc(a.baseJson, a.txns)), docDigest(loadDoc(b.baseJson, b.txns)));
  // The held record REMAINS live and authoritative — export is a snapshot, not a move (spec §5).
  assert.ok(existsSync(join(dir, "base.json")));
  assert.throws(() => custody.exportTo(dir, dest), /already exists/, "export refuses to overwrite");
});

test("export refuses a dest inside the held root", () => {
  const held = tmp("custody-contain-held-");
  const custody = custodyHandlers(held);
  custody.birth("notebook", "julian");
  const dir = join(held, "notebook.zettel");
  const dest = join(held, "escaped.zettel");
  assert.throws(() => custody.exportTo(dir, dest), /inside the held root/);
  assert.ok(!existsSync(dest), "the refused export planted nothing");
});

test("export refuses a dest inside an existing record's directory (its txns/ included)", () => {
  const held = tmp("custody-contain-record-");
  const custody = custodyHandlers(held);
  custody.birth("notebook", "julian");
  const dir = join(held, "notebook.zettel");
  // An unrelated record, outside heldRoot entirely, standing in for "any" existing record --
  // the rule is general, not scoped to held records.
  const otherRecord = join(tmp("custody-other-record-"), "other.zettel");
  mkdirSync(otherRecord, { recursive: true });
  writeFileSync(join(otherRecord, "base.json"), "{}");
  const dest = join(otherRecord, "txns", "junk.zettel");
  assert.throws(() => custody.exportTo(dir, dest), /existing record's directory/);
  assert.ok(!existsSync(dest), "the refused export planted nothing");
});

test("birth refuses '.' and '..' as a name, and creates nothing outside heldRoot", () => {
  // A dedicated parent, not the bare OS tmpdir: other tests' fixtures land beside a
  // mkdtempSync'd directory concurrently, and a before/after diff against the shared tmpdir
  // would be flaky on that traffic alone. This parent is touched by nothing but this test.
  const parent = mkdtempSync(join(tmpdir(), "custody-dotname-parent-"));
  const held = join(parent, "held");
  mkdirSync(held, { recursive: true });
  const custody = custodyHandlers(held);
  const before = readdirSync(parent).sort();

  assert.throws(() => custody.birth("..", "julian"), /single segment/, "'..' must not escape heldRoot");
  assert.throws(() => custody.birth(".", "julian"), /single segment/, "'.' must not escape heldRoot");

  const after = readdirSync(parent).sort();
  assert.deepEqual(after, before, "nothing was created outside heldRoot");
});

test("birth refuses a bad seat before touching disk, leaving no half-born record", () => {
  const held = tmp("custody-badseat-");
  const custody = custodyHandlers(held);

  assert.throws(() => custody.birth("notebook", "../evil"), /seat/, "a pathy seat is refused");
  assert.ok(!existsSync(join(held, "notebook.zettel")), "the refused seat created nothing");

  assert.throws(() => custody.birth("notebook", "UPPER CASE"), /seat/, "an invalid-grammar seat is refused");
  assert.ok(!existsSync(join(held, "notebook.zettel")), "the refused seat created nothing");

  // The name is not burned: a GOOD seat can still birth "notebook" afterwards.
  const receipt = custody.birth("notebook", "julian");
  assert.equal(receipt.name, "notebook");
});

test("defaultHeldRoot honors XDG_DATA_HOME and falls back to ~/.local/share", () => {
  assert.equal(defaultHeldRoot({ XDG_DATA_HOME: "/x/data" }), join("/x/data", "zettel", "held"));
  assert.match(defaultHeldRoot({}), /\.local\/share\/zettel\/held$/);
});

// ---- signed births (spec §5, controller Ruling 1) --------------------------------------------
//
// Ruling 1: `custodyHandlers(heldRoot, opts?)` signs births by default IFF `opts.keysRoot` is
// provided. Every test above passes no second argument at all, so those births stay tv:0 —
// they are the gate that proves this task did not flip a single existing caller.
//
// Task 9 amended the DEFAULT to sealed (spec §0.5 ruling 5), so this task-5 gate now names the
// regime it is about: `clear: true` is the tv:1 signed record, and everything it asserted about
// signing still holds of it, unchanged.

test("birth signs a clear record when asked — signed on disk, founder correct, key-loss sentence in the receipt", () => {
  const held = tmp("custody-signed-birth-");
  const keysRoot = tmp("custody-signed-birth-keys-");
  const custody = custodyHandlers(held, { keysRoot });
  const receipt = custody.birth("notebook", "julian", { clear: true });
  assert.equal(receipt.name, "notebook");

  const seatKey = keyFor("julian", keysRoot); // loads (not mints) the same key birth used
  assert.equal(receipt.keyPath, seatKey.path);
  assert.equal(
    receipt.keyNote,
    `your key lives at ${seatKey.path}; if you lose it and you're the only member, this record becomes read-only.`,
  );

  const dir = join(held, "notebook.zettel");
  const { txns } = readDir(dir);
  assert.equal(txns.length, 1);
  assert.equal((JSON.parse(txns[0]!.json) as { tv: unknown }).tv, 1, "the birth transaction on disk is tv:1");

  // The choke's whole point: classifyRecord on the ACTUAL FILE, never a receipt claim (ADR gate 2).
  const cls = classifyRecord(txns);
  assert.equal(cls.kind, "signed");
  if (cls.kind === "signed") {
    assert.equal(cls.founder, "julian");
    assert.equal(cls.quarantined.length, 0, "zero quarantined");
    assert.equal(cls.valid.size, 1, "the birth txn is chain-valid");
  }
});

test("birth's `unsigned: true` escape hatch, WITH a keysRoot present, byte-matches a default (no-keysRoot) birth", () => {
  const heldA = tmp("custody-unsigned-escape-a-");
  const heldB = tmp("custody-unsigned-escape-b-");
  const keysRoot = tmp("custody-unsigned-escape-keys-");

  // No opts at all — today's exact call shape, every existing caller in this codebase.
  const plain = custodyHandlers(heldA);
  const plainReceipt = plain.birth("notebook", "julian");
  assert.equal(plainReceipt.keyPath, undefined);
  assert.equal(plainReceipt.keyNote, undefined);

  // keysRoot present, but the caller explicitly asked for the old shape.
  const withKeys = custodyHandlers(heldB, { keysRoot });
  const escapedReceipt = withKeys.birth("notebook", "julian", { unsigned: true });
  assert.equal(escapedReceipt.keyPath, undefined);
  assert.equal(escapedReceipt.keyNote, undefined);

  // A key must NOT have been minted just because keysRoot was configured — the escape hatch
  // means "do not touch the keystore at all" for this birth, not "sign anyway".
  assert.ok(!existsSync(join(keysRoot, "julian.pem")), "unsigned:true must not mint a key");

  const a = readDir(join(heldA, "notebook.zettel"));
  const b = readDir(join(heldB, "notebook.zettel"));
  assert.equal(a.baseJson, b.baseJson, "base.json byte-identical");
  assert.deepEqual(a.txns, b.txns, "the birth transaction is byte-identical, tv:0, unsigned");
  assert.equal((JSON.parse(a.txns[0]!.json) as { tv: unknown }).tv, 0);

  const cls = classifyRecord(a.txns);
  assert.equal(cls.kind, "unsigned");
});

// ---- sealed births, sealed bases, and the plaintext export (spec §0.5, §4.2, §6, §8.3) --------
//
// Ruling 3 (task 9): with a `keysRoot` wired, `birth` SEALS by default. `clear: true` births the
// tv:1 record task 5 shipped; `unsigned: true` still births tv:0. The regime is a birth property
// and the receipt names it.

test("birth seals by default when keysRoot is wired — founding shape, sealed base, readable reading", () => {
  const held = tmp("custody-sealed-birth-");
  const keysRoot = tmp("custody-sealed-birth-keys-");
  const custody = custodyHandlers(held, { keysRoot });
  const receipt = custody.birth("thesis", "julian");
  assert.equal(receipt.regime, "sealed", "the receipt names the regime");

  const dir = join(held, "thesis.zettel");
  const { baseJson, txns } = readDir(dir);
  assert.equal(txns.length, 1);
  const founding = txns[0]!;
  const env = parseAnyTxn(founding.json);
  assert.equal(env.tv, 2, "the founding transaction on disk is tv:2");
  if (env.tv !== 2) throw new Error("unreachable");

  const seatKey = keyFor("julian", keysRoot); // loads (never mints) the key birth used
  assert.equal(env.grant!.box, seatKey.box.publicKey, "the founder's box key is published in the clear");
  assert.deepEqual(env.grant!.keys, [seatKey.publicKey]);
  assert.deepEqual(env.mint!.parents, [], "epoch zero has no parents");
  assert.equal(Buffer.from(env.mint!.salt!, "base64url").length, 16, "the record salt is 16 bytes");
  assert.equal(env.wraps!.length, 1);
  assert.equal(env.wraps![0]!.epoch, founding.name, "epoch zero is named by the founding file (§4.1)");
  assert.equal(env.wraps![0]!.to, "julian");
  assert.equal(env.epoch, founding.name, "the founding half is sealed under epoch zero");

  // The base is SEALED (§6), under the same epoch, and unseals to the empty document.
  const sealed = parseSealedBase(baseJson);
  assert.notEqual(sealed, null, "base.json is a sealed base, not plaintext");
  assert.equal(sealed!.epoch, founding.name);
  const epochKey = heldEpochsFor(txns, "julian", keysRoot).get(founding.name)!;
  assert.equal(unsealBase({ epochKey, recordSalt: env.mint!.salt!, sealedBaseJson: baseJson }), serialize(emptyDocOf()));

  // The fold reads the regime and the salt off the founding transaction, never off a receipt.
  const cls = classifyRecord(txns);
  assert.equal(cls.kind, "signed");
  if (cls.kind !== "signed") throw new Error("unreachable");
  assert.equal(cls.founder, "julian");
  assert.equal(cls.regime, "sealed");
  assert.equal(cls.salt, env.mint!.salt);
  assert.equal(cls.quarantined.length, 0);
  assert.equal(cls.valid.size, 1);

  // And it READS: the one reader, with the keystore in reach, replays the ciphertext to exactly
  // the document a CLEAR birth of the same name would have produced. Sealing changes the bytes on
  // disk and nothing about the document they carry.
  const read = readRecord(dir, { keysRoot });
  assert.deepEqual(read.sealedAbsent, [], "the founder holds every epoch in the record");
  const clearHeld = tmp("custody-sealed-birth-clear-");
  custodyHandlers(clearHeld, { keysRoot }).birth("thesis", "julian", { clear: true });
  const clearRead = readRecord(join(clearHeld, "thesis.zettel"), { keysRoot });
  assert.equal(docDigest(read.doc), docDigest(clearRead.doc));
});

test("birth's `clear: true` births the tv:1 signed record, and names that regime", () => {
  const held = tmp("custody-clear-birth-");
  const keysRoot = tmp("custody-clear-birth-keys-");
  const custody = custodyHandlers(held, { keysRoot });
  const receipt = custody.birth("ledger", "julian");
  assert.equal(receipt.regime, "sealed");
  const clear = custody.birth("ledger-clear", "julian", { clear: true });
  assert.equal(clear.regime, "clear");
  assert.ok(clear.keyPath, "a clear birth is still SIGNED — the key-loss sentence stands");

  const { baseJson, txns } = readDir(join(held, "ledger-clear.zettel"));
  assert.equal((JSON.parse(txns[0]!.json) as { tv: unknown }).tv, 1);
  assert.equal(baseJson, serialize(emptyDocOf()), "a clear record's base is plaintext");
  assert.equal(parseSealedBase(baseJson), null);
  const cls = classifyRecord(txns);
  assert.equal(cls.kind === "signed" && cls.regime, "clear");

  // `unsigned: true` still wins: tv:0, no keystore touched for it.
  const unsigned = custody.birth("ledger-unsigned", "julian", { unsigned: true });
  assert.equal(unsigned.regime, "unsigned");
  assert.equal(
    (JSON.parse(readDir(join(held, "ledger-unsigned.zettel")).txns[0]!.json) as { tv: unknown }).tv,
    0,
  );
});

test("the default export of a sealed record copies the sealed bytes and proves them WITHOUT a key", () => {
  const held = tmp("custody-sealed-export-");
  const keysRoot = tmp("custody-sealed-export-keys-");
  custodyHandlers(held, { keysRoot }).birth("thesis", "julian");
  const dir = join(held, "thesis.zettel");

  // A host that holds the record's directory but NO key for it: the proof is byte-equality plus
  // count, so the export still lands and is still proved. A digest-of-reading proof would have
  // refused here, which is the whole point of the keyless proof (ruling 2).
  const keyless = custodyHandlers(held, { keysRoot: tmp("custody-sealed-export-nokeys-") });
  const dest = join(tmp("custody-sealed-export-dest-"), "thesis.zettel");
  const receipt = keyless.exportTo(dir, dest);
  assert.equal(receipt.txns, 1);
  assert.equal(receipt.plaintext, undefined, "a default export is not plaintext");
  assert.ok(!JSON.stringify(receipt).includes("plaintext:"), "and it does not claim to be a reading");

  const a = readDir(dir); const b = readDir(dest);
  assert.equal(a.baseJson, b.baseJson, "the sealed base is copied verbatim");
  assert.deepEqual(a.txns, b.txns, "every sealed txn is copied verbatim");
  assert.equal(classifyRecord(b.txns).kind === "signed" && (classifyRecord(b.txns) as { regime: string }).regime, "sealed");
});

test("a plaintext export is a reading, not a record — and says so", () => {
  const held = tmp("custody-plain-export-");
  const keysRoot = tmp("custody-plain-export-keys-");
  const custody = custodyHandlers(held, { keysRoot });
  custody.birth("thesis", "julian");
  const dir = join(held, "thesis.zettel");
  const dest = join(tmp("custody-plain-export-dest-"), "thesis.zettel");

  const receipt = custody.exportTo(dir, dest, { clear: true });
  assert.equal(receipt.plaintext, true);
  assert.ok(JSON.stringify(receipt).includes(PLAINTEXT_EXPORT_SENTENCE), "the sentence rides in the receipt, verbatim");
  assert.equal(receipt.txns, 1);

  const { baseJson, txns } = readDir(dest);
  assert.equal(baseJson, serialize(emptyDocOf()), "the base is written as its plaintext");
  assert.equal(parseSealedBase(baseJson), null);
  const env = parseAnyTxn(txns[0]!.json);
  assert.equal(env.tv, 1, "each transaction is the tv:1 SHAPE");
  if (env.tv !== 1) throw new Error("unreachable");
  assert.equal(env.sig, undefined, "with no signature: it would not verify over plaintext");

  // "It cannot be re-shared or re-imported": the fold does not see a signed record here.
  assert.notEqual(classifyRecord(txns).kind, "signed", "a plaintext export is never a chain");
});

test("`clear: true` on a record that was never sealed is just an export — no reading claim", () => {
  const held = tmp("custody-plain-on-clear-");
  const keysRoot = tmp("custody-plain-on-clear-keys-");
  const custody = custodyHandlers(held, { keysRoot });
  custody.birth("ledger", "julian", { clear: true });
  const dir = join(held, "ledger.zettel");
  const dest = join(tmp("custody-plain-on-clear-dest-"), "ledger.zettel");

  const receipt = custody.exportTo(dir, dest, { clear: true });
  assert.equal(receipt.plaintext, undefined, "nothing was unsealed, so nothing is a reading");
  assert.ok(!JSON.stringify(receipt).includes(PLAINTEXT_EXPORT_SENTENCE));
  const a = readDir(dir); const b = readDir(dest);
  assert.equal(a.baseJson, b.baseJson);
  assert.deepEqual(a.txns, b.txns, "a clear record exports verbatim, flag or no flag");
});

test("a plaintext export refuses when this terminal holds no key", () => {
  const held = tmp("custody-plain-nokey-");
  const keysRoot = tmp("custody-plain-nokey-keys-");
  custodyHandlers(held, { keysRoot }).birth("thesis", "julian");
  const dir = join(held, "thesis.zettel");
  const keyless = custodyHandlers(held, { keysRoot: tmp("custody-plain-nokey-none-") });
  const dest = join(tmp("custody-plain-nokey-dest-"), "thesis.zettel");
  assert.throws(() => keyless.exportTo(dir, dest, { clear: true }), new RegExp("holds no key for any of its seats"));
  assert.ok(!existsSync(dest), "the refused export planted nothing");
});

test("a DAMAGED sealed record still exports: the byte proof needs neither a key nor a live chain", () => {
  const held = tmp("custody-damaged-export-");
  const keysRoot = tmp("custody-damaged-export-keys-");
  const custody = custodyHandlers(held, { keysRoot });
  custody.birth("thesis", "julian");
  const dir = join(held, "thesis.zettel");

  // Grow the record by one sealed transaction, by hand: the doors do not seal until task 10, and
  // a one-file record whose only file is deleted classifies "unsigned" (nothing left to fold)
  // rather than "malformed-signed" — which is the class this test is about.
  const born = readDir(dir);
  const foundingName = born.txns[0]!.name;
  const founding = parseAnyTxn(born.txns[0]!.json);
  if (founding.tv !== 2) throw new Error("expected a sealed birth");
  const salt = founding.mint!.salt!;
  const epochKey = heldEpochsFor(born.txns, "julian", keysRoot).get(foundingName)!;
  const seatKey = keyFor("julian", keysRoot);
  const minted = new Client("julian", serialize(emptyDocOf()), []).append("a second line", "test/custody", 0);
  const mintedEnv = parseAnyTxn(minted.json);
  if (mintedEnv.tv !== 0) throw new Error("expected a tv:0 mint");
  writeTxn(dir, signSealedTxnFile(
    {
      name: minted.name,
      sealed: {
        epoch: foundingName,
        enc: sealContent({
          epochKey, recordSalt: salt, epochName: foundingName, fileName: minted.name,
          plaintext: sealedHalfOf({ meta: mintedEnv.meta, ops: mintedEnv.ops }),
        }),
      },
    },
    { agent: "julian", range: mintedEnv.range, seq: mintedEnv.seq, key: seatKey.publicKey },
    seatKey.privateKeyPem,
  ));

  // THE DAMAGE: the founding transaction is gone. The record now has no regime and no salt --
  // and a sealed base.json sitting on disk regardless.
  rmSync(join(dir, "txns", foundingName));
  assert.equal(classifyRecord(readDir(dir).txns).kind, "malformed-signed", "setup: a tampered birth");
  assert.notEqual(parseSealedBase(readDir(dir).baseJson), null, "setup: the base is still sealed");

  // The export still lands, and is still PROVED -- by bytes, which need no key and no chain. Under
  // a classification-keyed predicate this fell into the doc-digest branch, which builds no
  // unsealer and hands loadDoc a sealed base: a throw instead of a proof, on the one path this
  // module exists to preserve evidence for.
  const dest = join(tmp("custody-damaged-export-dest-"), "thesis.zettel");
  const receipt = custody.exportTo(dir, dest);
  assert.equal(receipt.txns, 1);
  assert.equal(receipt.plaintext, undefined);
  assert.match(receipt.digest, /^sha256:/);
  const a = readDir(dir); const b = readDir(dest);
  assert.equal(a.baseJson, b.baseJson);
  assert.deepEqual(a.txns, b.txns);

  // And a PLAINTEXT export of the same damage refuses rather than writing ciphertext under a
  // receipt that calls it a reading: there is no salt left to unseal anything with.
  const plainDest = join(tmp("custody-damaged-plain-dest-"), "thesis.zettel");
  assert.throws(() => custody.exportTo(dir, plainDest, { clear: true }), new RegExp(SEALED_WITHOUT_SALT));
  assert.ok(!existsSync(plainDest), "the refused export planted nothing");
});

for (const regime of ["unsigned", "clear", "sealed"] as const) test(`a ${regime} held birth carries an empty H1 in its founding transaction`, () => {
  const home = tmp("custody-headline-");
  const keysRoot = join(home, "keys");
  const held = join(home, "held");
  const custody = custodyHandlers(held, { keysRoot });
  custody.birth("headline", "julian", regime === "unsigned" ? { unsigned: true } : regime === "clear" ? { clear: true } : undefined);
  const dir = join(held, "headline.zettel");
  const reading = readRecord(dir, { keysRoot });
  const blocks = bodyReadings(reading.doc);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0]!.blockType, "heading");
  assert.equal(blocks[0]!.text, "");
  assert.equal(readDir(dir).txns.length, 1, "the headline is born, not appended after creation");
});

// An agent's first append into a freshly born record fills the empty founding headline rather
// than landing under it (the path `zettel_append` takes: Client.append on the record's own base +
// txns). Before this, every agent-authored record opened with an empty first row above its title.
test("a held birth's empty headline is filled by the first bare append, not preceded by it", () => {
  const home = tmp("custody-headline-append-");
  const held = join(home, "held");
  const custody = custodyHandlers(held);
  custody.birth("notes", "cc/agent", { unsigned: true });
  const dir = join(held, "notes.zettel");
  const { baseJson, txns } = readDir(dir);
  const client = new Client("cc/agent", baseJson, txns);
  writeTxn(dir, client.append("# guru-ui webapp performance\n\nWorking notes.", "append/mcp", 0));
  const blocks = bodyReadings(readRecord(dir).doc);
  assert.deepEqual(blocks.map((b) => [b.blockType, b.text]), [
    ["heading", "guru-ui webapp performance"],
    ["paragraph", "Working notes."],
  ]);
  assert.equal(readDir(dir).txns.length, 2, "birth plus one append; the headline was filled, not appended after");
});

// ---- birth admits the host's human seat (2026-09-14) ------------------------------------------
//
// "guru-ui webapp performance" was born by `cc/perf` through `zettel_create_record`, and its only
// member was `cc/perf`: every browser write from `julian` got "holds no granted key" and the page
// said Degraded with nothing saved. A record an agent opens on a person's host is one the person
// must be able to answer in, so a signed birth admits the host's human seat too -- unless the
// caller says `solo: true`. Julian's ruling: "Yes that seams like the right thing to do! unless
// explicitly overriden".

test("a clear birth by an agent admits the host's human seat: two txns, both authorized, receipt names both", () => {
  const held = tmp("custody-admit-clear-");
  const keysRoot = tmp("custody-admit-clear-keys-");
  const custody = custodyHandlers(held, { keysRoot, humanSeat: () => "julian" });
  const receipt = custody.birth("notes", "cc/x", { clear: true });
  assert.deepEqual(receipt.members, ["cc/x", "julian"], "creator first, then the admitted human");
  const { txns } = readDir(join(held, "notes.zettel"));
  assert.equal(txns.length, 2, "the founding self-grant, then the grant admitting the human");
  const cls = classifyRecord(txns);
  assert.equal(cls.kind, "signed");
  if (cls.kind !== "signed") throw new Error("unreachable");
  assert.equal(cls.founder, "cc/x");
  assert.equal(cls.quarantined.length, 0);
  assert.deepEqual(cls.authorized.get("cc/x"), [keyFor("cc/x", keysRoot).publicKey]);
  assert.deepEqual(cls.authorized.get("julian"), [keyFor("julian", keysRoot).publicKey]);
});

test("a sealed birth by an agent admits the host's human seat, wrapped so the human can read", () => {
  const held = tmp("custody-admit-sealed-");
  const keysRoot = tmp("custody-admit-sealed-keys-");
  const custody = custodyHandlers(held, { keysRoot, humanSeat: () => "julian" });
  const receipt = custody.birth("notes", "cc/x");
  assert.equal(receipt.regime, "sealed");
  assert.deepEqual(receipt.members, ["cc/x", "julian"]);
  const dir = join(held, "notes.zettel");
  const { txns } = readDir(dir);
  assert.equal(txns.length, 2);
  const cls = classifyRecord(txns);
  if (cls.kind !== "signed") throw new Error("expected a signed record");
  assert.equal(cls.quarantined.length, 0);
  assert.ok((cls.authorized.get("julian") ?? []).length === 1, "the human holds a granted key");
  // The human holds epoch zero -- the grant wrapped it to the human's box -- so the human reads.
  assert.equal(heldEpochsFor(txns, "julian", keysRoot).size, 1, "the human can open epoch zero");
  const read = readRecord(dir, { keysRoot });
  assert.deepEqual(read.sealedAbsent, []);
});

test("`solo: true` births the creator as the only member", () => {
  const held = tmp("custody-admit-solo-");
  const keysRoot = tmp("custody-admit-solo-keys-");
  const custody = custodyHandlers(held, { keysRoot, humanSeat: () => "julian" });
  const receipt = custody.birth("private", "cc/x", { solo: true });
  assert.deepEqual(receipt.members, ["cc/x"]);
  const { txns } = readDir(join(held, "private.zettel"));
  assert.equal(txns.length, 1);
  const cls = classifyRecord(txns);
  if (cls.kind !== "signed") throw new Error("expected a signed record");
  assert.equal(cls.authorized.has("julian"), false);
});

test("a birth BY the human seat admits nobody extra: one txn, one member", () => {
  const held = tmp("custody-admit-self-");
  const keysRoot = tmp("custody-admit-self-keys-");
  const custody = custodyHandlers(held, { keysRoot, humanSeat: () => "julian" });
  const receipt = custody.birth("mine", "julian");
  assert.deepEqual(receipt.members, ["julian"]);
  assert.equal(readDir(join(held, "mine.zettel")).txns.length, 1);
});

test("with no human seat known, a signed birth is exactly what it was: one txn, creator only", () => {
  const held = tmp("custody-admit-none-");
  const keysRoot = tmp("custody-admit-none-keys-");
  const custody = custodyHandlers(held, { keysRoot, humanSeat: () => null });
  const receipt = custody.birth("notes", "cc/x", { clear: true });
  assert.deepEqual(receipt.members, ["cc/x"]);
  assert.equal(readDir(join(held, "notes.zettel")).txns.length, 1);
  assert.ok(!existsSync(join(keysRoot, "julian.pem")), "no human key is minted for a human nobody named");
});

test("an unsigned birth has no grants, so it admits nobody and names no members", () => {
  const held = tmp("custody-admit-unsigned-");
  const keysRoot = tmp("custody-admit-unsigned-keys-");
  const custody = custodyHandlers(held, { keysRoot, humanSeat: () => "julian" });
  const receipt = custody.birth("plain", "cc/x", { unsigned: true });
  assert.equal(receipt.members, undefined);
  assert.equal(readDir(join(held, "plain.zettel")).txns.length, 1);
  assert.ok(!existsSync(join(keysRoot, "julian.pem")), "unsigned touches no keystore");
});


test("one seat births 1000 clear records with distinct signed identities", () => {
  const held = tmp("custody-clear-unique-");
  const keysRoot = tmp("custody-clear-unique-keys-");
  try {
    const custody = custodyHandlers(held, { keysRoot });
    const ids = new Set<string>();
    for (let i = 0; i < 1000; i++) {
      custody.birth(`record-${i}`, "julian", { clear: true });
      const { txns } = readDir(join(held, `record-${i}.zettel`));
      const id = recordIdOf(txns);
      assert.ok(id);
      assert.ok(!ids.has(id), `birth ${i} reused a record ID`);
      ids.add(id);
      const cls = classifyRecord(txns);
      assert.equal(cls.kind, "signed");
      if (cls.kind !== "signed") throw new Error("expected signed birth");
      assert.equal(cls.regime, "clear");
      assert.equal(Buffer.from(cls.salt ?? "", "base64url").length, 16);
      assert.equal(cls.quarantined.length, 0);
    }
    assert.equal(ids.size, 1000);
  } finally {
    rmSync(held, { recursive: true, force: true });
    rmSync(keysRoot, { recursive: true, force: true });
  }
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, classifyRecord, mintKeypair, signTxnFile } from "@zettel/collaboration";
import { custodyHandlers } from "../src/custody.ts";
import { readDir, writeTxn } from "../src/doc-io.ts";
import { keyFor } from "../src/keystore.ts";
import { grantAtDoor, noKeySentence, writeAtDoor } from "../src/identity-door.ts";
import { acceptTxn } from "../src/txn-door.ts";
import { relayHandlers } from "../src/relay-handlers.ts";

// THE REAL POST /txn DOOR, UNIT-TESTED (spec §4/§5). Plumbing (is the hook called, does its
// answer land) is butler's job (tools/butler/test/txn-door.test.ts, a fake acceptor). This file
// is the real function: given a record on disk and a posted body, does `acceptTxn(keysRoot)`
// answer the RIGHT thing.

const tmp = (label: string): string => realpathSync(mkdtempSync(join(tmpdir(), label)));

test("an unsigned record's posted body passes through VERBATIM, regardless of shape", () => {
  const held = tmp("txn-door-unsigned-");
  const keysRoot = tmp("txn-door-unsigned-keys-"); // present but irrelevant -- record is unsigned
  const custody = custodyHandlers(held); // no keysRoot: unsigned birth
  custody.birth("notebook", "julian");
  const dir = join(held, "notebook.zettel");
  assert.equal(classifyRecord(readDir(dir).txns).kind, "unsigned");

  const door = acceptTxn(keysRoot);
  // Even nonsense (not a real envelope at all) passes through unchanged -- an unsigned
  // record's write path is untouched by this door, full stop.
  const nonsense = "not even json";
  assert.deepEqual(door(dir, "julian.99-100.json", nonsense), { ok: true, bytes: nonsense });

  const { baseJson, txns } = readDir(dir);
  const minted = new Client("julian", baseJson, txns).append("hello", "cli", 0);
  assert.deepEqual(door(dir, minted.name, minted.json), { ok: true, bytes: minted.json });
});

// `clear: true` DELIBERATELY, AND PERMANENTLY (task 10's ruling). Birth SEALS by default (spec
// §0.5) and the doors now seal — this file is the CLEAR door's file, and every fixture below is
// about the tv:1 chain in so many words: a tv:0 post upgraded to tv:1, a tampered tv:1 signature,
// a foreign-key tv:1, a tv:1 grant body's rank rule, a frontier proved with hand-signed tv:1
// files. Each also builds its carrier with `new Client(seat, baseJson, txns)` over the
// directory's OWN bytes, which on a sealed record are ciphertext a Client refuses by name. The
// sealed twin of every claim here that has one lives in `sealed-doors.test.ts`; flipping these
// would not strengthen them, it would replace them with a different test wearing their name.
test("a tv:0 post into a signed record is UPGRADED: signed with the poster's already-authorized key, chain-valid on disk", () => {
  const held = tmp("txn-door-upgrade-");
  const keysRoot = tmp("txn-door-upgrade-keys-");
  const custody = custodyHandlers(held, { keysRoot });
  custody.birth("notebook", "julian", { clear: true }); // signed birth; julian is the founder
  const dir = join(held, "notebook.zettel");
  const before = classifyRecord(readDir(dir).txns);
  assert.equal(before.kind, "signed");

  const { baseJson, txns } = readDir(dir);
  const minted = new Client("julian", baseJson, txns).append("hello from julian", "cli", 0);
  assert.equal((JSON.parse(minted.json) as { tv: unknown }).tv, 0, "posted as tv:0, exactly what a wire caller sends");

  const door = acceptTxn(keysRoot);
  const decision = door(dir, minted.name, minted.json);
  assert.equal(decision.ok, true);
  if (!decision.ok) throw new Error("unreachable");
  const upgraded = JSON.parse(decision.bytes) as { tv: unknown; key: unknown; sig: unknown };
  assert.equal(upgraded.tv, 1, "upgraded to a signed tv:1 envelope");
  assert.equal(upgraded.key, keyFor("julian", keysRoot).publicKey);
  assert.equal(typeof upgraded.sig, "string");

  // Land it, and prove the record READS chain-valid, not merely that the door claims so.
  writeTxn(dir, { name: minted.name, json: decision.bytes });
  const after = classifyRecord(readDir(dir).txns);
  assert.equal(after.kind, "signed");
  if (after.kind !== "signed") throw new Error("unreachable");
  assert.equal(after.quarantined.length, 0);
  assert.equal(after.valid.size, 2, "birth + the upgraded write, both chain-valid");
});

test("a tv:0 post from an ungranted seat is refused, naming zettel_grant", () => {
  const held = tmp("txn-door-ungranted-");
  const keysRoot = tmp("txn-door-ungranted-keys-");
  const custody = custodyHandlers(held, { keysRoot });
  custody.birth("notebook", "julian", { clear: true }); // only julian is granted
  const dir = join(held, "notebook.zettel");

  const { baseJson, txns } = readDir(dir);
  // "nik" was never granted anything in this record.
  const minted = new Client("nik", baseJson, txns).append("an impostor's line", "cli", 0);

  // UNIFORM DOOR VOICE (task-7 controller ruling): this door prefixes every refusal `refused: `,
  // matching the relay's own spam gate convention, so the SAME sentence reads byte-identical
  // whichever door refused it.
  const door = acceptTxn(keysRoot);
  assert.deepEqual(door(dir, minted.name, minted.json), { ok: false, refusal: `refused: ${noKeySentence("nik")}` });

  // Refused, so nothing landed -- the record is exactly as the birth left it.
  assert.equal(readDir(dir).txns.length, 1);
});

test("a tampered tv:1 post is refused: the signature no longer verifies", () => {
  const held = tmp("txn-door-tamper-");
  const keysRoot = tmp("txn-door-tamper-keys-");
  const custody = custodyHandlers(held, { keysRoot });
  custody.birth("notebook", "julian", { clear: true });
  const dir = join(held, "notebook.zettel");

  const { baseJson, txns } = readDir(dir);
  const founderKey = keyFor("julian", keysRoot);
  const minted = new Client("julian", baseJson, txns).append("the real line", "cli", 0);
  const signed = signTxnFile(minted, { key: founderKey.publicKey }, founderKey.privateKeyPem);
  assert.equal((JSON.parse(signed.json) as { tv: unknown }).tv, 1);

  // Flip one visible character in the signed payload -- the sig no longer matches these bytes.
  const tampered = { ...signed, json: signed.json.replace("the real line", "the REAL line") };
  assert.notEqual(tampered.json, signed.json);

  const door = acceptTxn(keysRoot);
  const decision = door(dir, tampered.name, tampered.json);
  assert.equal(decision.ok, false);
  if (decision.ok) throw new Error("unreachable");
  assert.match(decision.refusal, /does not chain-validate/);

  assert.equal(readDir(dir).txns.length, 1, "refused, so nothing landed");
});

test("a tv:1 post signed with a foreign (never-granted) key is refused, even though the signature itself verifies", () => {
  const held = tmp("txn-door-foreign-");
  const keysRoot = tmp("txn-door-foreign-keys-");
  const custody = custodyHandlers(held, { keysRoot });
  custody.birth("notebook", "julian", { clear: true });
  const dir = join(held, "notebook.zettel");

  const { baseJson, txns } = readDir(dir);
  const foreign = mintKeypair(); // a real keypair, but never granted in this record
  const minted = new Client("julian", baseJson, txns).append("signed by a stranger", "cli", 0);
  const signed = signTxnFile(minted, { key: foreign.publicKey }, foreign.privateKeyPem);

  const door = acceptTxn(keysRoot);
  const decision = door(dir, signed.name, signed.json);
  // UNIFORM DOOR VOICE (task-7 controller ruling): `refused: ` prefix, same as the relay's gate.
  assert.deepEqual(decision, { ok: false, refusal: `refused: ${noKeySentence("julian")}` });
});

test("Ruling 12: a tv:0 post whose ?name= disagrees with its own envelope's agent.range is refused, naming both values — the reviewer's exact probe", () => {
  const held = tmp("txn-door-filename-mismatch-tv0-");
  const keysRoot = tmp("txn-door-filename-mismatch-tv0-keys-");
  const custody = custodyHandlers(held, { keysRoot });
  custody.birth("notebook", "julian", { clear: true }); // only julian is granted
  const dir = join(held, "notebook.zettel");

  const { baseJson, txns } = readDir(dir);
  // A body genuinely authored and signed-at-the-door-eligible as julian (the founder, granted) —
  // but POSTed under a filename that claims to be nik's. Before Ruling 12's fix this authorized
  // correctly (julian holds a key) and landed signed, polluting nik's counter ledger with a
  // range nik never wrote and was never even granted.
  const minted = new Client("julian", baseJson, txns).append("julian's real line", "cli", 0);
  const impostorName = "nik.1-22.json";
  assert.notEqual(minted.name, impostorName);

  const door = acceptTxn(keysRoot);
  const decision = door(dir, impostorName, minted.json);
  assert.equal(decision.ok, false);
  if (decision.ok) throw new Error("unreachable");
  assert.match(decision.refusal, /does not match its envelope's/);
  assert.ok(decision.refusal.includes(impostorName), `refusal must name the posted name: ${decision.refusal}`);
  assert.ok(decision.refusal.includes(minted.name), `refusal must name the envelope's own expected name: ${decision.refusal}`);

  // Refused, so nothing landed under EITHER name — the record is exactly as the birth left it.
  assert.equal(readDir(dir).txns.length, 1);
});

test("Ruling 12: a valid tv:1 post whose filename disagrees with its own envelope is refused, not merely re-verified", () => {
  const held = tmp("txn-door-filename-mismatch-tv1-");
  const keysRoot = tmp("txn-door-filename-mismatch-tv1-keys-");
  const custody = custodyHandlers(held, { keysRoot });
  custody.birth("notebook", "julian", { clear: true });
  const dir = join(held, "notebook.zettel");

  const { baseJson, txns } = readDir(dir);
  const founderKey = keyFor("julian", keysRoot);
  const minted = new Client("julian", baseJson, txns).append("a genuinely valid line", "cli", 0);
  const signed = signTxnFile(minted, { key: founderKey.publicKey }, founderKey.privateKeyPem);
  const impostorName = "nik.1-22.json";

  const door = acceptTxn(keysRoot);
  const decision = door(dir, impostorName, signed.json); // the SAME valid bytes, a different name
  assert.equal(decision.ok, false);
  if (decision.ok) throw new Error("unreachable");
  assert.match(decision.refusal, /does not match its envelope's/);

  // Confirm the SAME bytes under their OWN name still pass — proves the refusal above is about
  // the name, not some incidental change to the bytes.
  assert.equal(door(dir, signed.name, signed.json).ok, true);
});

test("a signed record with its birth deleted (malformed-signed) refuses every write, naming the denial", () => {
  const held = tmp("txn-door-malformed-");
  const keysRoot = tmp("txn-door-malformed-keys-");
  const custody = custodyHandlers(held, { keysRoot });
  custody.birth("notebook", "julian", { clear: true });
  const dir = join(held, "notebook.zettel");

  const { baseJson, txns } = readDir(dir);
  const founderKey = keyFor("julian", keysRoot);
  const minted = new Client("julian", baseJson, txns).append("a second line", "cli", 0);
  const signed = signTxnFile(minted, { key: founderKey.publicKey }, founderKey.privateKeyPem);
  writeTxn(dir, signed);

  // The one sanctioned direct-file touch: simulate a tampered/deleted birth by removing the
  // founding txn file, leaving a non-founding tv:1 file behind.
  rmSync(join(dir, "txns", txns[0]!.name));
  const cls = classifyRecord(readDir(dir).txns);
  assert.equal(cls.kind, "malformed-signed");

  const door = acceptTxn(keysRoot);
  const another = new Client("julian", baseJson).append("would-be third line", "cli", 0);
  const decision = door(dir, another.name, another.json);
  assert.equal(decision.ok, false);
  if (decision.ok) throw new Error("unreachable");
  assert.match(decision.refusal, /no live signed trust chain/);
});

// M1 (final review): a grant-SHAPED tv:1 body posted to `POST /txn` used to answer 201 for a
// §3a-rule-violating grant -- signature and authorized-key both check out, but nothing inspected
// `env.grant` itself, so a rank-violating (or self-granting, or multi-key, or key-reassigning)
// grant landed as permanently-quarantined landfill under a misleadingly successful receipt. Held
// to the SAME rules `grantAtDoor`'s HTTP grant route refuses with (`checkGrantRules`,
// identity-door.ts), with the SAME sentences.
test("M1: a rank-violating tv:1 grant BODY posted to POST /txn is refused with the rank sentence, not landed as 201 landfill", () => {
  const held = tmp("txn-door-grant-rank-");
  const keysRoot = tmp("txn-door-grant-rank-keys-");
  const custody = custodyHandlers(held, { keysRoot });
  custody.birth("notebook", "julian", { clear: true }); // julian is the founder
  const dir = join(held, "notebook.zettel");

  // Admit "nik" as an ordinary (non-founder) member -- written straight to disk (this test is
  // about `acceptTxn`, not `grantAtDoor`) so nik holds a real, authorized key to sign with.
  const founderKey = keyFor("julian", keysRoot);
  const nikKey = keyFor("nik", keysRoot);
  const { baseJson, txns } = readDir(dir);
  const grantCarrier = new Client("julian", baseJson, txns).append(".", "test", 0);
  const grantSigned = signTxnFile(
    grantCarrier, { key: founderKey.publicKey, grant: { seat: "nik", keys: [nikKey.publicKey] } }, founderKey.privateKeyPem,
  );
  writeTxn(dir, grantSigned);
  assert.equal(classifyRecord(readDir(dir).txns).kind, "signed");

  // nik -- a granted MEMBER, not the founder -- signs a grant admitting "zz". "zz" sorts ABOVE
  // "nik", and only the founder is exempt from the rank rule (spec §3a rule 1).
  const { baseJson: b2, txns: t2 } = readDir(dir);
  const badCarrier = new Client("nik", b2, t2).append(".", "test", 0);
  const badGrant = signTxnFile(
    badCarrier, { key: nikKey.publicKey, grant: { seat: "zz", keys: [mintKeypair().publicKey] } }, nikKey.privateKeyPem,
  );

  const door = acceptTxn(keysRoot);
  const decision = door(dir, badGrant.name, badGrant.json);
  assert.equal(decision.ok, false);
  if (decision.ok) throw new Error("unreachable");
  assert.match(decision.refusal, /rank rule|does not sort strictly below/);

  // The door itself never writes -- confirming the record is exactly as the legit grant left it
  // (birth + the one legit grant, nothing more) documents that this test's own actions performed
  // no side-effecting write either.
  assert.equal(readDir(dir).txns.length, 2);
});

// THE FRONTIER (spec §5): "doors still refuse ... at both doors." Key authorization alone
// answers "is this seat currently granted at all," which says nothing about a REVOKED seat's
// writes above the revoker's frontier -- a property of classifying the arriving file TOGETHER
// WITH the existing set (`classifyRecord`'s own job), not of current authorization. Mirrors the
// relay's spam gate (relay-handlers.ts's `txnPost`), which already enforces this identical rule.
test("the frontier: an above-frontier tv:1 arrival is refused at the door (verbatim fold reason), an at-frontier one still lands", () => {
  const held = tmp("txn-door-frontier-");
  const keysRoot = tmp("txn-door-frontier-keys-");
  const custody = custodyHandlers(held, { keysRoot });
  custody.birth("notebook", "julian", { clear: true });
  const dir = join(held, "notebook.zettel");

  const founderKey = keyFor("julian", keysRoot);
  const nikKey = keyFor("nik", keysRoot);

  const { baseJson, txns } = readDir(dir);
  const grantCarrier = new Client("julian", baseJson, txns).append(".", "test", 0);
  const grantSigned = signTxnFile(
    grantCarrier, { key: founderKey.publicKey, grant: { seat: "nik", keys: [nikKey.publicKey] } }, founderKey.privateKeyPem,
  );
  writeTxn(dir, grantSigned);

  // julian revokes nik at frontier 5 -- the revoker's own claim (spec §5), never verified.
  const { baseJson: b2, txns: t2 } = readDir(dir);
  const revokeCarrier = new Client("julian", b2, t2).append(".", "test", 0);
  const revokeSigned = signTxnFile(
    revokeCarrier, { key: founderKey.publicKey, revoke: { grant: grantSigned.name, frontier: 5 } }, founderKey.privateKeyPem,
  );
  writeTxn(dir, revokeSigned);

  const before = readDir(dir);
  assert.equal(classifyRecord(before.txns).kind, "signed");
  const door = acceptTxn(keysRoot);

  const writeAt = (range: string, name: string, text: string): { name: string; json: string } => {
    const f = new Client("nik", before.baseJson, before.txns).append(text, "test", 0);
    const edited = f.json.replace(/"range":"[^"]*"/, `"range":"${range}"`);
    return signTxnFile({ name, json: edited }, { key: nikKey.publicKey }, nikKey.privateKeyPem);
  };

  // ABOVE the frontier -- arriving fresh at the door (never landed by any other means, exactly
  // the shape a sync fetch hands it): refused, never written.
  const above = writeAt("6-6", "nik.6-6.json", "above the frontier");
  const decision = door(dir, above.name, above.json);
  assert.equal(decision.ok, false);
  if (decision.ok) throw new Error("unreachable");
  // Task-1's exact fragment, quoted verbatim -- never paraphrased.
  assert.match(decision.refusal, /revoked at frontier 5: range ends above it/);
  assert.equal(readDir(dir).txns.length, before.txns.length, "refused, so nothing landed");

  // AT the frontier -- still valid forever, every replica, every arrival order (spec §5).
  const atFrontier = writeAt("0-5", "nik.0-5.json", "at the frontier");
  const okDecision = door(dir, atFrontier.name, atFrontier.json);
  assert.equal(okDecision.ok, true);
});

// TASK 7's CONTROLLER RULING (deferred from task 4's review): the host door and the relay's spam
// gate must refuse the SAME above-frontier arrival with BYTE-IDENTICAL text, `refused: ` prefix
// and all -- one uniform door voice, never two independently-drifting refusal ladders. Built from
// ONE fixture (the SAME base + founding + grant + revoke bytes), landed on disk for the host door
// and seeded into an independently-created mailbox for the relay, so this is a fair comparison of
// the TWO doors' own wrapping, not of two differently-built inputs.
test(
  "BOTH DOORS: the identical above-frontier arrival is refused with byte-identical text at the host door and the relay's spam gate; an at-frontier arrival still lands at both",
  () => {
    const held = tmp("txn-door-both-doors-");
    const keysRoot = tmp("txn-door-both-doors-keys-");
    const custody = custodyHandlers(held, { keysRoot });
    custody.birth("notebook", "julian", { clear: true });
    const dir = join(held, "notebook.zettel");

    const founderKey = keyFor("julian", keysRoot);
    const nikKey = keyFor("nik", keysRoot);

    const founding = readDir(dir).txns;
    assert.equal(founding.length, 1, "fixture sanity: exactly the founding txn so far");

    const { baseJson, txns } = readDir(dir);
    const grantCarrier = new Client("julian", baseJson, txns).append(".", "test", 0);
    const grantSigned = signTxnFile(
      grantCarrier, { key: founderKey.publicKey, grant: { seat: "nik", keys: [nikKey.publicKey] } }, founderKey.privateKeyPem,
    );
    writeTxn(dir, grantSigned);

    const { baseJson: b2, txns: t2 } = readDir(dir);
    const revokeCarrier = new Client("julian", b2, t2).append(".", "test", 0);
    const revokeSigned = signTxnFile(
      revokeCarrier, { key: founderKey.publicKey, revoke: { grant: grantSigned.name, frontier: 5 } }, founderKey.privateKeyPem,
    );
    writeTxn(dir, revokeSigned);

    const { baseJson: b3, txns: t3 } = readDir(dir);
    const writeAt = (range: string, name: string, text: string): { name: string; json: string } => {
      const f = new Client("nik", b3, t3).append(text, "test", 0);
      const edited = f.json.replace(/"range":"[^"]*"/, `"range":"${range}"`);
      return signTxnFile({ name, json: edited }, { key: nikKey.publicKey }, nikKey.privateKeyPem);
    };
    const above = writeAt("6-6", "nik.6-6.json", "above the frontier, both doors");
    const atFrontier = writeAt("0-5", "nik.0-5.json", "at the frontier, both doors");

    // HOST DOOR: the fixture is already landed on disk (founding + grant + revoke).
    const hostDoor = acceptTxn(keysRoot);
    const hostAbove = hostDoor(dir, above.name, above.json);
    assert.equal(hostAbove.ok, false);
    if (hostAbove.ok) throw new Error("unreachable");

    // RELAY: an independently-created mailbox carrying the IDENTICAL bytes -- same base, same
    // founding, same grant, same revoke -- so the fold folds the SAME set either way.
    const relay = relayHandlers(tmp("txn-door-both-doors-relay-"));
    const created = relay.create({ base: baseJson, founding: { name: founding[0]!.name, json: founding[0]!.json } }) as
      { status: number; body: { recordId: string } };
    assert.equal(created.status, 201);
    const recordId = created.body.recordId;
    assert.equal(relay.txnPost(recordId, { name: grantSigned.name, json: grantSigned.json }).status, 201);
    assert.equal(relay.txnPost(recordId, { name: revokeSigned.name, json: revokeSigned.json }).status, 201);
    const relayAbove = relay.txnPost(recordId, { name: above.name, json: above.json }) as
      { status: number; body: { error: string } };
    assert.equal(relayAbove.status, 403);

    // THE POINT OF THIS TEST: byte-identical refusal text at both doors, carrying the fold's
    // frontier fragment (task-1's exact wording).
    assert.equal(hostAbove.refusal, relayAbove.body.error, "the two doors must speak with one voice");
    assert.match(hostAbove.refusal, /^refused: /);
    assert.match(hostAbove.refusal, /revoked at frontier 5: range ends above it/);

    // AT the frontier still lands at BOTH doors.
    const hostAtFrontier = hostDoor(dir, atFrontier.name, atFrontier.json);
    assert.equal(hostAtFrontier.ok, true);
    const relayAtFrontier = relay.txnPost(recordId, { name: atFrontier.name, json: atFrontier.json });
    assert.equal(relayAtFrontier.status, 201);
  },
);

// The grant ROUTE's own behavior is unaffected by M1's fix: `checkGrantRules` is a new, separate
// function that `grantAtDoor` does not call (see its own comment in identity-door.ts). Proven
// directly: the identical rank-violating grant, submitted through `grantAtDoor` itself, refuses
// with the same sentence it always has.
test("M1: grantAtDoor's own rank-rule refusal is unaffected by the new POST /txn grant check", () => {
  const held = tmp("txn-door-grant-route-unaffected-");
  const keysRoot = tmp("txn-door-grant-route-unaffected-keys-");
  const custody = custodyHandlers(held, { keysRoot });
  custody.birth("notebook", "julian", { clear: true });
  const dir = join(held, "notebook.zettel");

  const founderKey = keyFor("julian", keysRoot);
  const nikKey = keyFor("nik", keysRoot);
  const { baseJson, txns } = readDir(dir);
  const grantCarrier = new Client("julian", baseJson, txns).append(".", "test", 0);
  const grantSigned = signTxnFile(
    grantCarrier, { key: founderKey.publicKey, grant: { seat: "nik", keys: [nikKey.publicKey] } }, founderKey.privateKeyPem,
  );
  writeTxn(dir, grantSigned);

  const ctx = { resolveDir: (name: string) => (name === "notebook" ? { dir } : null) };
  const result = grantAtDoor(ctx, keysRoot)({ record: "notebook", seat: "nik", grantee: "zz" });
  assert.equal(result.ok, false);
  if (result.ok) throw new Error("unreachable");
  assert.match(result.refusal, /rank rule|does not sort strictly below/);
});

// I2 (final review): the `tv:0` branch used to SIGN the posted bytes and `return` immediately,
// entirely skipping the frontier check below it -- so a REVOKED seat's above-frontier write
// (still `authorized`; revocation never strips a seat from that map, only bounds its FUTURE
// writes) landed a 201 and sat on disk as permanently-quarantined landfill, re-offered to the
// relay on every sync round. Mirrors "the frontier" tv:1 test above, but posts UNSIGNED (tv:0)
// bytes -- exactly what a wire caller sends -- to prove the door's own signing step no longer
// lets it slip past the check the tv:1 branch already ran.
test("I2: a tv:0 post from a REVOKED seat, above the frontier, is refused at the door -- never signed-then-landed as landfill", () => {
  const held = tmp("txn-door-i2-tv0-frontier-");
  const keysRoot = tmp("txn-door-i2-tv0-frontier-keys-");
  const custody = custodyHandlers(held, { keysRoot });
  custody.birth("notebook", "julian", { clear: true });
  const dir = join(held, "notebook.zettel");

  const founderKey = keyFor("julian", keysRoot);
  const nikKey = keyFor("nik", keysRoot);

  const { baseJson, txns } = readDir(dir);
  const grantCarrier = new Client("julian", baseJson, txns).append(".", "test", 0);
  const grantSigned = signTxnFile(
    grantCarrier, { key: founderKey.publicKey, grant: { seat: "nik", keys: [nikKey.publicKey] } }, founderKey.privateKeyPem,
  );
  writeTxn(dir, grantSigned);

  // julian revokes nik at frontier 5 -- the revoker's own claim (spec §5).
  const { baseJson: b2, txns: t2 } = readDir(dir);
  const revokeCarrier = new Client("julian", b2, t2).append(".", "test", 0);
  const revokeSigned = signTxnFile(
    revokeCarrier, { key: founderKey.publicKey, revoke: { grant: grantSigned.name, frontier: 5 } }, founderKey.privateKeyPem,
  );
  writeTxn(dir, revokeSigned);

  const before = readDir(dir);
  const cls = classifyRecord(before.txns);
  assert.equal(cls.kind, "signed");
  if (cls.kind !== "signed") throw new Error("unreachable");
  // Confirms the review's own premise: revocation does NOT strip the seat from `authorized`.
  assert.ok((cls.authorized.get("nik") ?? []).length > 0, "a revoked seat is still in `authorized`");

  // Nik posts an UNSIGNED (tv:0) body, above the frontier -- exactly what a wire caller sends.
  const minted = new Client("nik", before.baseJson, before.txns).append("above the frontier, tv:0", "test", 0);
  const aboveName = "nik.6-6.json";
  const aboveJson = minted.json.replace(/"range":"[^"]*"/, `"range":"6-6"`);
  assert.equal((JSON.parse(aboveJson) as { tv: unknown }).tv, 0, "posted as tv:0");

  const door = acceptTxn(keysRoot);
  const decision = door(dir, aboveName, aboveJson);
  assert.equal(decision.ok, false);
  if (decision.ok) throw new Error("unreachable");
  assert.match(decision.refusal, /revoked at frontier 5: range ends above it/);
  assert.equal(readDir(dir).txns.length, before.txns.length, "refused, so nothing landed -- not even signed-then-quarantined");

  // AT the frontier still lands, tv:0, signed at the door -- the fix must not over-refuse.
  const atMinted = new Client("nik", before.baseJson, before.txns).append("at the frontier, tv:0", "test", 0);
  const atJson = atMinted.json.replace(/"range":"[^"]*"/, `"range":"0-5"`);
  const atDecision = door(dir, "nik.0-5.json", atJson);
  assert.equal(atDecision.ok, true);
});

// I2 (final review): `writeAtDoor` (identity-door.ts) -- the path EVERY MCP write tool takes --
// ran no set-level check at all: it tested `cls.authorized`, which a REVOKED seat still passes,
// and wrote straight to disk with no frontier check whatsoever.
test("I2: writeAtDoor refuses a REVOKED seat's above-frontier write with the fold's own reason; an at-frontier write still lands", () => {
  const held = tmp("txn-door-i2-writeatdoor-frontier-");
  const keysRoot = tmp("txn-door-i2-writeatdoor-frontier-keys-");
  const custody = custodyHandlers(held, { keysRoot });
  custody.birth("notebook", "julian", { clear: true });
  const dir = join(held, "notebook.zettel");

  const founderKey = keyFor("julian", keysRoot);
  const nikKey = keyFor("nik", keysRoot);

  const { baseJson, txns } = readDir(dir);
  const grantCarrier = new Client("julian", baseJson, txns).append(".", "test", 0);
  const grantSigned = signTxnFile(
    grantCarrier, { key: founderKey.publicKey, grant: { seat: "nik", keys: [nikKey.publicKey] } }, founderKey.privateKeyPem,
  );
  writeTxn(dir, grantSigned);

  const { baseJson: b2, txns: t2 } = readDir(dir);
  const revokeCarrier = new Client("julian", b2, t2).append(".", "test", 0);
  const revokeSigned = signTxnFile(
    revokeCarrier, { key: founderKey.publicKey, revoke: { grant: grantSigned.name, frontier: 5 } }, founderKey.privateKeyPem,
  );
  writeTxn(dir, revokeSigned);

  const before = readDir(dir);
  const cls = classifyRecord(before.txns);
  assert.equal(cls.kind, "signed");
  if (cls.kind !== "signed") throw new Error("unreachable");
  assert.ok((cls.authorized.get("nik") ?? []).length > 0, "a revoked seat is still in `authorized`");

  // `writeAtDoor` takes an already-minted carrier -- the SAME shape every MCP write tool hands
  // it (`Client.append`'s own output) -- forced above the frontier the identical way the tv:1
  // tests above do.
  const minted = new Client("nik", before.baseJson, before.txns).append("above the frontier, writeAtDoor", "test", 0);
  const aboveFile = { name: "nik.6-6.json", json: minted.json.replace(/"range":"[^"]*"/, `"range":"6-6"`) };

  assert.throws(
    () => writeAtDoor(dir, aboveFile, "nik", before.txns, { keysRoot }),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.match((err as Error).message, /revoked at frontier 5: range ends above it/);
      return true;
    },
  );
  assert.equal(readDir(dir).txns.length, before.txns.length, "refused, so nothing landed");

  // AT the frontier still lands -- the fix must not over-refuse.
  const atMinted = new Client("nik", before.baseJson, before.txns).append("at the frontier, writeAtDoor", "test", 0);
  const atFile = { name: "nik.0-5.json", json: atMinted.json.replace(/"range":"[^"]*"/, `"range":"0-5"`) };
  writeAtDoor(dir, atFile, "nik", before.txns, { keysRoot });
  const after = readDir(dir);
  assert.equal(after.txns.length, before.txns.length + 1);
  const afterCls = classifyRecord(after.txns);
  assert.equal(afterCls.kind, "signed");
  if (afterCls.kind !== "signed") throw new Error("unreachable");
  assert.equal(afterCls.quarantined.length, 0, `nothing should quarantine: ${JSON.stringify(afterCls.quarantined)}`);
});

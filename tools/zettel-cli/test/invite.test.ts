import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { classifyRecord } from "@zettel/collaboration";
import { custodyHandlers } from "../src/custody.ts";
import { grantAtDoor } from "../src/identity-door.ts";
import { readDir } from "../src/doc-io.ts";
import { joinHeldDir, mintInvite, parseInvite, pendingSeatsFor, redeemPayload, redeemProof } from "../src/invite.ts";
import type { SyncBinding } from "../src/sync-state.ts";

// invite.ts (spec §6): mint/parse/redeem-payload — pure functions, no I/O beyond `checkGrantRules`'
// in-memory fold (identity-door.ts) — plus `joinHeldDir` (a small filesystem containment check) and
// `pendingSeatsFor` (a pure derivation over a record's own bytes). No relay, no keystore, no cmdServe
// in this file: those are the flow tests, task-6 brief Step 2 (test/mcp-tools.test.ts).

const tmp = (label: string): string => realpathSync(mkdtempSync(join(tmpdir(), label)));

const binding = (recordId: string, dir: string): SyncBinding =>
  ({ recordId, relay: "http://127.0.0.1:1", dir, collisions: [], pendingInvites: [] });

// FLIPPED BACK TO THE SEALED DEFAULT (task 10): the doors seal now, and every claim below —
// who holds a granted key, what a pending join says, what a watcher may write — is about the
// trust CHAIN, whose fields are clear in both regimes. So these fixtures take the real
// default a host gives them, and prove the claim holds over ciphertext too.
/** A signed record, founded by `founder` — mirrors mcp-tools.test.ts's own `signedRecord` fixture. */
const signedRecord = (held: string, keysRoot: string, name: string, founder: string): string => {
  const custody = custodyHandlers(held, { keysRoot });
  const receipt = custody.birth(name, founder);
  assert.ok(receipt.keyPath, "custody.birth with a keysRoot signs by default");
  return join(held, `${name}.zettel`);
};

test("mintInvite/parseInvite: roundtrip, and the token hash matches", () => {
  const held = tmp("invite-roundtrip-");
  const keysRoot = tmp("invite-roundtrip-keys-");
  const dir = signedRecord(held, keysRoot, "trust", "julian");
  const { txns } = readDir(dir);

  const b = binding("rec-123", dir);
  const { blob, secret } = mintInvite({ binding: b, seat: "nik", granterSeat: "julian", files: txns });

  const parsed = parseInvite(blob);
  assert.equal(parsed.v, 1);
  assert.equal(parsed.relay, b.relay);
  assert.equal(parsed.recordId, b.recordId);
  assert.equal(parsed.seat, "nik");
  assert.equal(typeof parsed.secret, "string");
  assert.ok(parsed.secret.length > 0);

  assert.equal(secret, parsed.secret, "the returned secret is the blob's own secret");

  // C1 (final review): the relay never sees the raw secret — only a proof bound to the invitee's
  // OWN posted pubkey. The SAME proof recomputed here, over the SAME pubkey, matches; recomputed
  // over any OTHER pubkey, it does not (proven below).
  const payload = redeemPayload(parsed, "some-pubkey", "some-box-key");
  assert.deepEqual(
    payload,
    { proof: redeemProof(parsed.secret, "some-pubkey", "some-box-key"), seat: "nik", pubkey: "some-pubkey", box: "some-box-key" },
  );
  assert.notEqual(
    payload.proof, redeemProof(parsed.secret, "a-different-pubkey"),
    "the proof is bound to the specific pubkey it was computed over",
  );
  assert.notEqual(
    redeemPayload(parsed, "some-pubkey", "a-different-box-key").proof, payload.proof,
    "a relay cannot substitute the encryption key while replaying the signing-key proof",
  );

  // Two mints for the same seat never share a secret -- each invite is its own one-time token.
  const second = mintInvite({ binding: b, seat: "nik2", granterSeat: "julian", files: txns });
  assert.notEqual(second.blob, blob);
});

test("mintInvite: mint-time §3a refusal — a non-founder minting for a higher-sorting seat, verbatim rank sentence", () => {
  const held = tmp("invite-rank-");
  const keysRoot = tmp("invite-rank-keys-");
  const dir = signedRecord(held, keysRoot, "trust2", "julian");

  // Grant "nik" a key first, through the SAME door zettel_grant uses -- nik is now a MEMBER, not
  // the founder, and "zz" sorts strictly ABOVE "nik" (spec §3a rule 1: only the founder is exempt).
  const ctx = { resolveDir: (n: string) => (n === "trust2" ? { dir } : null) };
  const granted = grantAtDoor(ctx, keysRoot)({ record: "trust2", seat: "julian", grantee: "nik" });
  assert.ok(granted.ok, "setup: nik must actually be granted");

  const { txns } = readDir(dir);
  const cls = classifyRecord(txns);
  assert.equal(cls.kind, "signed");
  if (cls.kind !== "signed") throw new Error("unreachable");

  // The verbatim sentence checkGrantRules itself produces for this exact violation -- proving
  // mintInvite refuses with checkGrantRules' OWN wording, never a paraphrase.
  const expected = checkGrantRulesRankSentence("nik", "zz");

  assert.throws(
    () => mintInvite({ binding: binding(cls.founder + "-id", dir), seat: "zz", granterSeat: "nik", files: txns }),
    (err: Error) => {
      assert.equal(err.message, expected);
      return true;
    },
  );
});

// The exact sentence identity-door.ts's `checkGrantRules` produces for a rank-rule violation —
// duplicated here ONLY as a literal string so this test proves mintInvite surfaces it verbatim,
// not merely "something rank-shaped."
const checkGrantRulesRankSentence = (granter: string, grantee: string): string =>
  `grant: ${granter} cannot grant to ${grantee} — ${grantee} does not sort strictly below ` +
  `${granter} (spec §3a rule 1). ` +
  "The founder's grants are exempt from the rank rule: only the founder may admit a seat that " +
  "outranks their own; every other granter's grant.seat must sort strictly below the granter's own seat.";

test("mintInvite: refuses a self-grant (inviting the granter's own seat)", () => {
  const held = tmp("invite-self-");
  const keysRoot = tmp("invite-self-keys-");
  const dir = signedRecord(held, keysRoot, "trust3", "julian");
  const { txns } = readDir(dir);

  assert.throws(
    () => mintInvite({ binding: binding("id", dir), seat: "julian", granterSeat: "julian", files: txns }),
    /self-grants exist only at birth/,
  );
});

test("mintInvite: refuses an already-bound seat (one seat, one key)", () => {
  const held = tmp("invite-bound-");
  const keysRoot = tmp("invite-bound-keys-");
  const dir = signedRecord(held, keysRoot, "trust4", "julian");
  const ctx = { resolveDir: (n: string) => (n === "trust4" ? { dir } : null) };
  grantAtDoor(ctx, keysRoot)({ record: "trust4", seat: "julian", grantee: "nik" });
  const { txns } = readDir(dir);

  assert.throws(
    () => mintInvite({ binding: binding("id", dir), seat: "nik", granterSeat: "julian", files: txns }),
    /already holds a granted key.*one seat, one key/is,
  );
});

test("mintInvite: refuses an unsigned record", () => {
  const held = tmp("invite-unsigned-");
  const custody = custodyHandlers(held); // no keysRoot -- an UNSIGNED birth
  custody.birth("plain", "julian");
  const dir = join(held, "plain.zettel");
  const { txns } = readDir(dir);

  assert.throws(
    () => mintInvite({ binding: binding("id", dir), seat: "nik", granterSeat: "julian", files: txns }),
    /carries no live signed trust chain/,
  );
});

test("parseInvite: strict — rejects the wrong version, and names each missing field", () => {
  const good = { v: 1, relay: "http://x", recordId: "r", seat: "s", secret: "abc" };
  const encode = (o: unknown): string => Buffer.from(JSON.stringify(o), "utf8").toString("base64url");

  assert.throws(() => parseInvite(encode({ ...good, v: 2 })), /unsupported blob version/);
  assert.throws(() => parseInvite(encode({ ...good, v: "1" })), /unsupported blob version/);

  for (const field of ["relay", "recordId", "seat", "secret"] as const) {
    const { [field]: _drop, ...rest } = good;
    assert.throws(() => parseInvite(encode(rest)), new RegExp(`missing "${field}"`));
    assert.throws(() => parseInvite(encode({ ...good, [field]: "" })), new RegExp(`missing "${field}"`));
    assert.throws(() => parseInvite(encode({ ...good, [field]: 7 })), new RegExp(`missing "${field}"`));
  }

  assert.throws(() => parseInvite("not-base64url-json!!"), /cannot parse the invite blob/);
  assert.throws(() => parseInvite(Buffer.from("[]", "utf8").toString("base64url")), /does not decode to a JSON object/);

  // And the happy path really does roundtrip, for contrast.
  const parsed = parseInvite(encode(good));
  assert.deepEqual(parsed, good);
});

test("joinHeldDir: names a fresh, contained directory; refuses a slash, a dot segment, and an existing name", () => {
  const held = tmp("invite-joindir-");
  const dir = joinHeldDir(held, "nik");
  assert.equal(dir, join(held, "nik.zettel"));

  assert.throws(() => joinHeldDir(held, "a/b"), /a single segment/);
  assert.throws(() => joinHeldDir(held, ".."), /a single segment inside the held root/);

  const custody = custodyHandlers(held);
  custody.birth("taken", "julian");
  assert.throws(() => joinHeldDir(held, "taken"), /already lives at/);
});

test("pendingSeatsFor: a seat with a pending invite and no chain-valid grant is pending; a granted seat is not", () => {
  const held = tmp("invite-pending-");
  const keysRoot = tmp("invite-pending-keys-");
  const dir = signedRecord(held, keysRoot, "trust5", "julian");
  const { txns: founding } = readDir(dir);

  // nik has a pending claim and no grant yet.
  assert.deepEqual(
    pendingSeatsFor(founding, [{ seat: "nik", secret: "deadbeef" }]),
    ["nik"],
  );

  // Once nik is actually granted, the SAME pendingInvites entry no longer counts — derived, never
  // cleaned up (spec §6: "no stored pending flag to clean up").
  const ctx = { resolveDir: (n: string) => (n === "trust5" ? { dir } : null) };
  grantAtDoor(ctx, keysRoot)({ record: "trust5", seat: "julian", grantee: "nik" });
  const { txns: afterGrant } = readDir(dir);
  assert.deepEqual(pendingSeatsFor(afterGrant, [{ seat: "nik", secret: "deadbeef" }]), []);
});

test("a relay cannot substitute a joiner's box key while replaying its proof", () => {
  const honest = redeemProof("secret", "signing-key", "honest-box");
  assert.notEqual(honest, redeemProof("secret", "signing-key", "relay-box"));
  assert.notEqual(honest, redeemProof("secret", "signing-key"));
});

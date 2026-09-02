import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { defaultKeysRoot, hasKeyFor, keyFor } from "../src/keystore.ts";
import { boxRaw32, mintKeypair } from "@zettel/collaboration";

// ALWAYS a fresh temp keysRoot — never the real default (Task-7-slice-1 lesson: a test that
// touches `~/.local/share/zettel/keys` is a test that can poison a developer's real keystore).
const tmp = (label: string): string => realpathSync(mkdtempSync(join(tmpdir(), label)));

const modeOf = (path: string): number => statSync(path).mode & 0o777;

test("keyFor mints on first use, then loads the same identity on a second call", () => {
  const root = tmp("keystore-mint-");
  const minted = keyFor("julian", root);
  assert.equal(minted.path, join(root, "julian.pem"));
  assert.ok(existsSync(minted.path), "the private key landed on disk");
  assert.ok(minted.publicKey.length > 0);
  assert.ok(minted.privateKeyPem.includes("PRIVATE KEY"));

  const loaded = keyFor("julian", root);
  assert.equal(loaded.publicKey, minted.publicKey, "the same public key re-derives from the loaded PEM");
  assert.equal(loaded.privateKeyPem, minted.privateKeyPem, "the same private key material");
  assert.equal(loaded.path, minted.path);

  // No sidecar file: the public key is re-derived from the PEM, never stored separately.
  const siblings = existsSync(join(root, "julian.pub"));
  assert.ok(!siblings, "no `.pub` sidecar is written");
});

test("a slash seat nests as a directory, with dir 0700 and file 0600", () => {
  const root = tmp("keystore-nested-");
  const key = keyFor("cc/x", root);
  assert.equal(key.path, join(root, "cc", "x.pem"));
  assert.ok(existsSync(key.path));

  assert.equal(modeOf(key.path), 0o600, "the key file is mode 0600");
  assert.equal(modeOf(dirname(key.path)), 0o700, "every created directory is mode 0700");

  // Loading again from the nested path returns the identical key.
  const again = keyFor("cc/x", root);
  assert.equal(again.publicKey, key.publicKey);
  assert.equal(again.privateKeyPem, key.privateKeyPem);
});

test("defaultKeysRoot honors XDG_DATA_HOME and falls back to ~/.local/share", () => {
  assert.equal(defaultKeysRoot({ XDG_DATA_HOME: "/x/data" }), join("/x/data", "zettel", "keys"));
  assert.match(defaultKeysRoot({}), /\.local\/share\/zettel\/keys$/);
});

test("a corrupt PEM file refuses, names the path, and is never silently re-minted over", () => {
  const root = tmp("keystore-corrupt-");
  mkdirSync(root, { recursive: true });
  const path = join(root, "julian.pem");
  writeFileSync(path, "not a pem at all\n");

  assert.throws(() => keyFor("julian", root), (err: unknown) => {
    assert.ok(err instanceof Error);
    assert.match(err.message, /julian\.pem/, "the refusal names the path");
    return true;
  });

  // The file is untouched — evidence, not silently replaced by a fresh mint.
  assert.equal(readFileSync(path, "utf8"), "not a pem at all\n");
});

// The review's mandatory probe: `../evil`, `..`, `.`, and the empty seat all minted a PEM
// OUTSIDE keysRoot before the containment fix (`../evil` climbed out and minted a sibling
// `evil.pem`; `..` alone minted `<parent>.pem` next to keysRoot's own parent; `.` and `""` both
// normalized back to keysRoot and minted `<keysRoot>.pem` as its sibling). One test per probe —
// each gets its own isolated arena (never the shared OS tmpdir directly) so the "nothing was
// created" assertion cannot be polluted by an unrelated concurrent process, and a failure in one
// probe cannot mask another.
const probesOutsideKeysRoot = (seat: string): void => {
  const arena = tmp("keystore-traversal-");
  const root = join(arena, "keys");
  mkdirSync(root, { recursive: true });
  const beforeArena = readdirSync(arena).sort();

  assert.throws(
    () => keyFor(seat, root),
    /keystore: a seat names a key inside the keystore/,
    `seat ${JSON.stringify(seat)} must be refused, not minted`,
  );

  // Nothing landed anywhere under the arena (root's parent) — the review's probe showed stray
  // PEMs landing as siblings of keysRoot and even of keysRoot's own parent.
  assert.deepEqual(readdirSync(arena).sort(), beforeArena, "no stray file landed under the arena");
  // Nor inside keysRoot itself.
  assert.deepEqual(readdirSync(root), [], "nothing landed inside keysRoot either");
};

test('keyFor refuses "../evil" — it does not climb out of keysRoot and mint a sibling', () => {
  probesOutsideKeysRoot("../evil");
});

test('keyFor refuses ".." — it does not mint a file named after keysRoot\'s own parent', () => {
  probesOutsideKeysRoot("..");
});

test('keyFor refuses "." — it does not normalize back to keysRoot and mint a sibling', () => {
  probesOutsideKeysRoot(".");
});

test('keyFor refuses the empty seat — it does not normalize to keysRoot and mint a sibling', () => {
  probesOutsideKeysRoot("");
});

// I3 (final review): `hasKeyFor` is `keyFor`'s read-only sibling -- a caller that must answer
// "does this host already hold a key for this seat" without ever minting one as a side effect of
// asking (serve-verb.ts's `runCountersign`, guarding against minting a key under ANOTHER seat's
// name on a non-founder host).
test("hasKeyFor: false before any key exists, true after keyFor mints one, and never mints itself", () => {
  const root = tmp("keystore-haskeyfor-");
  assert.equal(hasKeyFor("julian", root), false, "nothing minted yet");
  assert.deepEqual(readdirSync(root), [], "hasKeyFor minted nothing");

  keyFor("julian", root);
  assert.equal(hasKeyFor("julian", root), true, "the file keyFor just minted is now visible");
  assert.equal(hasKeyFor("nik", root), false, "a DIFFERENT seat's key is still absent");
});

test("hasKeyFor: a slash seat, and every containment-refused seat, answer false rather than throw", () => {
  const root = tmp("keystore-haskeyfor-slash-");
  assert.equal(hasKeyFor("cc/x", root), false);
  keyFor("cc/x", root);
  assert.equal(hasKeyFor("cc/x", root), true);

  for (const seat of ["../evil", "..", ".", ""]) {
    assert.doesNotThrow(() => hasKeyFor(seat, root));
    assert.equal(hasKeyFor(seat, root), false, `seat ${JSON.stringify(seat)} names no key inside this keystore`);
  }
});

// TASK 7: a box (X25519) keypair is minted alongside the signing (Ed25519) key, at a sibling
// `.box.pem` path, with the same read-or-mint / containment / mode discipline.

test("keyFor mints a box key beside the signing key: valid SPKI, sibling path, mode 0600, stable across calls", () => {
  const root = tmp("keystore-box-mint-");
  const minted = keyFor("julian", root);

  assert.equal(minted.box.path, join(root, "julian.box.pem"));
  assert.ok(existsSync(minted.box.path), "the box private key landed on disk");
  assert.ok(minted.box.privateKeyPem.includes("PRIVATE KEY"));
  assert.equal(modeOf(minted.box.path), 0o600, "the box key file is mode 0600");

  // A 44-byte SPKI DER, base64url-encoded — boxRaw32 accepts it as an X25519 public key.
  assert.doesNotThrow(() => boxRaw32(minted.box.publicKey), "the minted box public key is a valid X25519 SPKI");
  assert.equal(Buffer.from(minted.box.publicKey, "base64url").length, 44, "the SPKI DER is 44 bytes");

  // Calling keyFor again returns the SAME box key, not a fresh mint.
  const loaded = keyFor("julian", root);
  assert.equal(loaded.box.publicKey, minted.box.publicKey);
  assert.equal(loaded.box.privateKeyPem, minted.box.privateKeyPem);
  assert.equal(loaded.box.path, minted.box.path);

  // The signing key itself is unaffected by the box key's presence.
  assert.equal(loaded.publicKey, minted.publicKey);
  assert.equal(loaded.privateKeyPem, minted.privateKeyPem);
});

test("a pre-existing signing PEM with no box file gains one lazily on the next keyFor — signing key untouched", () => {
  // Simulate a keystore written before this feature existed: only the signing PEM on disk, no
  // `.box.pem` sibling — `keyFor` itself always mints both together, so the pre-migration state
  // has to be built by hand rather than by calling `keyFor` first.
  const root = tmp("keystore-box-migration-");
  mkdirSync(root, { recursive: true });
  const path = join(root, "julian.pem");
  const preExisting = mintKeypair();
  writeFileSync(path, preExisting.privateKeyPem, { mode: 0o600 });
  assert.ok(!existsSync(join(root, "julian.box.pem")), "no box file exists yet (pre-migration state)");

  const migrated = keyFor("julian", root);
  assert.equal(migrated.privateKeyPem, preExisting.privateKeyPem, "the pre-existing signing key is untouched by the lazy box mint");
  assert.equal(migrated.publicKey, preExisting.publicKey);
  assert.ok(existsSync(migrated.box.path), "the box key was minted lazily alongside the pre-existing signing key");
  assert.doesNotThrow(() => boxRaw32(migrated.box.publicKey));
});

test("a corrupt box PEM refuses loudly, names the box path, and is never silently re-minted over", () => {
  const root = tmp("keystore-box-corrupt-");
  keyFor("julian", root); // mint the signing key (and, incidentally, the box key) first
  const boxPath = join(root, "julian.box.pem");
  writeFileSync(boxPath, "not a pem at all\n");

  assert.throws(() => keyFor("julian", root), (err: unknown) => {
    assert.ok(err instanceof Error);
    assert.match(err.message, /julian\.box\.pem/, "the refusal names the box path");
    return true;
  });

  assert.equal(readFileSync(boxPath, "utf8"), "not a pem at all\n", "the corrupt box file is left untouched");
});

test("hasKeyFor still answers on the signing key alone — a missing box file does not flip it false", () => {
  const root = tmp("keystore-haskeyfor-box-");
  assert.equal(hasKeyFor("julian", root), false);
  keyFor("julian", root);
  assert.equal(hasKeyFor("julian", root), true, "hasKeyFor answers true once the signing key exists");
});

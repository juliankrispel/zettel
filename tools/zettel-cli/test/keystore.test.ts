import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { defaultKeysRoot, keyFor } from "../src/keystore.ts";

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

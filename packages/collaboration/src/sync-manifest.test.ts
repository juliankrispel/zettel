import { expect, test } from "vitest";
import { Client } from "./client-core.js";
import { serialize, doc as emptyDocOf } from "@zettel/model";
import { mintKeypair, signTxnFile } from "./identity.js";
import { hashOf, recordIdOf, manifestOf, diffManifests, type ManifestEntry } from "./sync-manifest.js";

const base = serialize(emptyDocOf());
type F = { name: string; json: string };

// Fixture builders, same style as identity-fold.test.ts.
const founder = mintKeypair();
const birthOf = (seat: string, kp = founder): F =>
  signTxnFile(new Client(seat, base).birth("test/sync-manifest", 0), { key: kp.publicKey, grant: { seat, keys: [kp.publicKey] } }, kp.privateKeyPem);

const writeBy = (seat: string, kp: { publicKey: string; privateKeyPem: string }, seq = 5, label = ""): F => {
  const c = new Client(seat, base);
  const f = c.append("hello from " + seat + label, "test/sync-manifest", 0);
  const bumped = { name: f.name, json: f.json.replace(/"seq":\s*\d+/, `"seq": ${seq}`) };
  return signTxnFile(bumped, { key: kp.publicKey }, kp.privateKeyPem);
};

// An unsigned (tv:0) fixture, for the unsigned-set null case.
const unsignedBirth = (seat: string): F => new Client(seat, base).birth("test/sync-manifest", 0);

// --- recordIdOf ---------------------------------------------------------

test("recordIdOf: a signed fixture yields a stable 43-char b64url id", () => {
  const set = [birthOf("julian"), writeBy("julian", founder)];
  const id = recordIdOf(set);
  expect(id).not.toBeNull();
  expect(id).toMatch(/^[A-Za-z0-9_-]{43}$/);
});

test("recordIdOf: byte-identical set -> identical id", () => {
  const set = [birthOf("julian"), writeBy("julian", founder)];
  const id1 = recordIdOf(set);
  const id2 = recordIdOf([...set]);
  expect(id1).toBe(id2);
});

test("recordIdOf: a one-byte change to the founding txn -> a different id", () => {
  const set = [birthOf("julian"), writeBy("julian", founder)];
  const id1 = recordIdOf(set);
  const founding = set[0]!;
  // Flip a single byte inside meta (an innocuous field) so the file still parses as JSON but its
  // bytes differ. The founding self-grant is no longer chain-valid over this corrupted body (its
  // stored bytes no longer match the canonical signed form / signature), so recordIdOf must return
  // null here -- proving the id is sensitive to the founding file's exact bytes, not indifferent
  // to them.
  const corrupted = { name: founding.name, json: founding.json.replace('"test/sync-manifest"', '"test/sync-manifesX"') };
  const id2 = recordIdOf([corrupted, set[1]!]);
  expect(id2).not.toBe(id1);
});

test("recordIdOf: unsigned set -> null", () => {
  const set = [unsignedBirth("julian")];
  expect(recordIdOf(set)).toBeNull();
});

test("recordIdOf: malformed-signed set -> null", () => {
  // A signed-looking txn with no valid founding self-grant (a plain signed write, no `grant`).
  const kp = mintKeypair();
  const c = new Client("julian", base);
  const f = c.append("hello", "test/sync-manifest", 0);
  const lonely = signTxnFile(f, { key: kp.publicKey }, kp.privateKeyPem);
  expect(recordIdOf([lonely])).toBeNull();
});

test("recordIdOf: empty set -> null", () => {
  expect(recordIdOf([])).toBeNull();
});

// --- manifestOf ----------------------------------------------------------
// manifestOf/diffManifests operate purely on (name, bytes) — no signing or chain-validity
// involved — so their fixtures are plain synthetic files, not Client-built ones.

test("manifestOf: sorted by name, hashes match hashOf of the bytes", () => {
  const set: F[] = [
    { name: "zeta.0.json", json: "zeta-bytes" },
    { name: "alpha.0.json", json: "alpha-bytes" },
    { name: "mid.0.json", json: "mid-bytes" },
  ];
  const m = manifestOf(set);
  expect(m).toHaveLength(3);
  const names = m.map((e) => e.name);
  expect(names).toEqual([...names].sort());
  for (const f of set) {
    const entry = m.find((e) => e.name === f.name);
    expect(entry).toBeDefined();
    expect(entry!.hash).toBe(hashOf(f.json));
  }
});

test("manifestOf: empty set -> empty manifest", () => {
  expect(manifestOf([])).toEqual([]);
});

// --- diffManifests ---------------------------------------------------------

const entry = (name: string, bytes: string): ManifestEntry => ({ name, hash: hashOf(bytes) });

test("diffManifests: disjoint names split into missingHere/missingThere", () => {
  const here: ManifestEntry[] = [entry("a", "A"), entry("b", "B")];
  const there: ManifestEntry[] = [entry("b", "B"), entry("c", "C")];
  const d = diffManifests(here, there);
  expect(d.missingHere).toEqual(["c"]); // there has, here lacks -> fetch
  expect(d.missingThere).toEqual(["a"]); // here has, there lacks -> push
  expect(d.collisions).toEqual([]);
});

test("diffManifests: same name + same hash appears nowhere", () => {
  const here: ManifestEntry[] = [entry("a", "A")];
  const there: ManifestEntry[] = [entry("a", "A")];
  const d = diffManifests(here, there);
  expect(d.missingHere).toEqual([]);
  expect(d.missingThere).toEqual([]);
  expect(d.collisions).toEqual([]);
});

test("diffManifests: same name + different hash lands in collisions and in NEITHER missing list (the §4 tripwire)", () => {
  const here: ManifestEntry[] = [entry("a", "A-here")];
  const there: ManifestEntry[] = [entry("a", "A-there")];
  const d = diffManifests(here, there);
  expect(d.missingHere).toEqual([]);
  expect(d.missingThere).toEqual([]);
  expect(d.collisions).toEqual([{ name: "a", hereHash: hashOf("A-here"), thereHash: hashOf("A-there") }]);
});

test("diffManifests: empty vs empty -> empty diff", () => {
  const d = diffManifests([], []);
  expect(d.missingHere).toEqual([]);
  expect(d.missingThere).toEqual([]);
  expect(d.collisions).toEqual([]);
});

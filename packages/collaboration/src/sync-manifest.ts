import { createHash } from "node:crypto";
import { foundingTxnFile } from "./identity.ts";
import type { TxnFile } from "./doc-dir.ts";

// Sync (spec §2, §4): a record's global identity and the content-hashed manifest primitives the
// sync engine (Task 4) and relay (Task 3) reconcile over. Hashes are sha256, base64url — the same
// scheme ADR 015's `docDigest` and the record id both use, so a digest is always a 43-char
// b64url string with no padding.

export const hashOf = (bytes: string): string =>
  createHash("sha256").update(bytes, "utf8").digest("base64url");

// The record's global identity: sha256 of the founding self-grant FILE BYTES, b64url (spec §2 —
// self-certifying, like a git commit). `foundingTxnFile` (identity.ts) already encodes "only
// signed records sync": it returns null for an empty set, an unsigned set (no founding txn to
// hash), and a malformed-signed set (a tampered/deleted birth — nothing here is chain-valid), so
// those three cases fall out of this without a separate case analysis.
export const recordIdOf = (files: readonly TxnFile[]): string | null => {
  const founding = foundingTxnFile(files);
  return founding === null ? null : hashOf(founding.json);
};

export interface ManifestEntry {
  readonly name: string;
  readonly hash: string;
}

// Sorted by name; includes one entry per txn file. base.json travels separately (spec §3: the
// relay's base/manifest are separate routes, and the sync engine's base handling is Task 4's
// concern, not this module's).
export const manifestOf = (files: readonly TxnFile[]): readonly ManifestEntry[] =>
  files
    .map((f) => ({ name: f.name, hash: hashOf(f.json) }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

export interface ManifestDiff {
  readonly missingHere: readonly string[]; // names remote has, local lacks → fetch
  readonly missingThere: readonly string[]; // names local has, remote lacks → push
  readonly collisions: readonly { name: string; hereHash: string; thereHash: string }[];
}

// Set reconciliation on (name, hash) — never name alone (spec §4). A name present on both sides
// under the SAME hash is already synced and appears nowhere in the diff. A name present on both
// sides under DIFFERENT hashes is the §4 tripwire — a collision, landing in `collisions` and
// deliberately in NEITHER missing list: the protocol never fetches, never overwrites, and never
// resolves a collision on its own (a seat signed two different transactions under one name — the
// §8 one-seat-one-host law broken in a way this diff can detect).
export const diffManifests = (
  here: readonly ManifestEntry[],
  there: readonly ManifestEntry[],
): ManifestDiff => {
  const hereByName = new Map(here.map((e) => [e.name, e.hash]));
  const thereByName = new Map(there.map((e) => [e.name, e.hash]));

  const missingHere: string[] = [];
  const collisions: { name: string; hereHash: string; thereHash: string }[] = [];
  for (const [name, thereHash] of thereByName) {
    const hereHash = hereByName.get(name);
    if (hereHash === undefined) missingHere.push(name);
    else if (hereHash !== thereHash) collisions.push({ name, hereHash, thereHash });
  }

  const missingThere: string[] = [];
  for (const name of hereByName.keys()) {
    if (!thereByName.has(name)) missingThere.push(name);
  }

  missingHere.sort();
  missingThere.sort();
  collisions.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  return { missingHere, missingThere, collisions };
};

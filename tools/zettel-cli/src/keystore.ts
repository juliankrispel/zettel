import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createPrivateKey, createPublicKey } from "node:crypto";
import { dirname, join, resolve as resolvePath, sep } from "node:path";
import { homedir } from "node:os";
import { mintBoxKeypair, mintKeypair } from "@zettel/collaboration";

// THE PER-SEAT KEYSTORE (spec §5). One Ed25519 keypair per seat, minted on first use, living
// outside any record — keys never leave the host and never touch a Doc. `defaultKeysRoot`
// mirrors custody.ts's `defaultHeldRoot` exactly (same XDG root, sibling leaf directory): both
// are host-private state, the same kind of thing, just a different leaf.

export interface SeatKey {
  readonly publicKey: string;
  readonly privateKeyPem: string;
  readonly path: string;
  readonly box: {
    readonly publicKey: string;
    readonly privateKeyPem: string;
    readonly path: string;
  };
}

/** `$XDG_DATA_HOME/zettel/keys`, else `~/.local/share/zettel/keys`. */
export const defaultKeysRoot = (env: NodeJS.ProcessEnv = process.env): string => {
  const xdg = env["XDG_DATA_HOME"];
  const base = typeof xdg === "string" && xdg.trim() !== "" ? xdg.trim() : join(homedir(), ".local", "share");
  return join(base, "zettel", "keys");
};

// A slash seat (`cc/x`) nests as a directory tree, one `.pem` leaf per seat — unlike a txn
// filename, which keeps the seat's slash INSIDE the name. This is a one-file-per-seat store,
// not a flat range-token namespace, so the slash becomes a real path separator here.
const pathFor = (seat: string, keysRoot: string): string => join(keysRoot, ...seat.split("/")) + ".pem";

// The box (X25519) key lives beside the signing (Ed25519) key, same seat, same directory — a
// sibling leaf, not a sibling tree. `boxPathFor` only ever runs against a `path` that has already
// passed `pathFor`'s own containment check, so it inherits containment rather than repeating it.
const boxPathFor = (path: string): string => path.replace(/\.pem$/, ".box.pem");

// The public key is never stored — it is re-derived from the loaded private key every time
// (no `.pub` sidecar to drift out of sync with the PEM it should mirror). Node's
// `createPublicKey` accepts a private `KeyObject` directly at runtime (it derives the public
// half), but @types/node's signature only lists PEM/DER/JWK inputs — a typings gap, not a
// runtime one — hence the cast.
const derivePublicKey = (privateKeyPem: string): string => {
  const priv = createPrivateKey(privateKeyPem) as unknown as Parameters<typeof createPublicKey>[0];
  return (createPublicKey(priv).export({ type: "spki", format: "der" }) as Buffer).toString("base64url");
};

/**
 * Load a seat's key, minting one on first use. A file that exists but cannot be read or parsed
 * as a private key is left exactly as found and refused loudly — a corrupt key file is
 * evidence, never silently overwritten by a fresh mint.
 */
export const keyFor = (seat: string, keysRoot: string): SeatKey => {
  // Empty seat, named explicitly for a clearer sentence than the general containment check
  // below would give it -- mirrors custody.ts:48-50's two-tier approach (a friendly named case,
  // plus the general closing check for whatever else reaches it).
  if (seat === "") {
    throw new Error(`keystore: a seat names a key inside the keystore; ${JSON.stringify(seat)} names no seat at all`);
  }
  const path = pathFor(seat, keysRoot);
  // CONTAINMENT, THE GENERAL FORM (mirrors custody.ts:60-66): whatever lexical trick produced
  // `path` -- a `..` segment climbing above keysRoot, a bare `.` or an all-dot seat normalizing
  // back to keysRoot itself -- the resolved key file must be a STRICT descendant of keysRoot.
  // This runs BEFORE any existsSync/mkdirSync/writeFileSync, so a refused seat never touches
  // disk anywhere. `resolved === resolvedRoot` is never valid either: `path` always carries a
  // `.pem` suffix, so equality would mean the seat normalized away to nothing and the key file
  // would land where the keystore root itself ought to be, not inside it -- hence `startsWith`
  // against `resolvedRoot + sep`, not a bare prefix check.
  const resolvedRoot = resolvePath(keysRoot);
  const resolved = resolvePath(path);
  if (!resolved.startsWith(resolvedRoot + sep)) {
    throw new Error(`keystore: a seat names a key inside the keystore; ${JSON.stringify(seat)} resolves outside it`);
  }
  let publicKey: string;
  let privateKeyPem: string;
  if (existsSync(path)) {
    try {
      privateKeyPem = readFileSync(path, "utf8");
    } catch (e) {
      throw new Error(`keystore: cannot read key file ${path} (${(e as Error).message}); the file is left in place`);
    }
    try {
      publicKey = derivePublicKey(privateKeyPem);
    } catch (e) {
      throw new Error(
        `keystore: ${path} does not hold a valid Ed25519 private key (${(e as Error).message}); the file ` +
          "is left in place, not re-minted — a corrupt key file is evidence",
      );
    }
  } else {
    ({ publicKey, privateKeyPem } = mintKeypair());
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileSync(path, privateKeyPem, { mode: 0o600 });
  }
  const box = boxKeyFor(boxPathFor(path));
  return { publicKey, privateKeyPem, path, box };
};

// Same read-or-mint, same containment (inherited from `path`, which has already passed the
// signing key's containment check — see `boxPathFor`), same modes, as the signing key above —
// but for the X25519 box key instead of the Ed25519 signing key. A pre-existing signing PEM with
// no box file gains one here, lazily, the next time `keyFor` runs; the signing key above is
// untouched either way.
const boxKeyFor = (boxPath: string): { publicKey: string; privateKeyPem: string; path: string } => {
  if (existsSync(boxPath)) {
    let privateKeyPem: string;
    try {
      privateKeyPem = readFileSync(boxPath, "utf8");
    } catch (e) {
      throw new Error(`keystore: cannot read key file ${boxPath} (${(e as Error).message}); the file is left in place`);
    }
    let publicKey: string;
    try {
      publicKey = derivePublicKey(privateKeyPem);
    } catch (e) {
      throw new Error(
        `keystore: ${boxPath} does not hold a valid X25519 private key (${(e as Error).message}); the file ` +
          "is left in place, not re-minted — a corrupt key file is evidence",
      );
    }
    return { publicKey, privateKeyPem, path: boxPath };
  }
  const { publicKey, privateKeyPem } = mintBoxKeypair();
  mkdirSync(dirname(boxPath), { recursive: true, mode: 0o700 });
  writeFileSync(boxPath, privateKeyPem, { mode: 0o600 });
  return { publicKey, privateKeyPem, path: boxPath };
};

/**
 * Does `keysRoot` already hold a private key file for `seat` — WITHOUT minting one if absent. The
 * read-only sibling of `keyFor`, for a caller that must not create a key as a side effect of
 * merely checking whether one exists (I3, final-review: `serve-verb.ts`'s `runCountersign` must
 * not mint a key under ANOTHER seat's name in a non-founder host's keystore just to find out that
 * host cannot complete the countersign). A seat that fails `keyFor`'s own containment check
 * simply answers `false` here — never throws — since "does this host hold a key" and "is this
 * seat even nameable inside this keystore" are different questions, and this one only ever needs
 * a yes/no.
 */
export const hasKeyFor = (seat: string, keysRoot: string): boolean => {
  if (seat === "") return false;
  const path = pathFor(seat, keysRoot);
  const resolvedRoot = resolvePath(keysRoot);
  const resolved = resolvePath(path);
  if (!resolved.startsWith(resolvedRoot + sep)) return false;
  return existsSync(path);
};

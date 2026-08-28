import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createPrivateKey, createPublicKey } from "node:crypto";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { mintKeypair } from "@zettel/collaboration";

// THE PER-SEAT KEYSTORE (spec §5). One Ed25519 keypair per seat, minted on first use, living
// outside any record — keys never leave the host and never touch a Doc. `defaultKeysRoot`
// mirrors custody.ts's `defaultHeldRoot` exactly (same XDG root, sibling leaf directory): both
// are host-private state, the same kind of thing, just a different leaf.

export interface SeatKey {
  readonly publicKey: string;
  readonly privateKeyPem: string;
  readonly path: string;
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
  const path = pathFor(seat, keysRoot);
  if (existsSync(path)) {
    let privateKeyPem: string;
    try {
      privateKeyPem = readFileSync(path, "utf8");
    } catch (e) {
      throw new Error(`keystore: cannot read key file ${path} (${(e as Error).message}); the file is left in place`);
    }
    let publicKey: string;
    try {
      publicKey = derivePublicKey(privateKeyPem);
    } catch (e) {
      throw new Error(
        `keystore: ${path} does not hold a valid Ed25519 private key (${(e as Error).message}); the file ` +
          "is left in place, not re-minted — a corrupt key file is evidence",
      );
    }
    return { publicKey, privateKeyPem, path };
  }
  const { publicKey, privateKeyPem } = mintKeypair();
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, privateKeyPem, { mode: 0o600 });
  return { publicKey, privateKeyPem, path };
};

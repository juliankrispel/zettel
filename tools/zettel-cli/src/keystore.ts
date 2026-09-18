import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createPrivateKey, createPublicKey } from "node:crypto";
import { dirname, join, resolve as resolvePath, sep } from "node:path";
import { homedir } from "node:os";
import { mintBoxKeypair, mintKeypair, normalizeAvatar } from "@zettel/collaboration";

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

// Read the private key at `path` if it exists, verifying it decodes as `label`'s key type and
// re-deriving its public half; otherwise mint a fresh one with `mint()` and write it, dir mode
// 0700 / file mode 0600. Shared by the signing key and the box key below — same containment
// (the caller resolves and checks `path` before calling this; this helper never repeats that
// check), same read-or-mint shape, same refusal sentence, differing only in which path, which
// mint function, and which key-type label appears in the corrupt-file message. A file that exists
// but cannot be read or parsed as a private key is left exactly as found and refused loudly — a
// corrupt key file is evidence, never silently overwritten by a fresh mint.
const readOrMint = (
  path: string,
  mint: () => { publicKey: string; privateKeyPem: string },
  label: string,
): { publicKey: string; privateKeyPem: string; path: string } => {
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
        `keystore: ${path} does not hold a valid ${label} private key (${(e as Error).message}); the file ` +
          "is left in place, not re-minted — a corrupt key file is evidence",
      );
    }
    return { publicKey, privateKeyPem, path };
  }
  const { publicKey, privateKeyPem } = mint();
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, privateKeyPem, { mode: 0o600 });
  return { publicKey, privateKeyPem, path };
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
  const { publicKey, privateKeyPem } = readOrMint(path, mintKeypair, "Ed25519");
  // The box (X25519) key lives beside the signing key, same seat, same directory (`boxPathFor`
  // inherits containment from `path`, already checked above). A pre-existing signing PEM with no
  // box file gains one HERE, lazily, the next time `keyFor` runs — the signing key resolved above
  // is untouched either way.
  const box: SeatKey["box"] = readOrMint(boxPathFor(path), mintBoxKeypair, "X25519");
  return { publicKey, privateKeyPem, path, box };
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

// AN INTRODUCTION IS A NAME THE PERSON AGREED TO (2026-09-14). Keys are minted lazily by `keyFor`,
// which meant any seat an agent typed became a member of this host on its first write -- and
// agents typed random suffixes. `introduceSeat` is the one act that mints a NAMESPACED seat's key
// on purpose: it records, beside the key, one line saying what the seat is for, so the host can
// list who it has met and the MCP door can refuse a stranger by name until this has happened.
// A bare human seat is never introduced; humans are the ones doing the calling.
export interface Introduction {
  readonly seat: string;
  readonly purpose: string;
  readonly introducedAt: number;
  /** The seat's picture (ADR 030): a png/svg data uri, or `""` for a cleared one. Absent when the
   *  seat never gave one here -- and then the door never stamps, so a picture another host set in
   *  some record is left standing. */
  readonly avatar?: string;
}

const INTRODUCTION_SUFFIX = ".introduction.json";
const introductionPathFor = (keyPath: string): string => keyPath.replace(/\.pem$/, INTRODUCTION_SUFFIX);

export const humanSeatIntroductionRefusal = (seat: string): string =>
  `${seat} is a human seat; humans are not introduced, agents are. A namespaced seat (namespace/purpose) is what zettel_introduce takes.`;

export const introduceSeat = (
  seat: string, purpose: string, keysRoot: string, now: number = Date.now(),
  /** Omitted: keep whatever picture the seat already gave. `""`: clear it. */
  avatar?: string,
): Introduction & { readonly path: string; readonly updated: boolean } => {
  if (!seat.includes("/")) throw new Error(humanSeatIntroductionRefusal(seat));
  const line = purpose.trim();
  if (line === "" || /[\r\n]/.test(purpose)) {
    throw new Error("purpose is one line saying what this seat is for, e.g. \"reviews release notes\" -- not empty, not several lines");
  }
  // Validated before `keyFor` mints anything: a refused picture writes nothing, the key included.
  const picture = avatar === undefined ? undefined : normalizeAvatar(avatar);
  // `keyFor` carries the containment check and runs it BEFORE touching disk, so a climbing seat
  // is refused here with nothing written -- and the sidecar path below inherits that check the
  // same way `boxPathFor` does, by deriving from a `path` that has already passed it.
  const key = keyFor(seat, keysRoot);
  const path = introductionPathFor(key.path);
  const updated = existsSync(path);
  const kept = picture === undefined ? introductionOf(seat, keysRoot)?.avatar : picture;
  const introduction: Introduction = { seat, purpose: line, introducedAt: now, ...(kept === undefined ? {} : { avatar: kept }) };
  writeFileSync(path, JSON.stringify(introduction), { mode: 0o600 });
  return { ...introduction, path, updated };
};

/** The introduction recorded for `seat`, or null when this host holds none (a key alone is not one). */
export const introductionOf = (seat: string, keysRoot: string): Introduction | null => {
  if (!hasKeyFor(seat, keysRoot)) return null;
  const path = introductionPathFor(pathFor(seat, keysRoot));
  if (!existsSync(path)) return null;
  const parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<Introduction>;
  if (typeof parsed.seat !== "string" || typeof parsed.purpose !== "string" || typeof parsed.introducedAt !== "number") return null;
  return { seat: parsed.seat, purpose: parsed.purpose, introducedAt: parsed.introducedAt, ...(typeof parsed.avatar === "string" ? { avatar: parsed.avatar } : {}) };
};

/** Every introduced seat this keystore holds, sorted by seat. An absent keystore holds none. */
export const listIntroductions = (keysRoot: string): readonly Introduction[] => {
  if (!existsSync(keysRoot)) return [];
  const out: Introduction[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(INTRODUCTION_SUFFIX)) {
        try {
          const parsed = JSON.parse(readFileSync(full, "utf8")) as Partial<Introduction>;
          if (typeof parsed.seat === "string" && typeof parsed.purpose === "string" && typeof parsed.introducedAt === "number") {
            out.push({ seat: parsed.seat, purpose: parsed.purpose, introducedAt: parsed.introducedAt, ...(typeof parsed.avatar === "string" ? { avatar: parsed.avatar } : {}) });
          }
        } catch { /* a corrupt sidecar names nobody; the key beside it still does */ }
      }
    }
  };
  walk(keysRoot);
  return out.sort((a, b) => a.seat.localeCompare(b.seat));
};

import { cpSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve as resolvePath, sep } from "node:path";
import { homedir } from "node:os";
import { createHash } from "node:crypto";
import { doc as emptyDocOf, serialize } from "@zettel/model";
import { Client, docDigest, signTxnFile } from "@zettel/collaboration";
import { isMintableSeat, seatRefusal } from "@zettel/collaboration/src/seat-grammar.ts";
import { writeTxn } from "./doc-io.ts";
import { readRecord } from "./read-record.ts";
import { recordDirName } from "./shelf.ts";
import { keyFor } from "./keystore.ts";

// CUSTODY IS LOCATION-AND-DOOR, NOT FORMAT (spec §3). A held record is the same
// base.json + txns/ directory every record is — it just lives under the host's
// private root, where the host's HTTP surface is the only door. Birth therefore
// reuses cmdInit's exact kernel path (serialize(doc()), Client.birth, writeTxn),
// and export is nearly the identity function: copy, then PROVE the copy.

// `keyPath`/`keyNote` are present only for a SIGNED birth (spec §5) — the key-loss sentence,
// named at birth so a caller can surface it where the user will actually read it: "your key
// lives at <path>; if you lose it and you're the only member, this record becomes read-only."
export interface BirthReceipt {
  readonly name: string;
  readonly keyPath?: string;
  readonly keyNote?: string;
}
export interface ExportReceipt { readonly dest: string; readonly txns: number; readonly digest: string }
export interface CustodyHandlers {
  readonly heldRoot: string;
  readonly birth: (name: string, seat: string, birthOpts?: { readonly unsigned?: boolean }) => BirthReceipt;
  readonly exportTo: (dir: string, dest: string) => ExportReceipt;
}

/** `$XDG_DATA_HOME/zettel/held`, else `~/.local/share/zettel/held` — data, not state:
 * records outlive the process, unlike the discovery note (see discovery.ts). */
export const defaultHeldRoot = (env: NodeJS.ProcessEnv = process.env): string => {
  const xdg = env["XDG_DATA_HOME"];
  const base = typeof xdg === "string" && xdg.trim() !== "" ? xdg.trim() : join(homedir(), ".local", "share");
  return join(base, "zettel", "held");
};

const digestOf = (json: string): string =>
  "sha256:" + createHash("sha256").update(json).digest("hex").slice(0, 16);

// `opts.keysRoot` (spec §5, controller Ruling 1): when present, `birth` signs by default —
// mint the tv:0 birth exactly as today, then sign it with the seat's keystore key as the
// founding self-grant, and write the SIGNED form. Every caller that passes no `opts` (every
// caller as of this commit — serve wiring lands in a later task) births tv:0 byte-identical to
// today: signing is opt-IN via `keysRoot`, not a default this task flips underneath existing
// callers. `birthOpts.unsigned` is the escape hatch for a caller that HAS a `keysRoot` but wants
// today's shape anyway (tests, or a deliberately-unsigned record).
export const custodyHandlers = (heldRoot: string, opts?: { readonly keysRoot?: string }): CustodyHandlers => {
  mkdirSync(heldRoot, { recursive: true });

  const birth = (typed: string, seat: string, birthOpts?: { readonly unsigned?: boolean }): BirthReceipt => {
    // A held record's name is a single segment: it is a shelf NAME, never a path (ADR 024).
    if (typed.includes("/") || typed.includes("\\")) {
      throw new Error(`a held record's name is a single segment; ${JSON.stringify(typed)} is not`);
    }
    // "." and ".." carry no slash, so the check above lets them through -- and `join(heldRoot,
    // "..")` normalizes LEXICALLY before `recordDirName` ever sees a basename, landing the
    // record OUTSIDE heldRoot under a name the caller never typed. Named explicitly, for a
    // sentence that says which rule fired rather than falling through to the general one below.
    if (typed === "." || typed === "..") {
      throw new Error(`a held record's name is a single segment inside the held root; ${JSON.stringify(typed)} is not`);
    }
    if (!seat) throw new Error("birth needs a seat to own the birth transaction");
    // SEAT GRAMMAR, BEFORE ANY DISK WRITE. `writeTxn`'s own `assertMintable` enforces this too,
    // but only after `mkdirSync` + `base.json` have already landed -- a bad seat would otherwise
    // leave a half-born record whose name is taken forever, with no repair door behind custody's
    // HTTP-only surface. Validating here means a refused birth touches nothing.
    if (!isMintableSeat(seat)) throw new Error(seatRefusal(seat, "birth's seat"));
    const named = recordDirName(join(heldRoot, typed));
    if (named.kind === "refused") throw new Error(named.reason);
    const dir = named.path;
    // CONTAINMENT, THE GENERAL FORM: whatever lexical trick produced `named.path`, a held
    // record's directory must be a direct child of heldRoot. This closes the CLASS rather than
    // enumerating members -- the "." / ".." check above exists only for a clearer sentence on the
    // two cases a caller is likely to actually type.
    if (dirname(resolvePath(dir)) !== resolvePath(heldRoot)) {
      throw new Error(`a held record's name is a single segment inside the held root; ${JSON.stringify(typed)} is not`);
    }
    if (existsSync(dir)) throw new Error(`a held record already lives at ${basename(dir)}`);
    const base = serialize(emptyDocOf());
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "base.json"), base);
    const client = new Client(seat, base);
    // time=0: birth has no meaningful wall-time claim — same choice cmdInit makes.
    const minted = client.birth("host/records", 0);
    const signBirth = opts?.keysRoot !== undefined && birthOpts?.unsigned !== true;
    if (!signBirth) {
      writeTxn(dir, minted);
      return { name: basename(dir, ".zettel") };
    }
    // Signed birth (spec §5): the founding self-grant is the seat granting ITSELF its own
    // keystore key — `isFoundingSelfGrant` (identity.ts) requires exactly this shape.
    const seatKey = keyFor(seat, opts!.keysRoot!);
    const signed = signTxnFile(
      minted,
      { key: seatKey.publicKey, grant: { seat, keys: [seatKey.publicKey] } },
      seatKey.privateKeyPem,
    );
    writeTxn(dir, signed);
    return {
      name: basename(dir, ".zettel"),
      keyPath: seatKey.path,
      keyNote:
        `your key lives at ${seatKey.path}; if you lose it and you're the only member, ` +
        "this record becomes read-only.",
    };
  };

  const exportTo = (dir: string, dest: string): ExportReceipt => {
    // CONTAINMENT, BOTH FORMS (deferred minor from the export review): a dest that resolves
    // inside the held root would misfile the copy as though it were held custody rather than a
    // caller's own snapshot, and a dest inside ANY existing record's directory -- most acutely
    // its append-only txns/ -- would plant permanent junk somewhere nothing may ever clean up.
    const resolvedDest = resolvePath(dest);
    const resolvedHeld = resolvePath(heldRoot);
    if (resolvedDest === resolvedHeld || resolvedDest.startsWith(resolvedHeld + sep)) {
      throw new Error(
        `export refuses a destination inside the held root (${heldRoot}); the held root is the ` +
        "host's private custody, not a place to land an export",
      );
    }
    // Walk every ancestor of dest (dest itself is not supposed to exist yet -- checked below).
    // Any ancestor holding a base.json IS an existing record's directory, regardless of which
    // record birthed it or where it lives.
    for (let probe = dirname(resolvedDest); ; probe = dirname(probe)) {
      if (existsSync(join(probe, "base.json"))) {
        throw new Error(
          `export refuses a destination inside an existing record's directory (${probe}); ` +
          "writing there would plant permanent junk inside an append-only record",
        );
      }
      const parent = dirname(probe);
      if (parent === probe) break; // reached the filesystem root
    }
    if (existsSync(dest)) throw new Error(`export: ${dest} already exists; export refuses to overwrite`);
    cpSync(dir, dest, { recursive: true });
    // PROVE THE COPY, both levels: digest equality (the convergence check, ADR 015)
    // AND txn-count equality (a digest cannot see a file the walk missed).
    // Both halves through the one reader (spec §8.1): a sealed record's copy is proved by
    // comparing the two READINGS, which means both sides must unseal -- and a host that cannot
    // unseal the record it holds refuses here by name rather than "proving" a copy by comparing
    // two ciphertexts it cannot read.
    const held = readRecord(dir, { keysRoot: opts?.keysRoot });
    const copy = readRecord(dest, { keysRoot: opts?.keysRoot });
    const heldDigest = digestOf(docDigest(held.doc));
    const copyDigest = digestOf(docDigest(copy.doc));
    if (copyDigest !== heldDigest || copy.txns.length !== held.txns.length) {
      // The failed copy is PRESERVED — it is evidence, and records are cheap.
      throw new Error(
        `export: the copy at ${dest} does not match the held record ` +
        `(held txns=${held.txns.length} ${heldDigest}, copy txns=${copy.txns.length} ${copyDigest}); ` +
        `the copy is preserved for diagnosis`,
      );
    }
    return { dest, txns: copy.txns.length, digest: copyDigest };
  };

  return { heldRoot, birth, exportTo };
};

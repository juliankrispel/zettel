import { cpSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { homedir } from "node:os";
import { createHash } from "node:crypto";
import { doc as emptyDocOf, serialize } from "@zettel/model";
import { Client, docDigest, loadDoc } from "@zettel/collaboration";
import { readDir, writeTxn } from "./doc-io.ts";
import { recordDirName } from "./shelf.ts";

// CUSTODY IS LOCATION-AND-DOOR, NOT FORMAT (spec §3). A held record is the same
// base.json + txns/ directory every record is — it just lives under the host's
// private root, where the host's HTTP surface is the only door. Birth therefore
// reuses cmdInit's exact kernel path (serialize(doc()), Client.birth, writeTxn),
// and export is nearly the identity function: copy, then PROVE the copy.

export interface BirthReceipt { readonly name: string }
export interface ExportReceipt { readonly dest: string; readonly txns: number; readonly digest: string }
export interface CustodyHandlers {
  readonly heldRoot: string;
  readonly birth: (name: string, seat: string) => BirthReceipt;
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

export const custodyHandlers = (heldRoot: string): CustodyHandlers => {
  mkdirSync(heldRoot, { recursive: true });

  const birth = (typed: string, seat: string): BirthReceipt => {
    // A held record's name is a single segment: it is a shelf NAME, never a path (ADR 024).
    if (typed.includes("/") || typed.includes("\\")) {
      throw new Error(`a held record's name is a single segment; ${JSON.stringify(typed)} is not`);
    }
    if (!seat) throw new Error("birth needs a seat to own the birth transaction");
    const named = recordDirName(join(heldRoot, typed));
    if (named.kind === "refused") throw new Error(named.reason);
    const dir = named.path;
    if (existsSync(dir)) throw new Error(`a held record already lives at ${basename(dir)}`);
    const base = serialize(emptyDocOf());
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "base.json"), base);
    const client = new Client(seat, base);
    // time=0: birth has no meaningful wall-time claim — same choice cmdInit makes.
    writeTxn(dir, client.birth("host/records", 0));
    return { name: basename(dir, ".zettel") };
  };

  const exportTo = (dir: string, dest: string): ExportReceipt => {
    if (existsSync(dest)) throw new Error(`export: ${dest} already exists; export refuses to overwrite`);
    cpSync(dir, dest, { recursive: true });
    // PROVE THE COPY, both levels: digest equality (the convergence check, ADR 015)
    // AND txn-count equality (a digest cannot see a file the walk missed).
    const held = readDir(dir);
    const copy = readDir(dest);
    const heldDigest = digestOf(docDigest(loadDoc(held.baseJson, held.txns)));
    const copyDigest = digestOf(docDigest(loadDoc(copy.baseJson, copy.txns)));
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

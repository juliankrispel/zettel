import { cpSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve as resolvePath, sep } from "node:path";
import { homedir } from "node:os";
import { createHash } from "node:crypto";
import { doc as emptyDocOf, marker, serialize, spliceAt, tx } from "@zettel/model";
import {
  Client, classifyRecord, clearEnvelopeOf, docDigest, mintEpochKey, mintRecordSalt, noKeyToReadSentence,
  parseAnyTxn, parseSealedBase, sealBase, sealContent, sealedHalfOf, signSealedTxnFile,
  signTxnFile, wrapEpochKey,
  PLAINTEXT_EXPORT_SENTENCE, type TxnFile,
} from "@zettel/collaboration";
import { isMintableSeat, seatRefusal } from "@zettel/collaboration/src/seat-grammar.ts";
import { readDir, writeTxn } from "./doc-io.ts";
import { readRecord } from "./read-record.ts";
import { recordDirName, shelfRootForDestination } from "./shelf.ts";
import { keyFor } from "./keystore.ts";
import { viewsOf } from "./epoch-keys.ts";
import { grantAtDoor } from "./identity-door.ts";

// CUSTODY IS LOCATION-AND-DOOR, NOT FORMAT (spec §3). A held record is the same
// base.json + txns/ directory every record is — it just lives under the host's
// private root, where the host's HTTP surface is the only door. Birth therefore
// uses init's empty base and the client's transaction writer (serialize(doc()), writeTxn),
// and export is nearly the identity function: copy, then PROVE the copy.

// SEALED IS A BIRTH PROPERTY, AND THE DEFAULT (spec §0.5 ruling 5, §2.5). Three regimes, fixed
// forever by the founding transaction's `tv`, and named in the receipt because a caller cannot
// read it back off a record they have not read: `sealed` (tv:2), `clear` (tv:1, signed but in the
// clear), `unsigned` (tv:0). There is no verb that changes one into another — sealing an existing
// clear record means export and re-create, the same law as signing.
export type BirthRegime = "sealed" | "clear" | "unsigned";

// `keyPath`/`keyNote` are present only for a SIGNED birth (spec §5) — the key-loss sentence,
// named at birth so a caller can surface it where the user will actually read it: "your key
// lives at <path>; if you lose it and you're the only member, this record becomes read-only."
export interface BirthReceipt {
  readonly name: string;
  readonly regime: BirthRegime;
  readonly keyPath?: string;
  readonly keyNote?: string;
  /** Who may write, creator first — present on every SIGNED birth (an unsigned record has no
   *  grants, so it has no members to name). The host's human seat follows the creator when the
   *  birth admitted it (see `humanSeat` / `solo`). */
  readonly members?: readonly string[];
  /** Named, never silent: the human seat was known and asked for, and the grant admitting it was
   *  refused — the record is born (creator only), and this says why the person is not in it. */
  readonly admitRefusal?: string;
}
// `plaintext`/`note` ride ONLY on an export that actually unsealed something (spec §8.3): the
// sentence is a warning about what the artifact is, and printing it over a copy of a clear
// record's own bytes would be a warning about nothing.
export interface ExportReceipt {
  readonly dest: string;
  readonly txns: number;
  readonly digest: string;
  readonly plaintext?: true;
  readonly note?: string;
}
export interface CustodyHandlers {
  readonly heldRoot: string;
  readonly birth: (
    name: string,
    seat: string,
    birthOpts?: { readonly unsigned?: boolean; readonly clear?: boolean; readonly solo?: boolean },
  ) => BirthReceipt;
  readonly exportTo: (dir: string, dest: string, exportOpts?: { readonly clear?: boolean }) => ExportReceipt;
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

type Bytes = { readonly baseJson: string; readonly txns: readonly TxnFile[] };
const byName = (txns: readonly TxnFile[]): readonly TxnFile[] =>
  [...txns].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

// A REPLICA IDENTITY THAT NEEDS NO KEY: the digest of the bytes themselves, base first, then every
// transaction as name-then-content in name order. `readDir` walks the directory, and a walk's
// order is the filesystem's business, so the sort is what makes this a function of the SET.
const bytesDigest = (r: Bytes): string => {
  const h = createHash("sha256");
  h.update(r.baseJson);
  for (const f of byName(r.txns)) h.update(`\u0000${f.name}\u0000${f.json}`);
  return "sha256:" + h.digest("hex").slice(0, 16);
};

/** The first way `copy` differs from `held`, named — or `null` when the bytes are identical. */
const bytesMismatch = (held: Bytes, copy: Bytes): string | null => {
  if (held.baseJson !== copy.baseJson) return "base.json differs";
  if (held.txns.length !== copy.txns.length)
    return `held txns=${held.txns.length}, copy txns=${copy.txns.length}`;
  const a = byName(held.txns);
  const b = byName(copy.txns);
  for (let i = 0; i < a.length; i++) {
    if (a[i]!.name !== b[i]!.name) return `${a[i]!.name} is missing from the copy`;
    if (a[i]!.json !== b[i]!.json) return `${a[i]!.name} differs`;
  }
  return null;
};

// `opts.keysRoot` (spec §5, controller Ruling 1): when present, `birth` signs — and, since this
// task, SEALS by default (spec §0.5 ruling 5). Signing and sealing are both opt-IN via
// `keysRoot`: a caller that passes no `opts` still births tv:0, byte-identical to before.
// The two escape hatches are ordered, and `unsigned` wins: `birthOpts.unsigned` births tv:0 and
// never touches the keystore at all; `birthOpts.clear` births the tv:1 signed-but-clear record
// (the shape task 5 shipped) for a caller that wants a chain without ciphertext.
// `opts.humanSeat` (2026-09-14): the seat this host treats as its person — the same identity the
// browser writes as (`readGlobalSeat`, wired by serve-verb.ts). A signed birth by ANY OTHER seat
// admits it at birth, unless `birthOpts.solo`. The defect this closes: "guru-ui webapp
// performance" was born by `cc/perf` through `zettel_create_record` with `cc/perf` as its only
// member, so every browser write from `julian` was refused ("holds no granted key") and the page
// said Degraded with nothing saved. A record an agent opens on a person's host is one the person
// must be able to answer in. A getter, not a value: the identity file can be chosen after the host
// starts. Unknown (null) means birth is exactly what it was.
export const custodyHandlers = (
  heldRoot: string,
  opts?: { readonly keysRoot?: string; readonly humanSeat?: () => string | null; readonly roots?: () => readonly string[] },
): CustodyHandlers => {
  mkdirSync(heldRoot, { recursive: true });

  // THE GRANT THAT ADMITS THE HUMAN IS `zettel_grant`'S OWN. "Two doors, one law" (identity-door.ts):
  // the rank rule, one-seat-one-key, the sealed wrap to the grantee's box — all of it is
  // `grantAtDoor`'s, called against the directory just born, never a second grant builder. The
  // creator is the founder, so the founder exemption is what lets an agent seat admit a human
  // seat that sorts above it. A refusal is NAMED in the receipt rather than thrown: the record is
  // already born and its name taken, so a throw would leave a half-reported birth behind.
  const admitHuman = (
    dir: string, name: string, seat: string, keysRoot: string, solo: boolean | undefined,
  ): Pick<BirthReceipt, "members" | "admitRefusal"> => {
    const human = solo === true ? null : (opts?.humanSeat?.() ?? null);
    if (human === null || human === "" || human === seat) return { members: [seat] };
    const granted = grantAtDoor({ resolveDir: () => ({ dir }) }, keysRoot)({ record: name, seat, grantee: human });
    return granted.ok ? { members: [seat, human] } : { members: [seat], admitRefusal: granted.refusal };
  };

  const birth = (
    typed: string,
    seat: string,
    birthOpts?: { readonly unsigned?: boolean; readonly clear?: boolean; readonly solo?: boolean },
  ): BirthReceipt => {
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
    const regime: BirthRegime = opts?.keysRoot === undefined || birthOpts?.unsigned === true
      ? "unsigned"
      : birthOpts?.clear === true ? "clear" : "sealed";
    const base = serialize(emptyDocOf());
    const name = basename(dir, ".zettel");
    mkdirSync(dir, { recursive: true });
    // MINT BEFORE WRITING ANYTHING. A sealed record's base is sealed under EPOCH ZERO, whose name
    // is the founding transaction's own file name (spec §4.1) — so the birth must be minted in
    // memory before `base.json` can be written at all. The ORDER on disk is unchanged and stays
    // deliberate: base.json first, the founding transaction second, because `writeTxn` reads the
    // directory it is writing into.
    const client = new Client(seat, base);
    // time=0: birth has no meaningful wall-time claim — same choice cmdInit makes.
    // A held record opens on its headline (row 134). Put that empty H1 in the founding
    // transaction itself, so sealed and clear births agree before any browser has opened them.
    const minted = client.edit((doc, alloc) => tx(
      { origin: "init", agent: seat },
      spliceAt(doc, 0, 0, [marker(alloc.alloc(1)[0]!, "heading")]),
    ), "host/records", 0);
    if (regime === "unsigned") {
      writeFileSync(join(dir, "base.json"), base);
      writeTxn(dir, minted);
      return { name, regime };
    }
    const seatKey = keyFor(seat, opts!.keysRoot!);
    const keyNote =
      `your key lives at ${seatKey.path}; if you lose it and you're the only member, ` +
      "this record becomes read-only.";
    const recordSalt = mintRecordSalt();
    if (regime === "clear") {
      // Signed birth (spec §5): the founding self-grant is the seat granting ITSELF its own
      // keystore key — `isFoundingSelfGrant` (identity.ts) requires exactly this shape.
      writeFileSync(join(dir, "base.json"), base);
      writeTxn(dir, signTxnFile(
        minted,
        { key: seatKey.publicKey, grant: { seat, keys: [seatKey.publicKey] }, mint: { parents: [], salt: recordSalt } },
        seatKey.privateKeyPem,
      ));
      return { name, regime, keyPath: seatKey.path, keyNote, ...admitHuman(dir, name, seat, opts!.keysRoot!, birthOpts?.solo) };
    }
    // SEALED BIRTH (spec §4.2's founding row). The founding transaction carries everything nothing
    // else in the record can supply: the founder's box key in the clear (so a member exists who
    // can be wrapped), the record salt every derivation binds to, and epoch zero — no parents,
    // named by this very file, wrapped to the founder. `isFoundingSelfGrant` refuses a tv:2 first
    // file missing any of them, and the record then reads as a tampered birth rather than as a
    // sealed record nobody holds a key to.
    const epochName = minted.name;
    const epochKey = mintEpochKey();
    const env = clearEnvelopeOf(parseAnyTxn(minted.json));
    const enc = sealContent({
      epochKey, recordSalt, epochName, fileName: minted.name,
      plaintext: sealedHalfOf({ meta: env.meta, ops: env.ops }),
    });
    const wrap = wrapEpochKey({
      epochKey, recordSalt, epochName,
      granterSeat: seat, granteeSeat: seat, granteeBox: seatKey.box.publicKey,
    });
    // The base is sealed under epoch zero too (spec §6) — one form everywhere, so a host, a relay
    // and an export all hold the same bytes and no reader special-cases an empty base.
    writeFileSync(join(dir, "base.json"), sealBase({ epochKey, recordSalt, epochName, baseJson: base }));
    writeTxn(dir, signSealedTxnFile(
      { name: minted.name, sealed: { epoch: epochName, enc } },
      {
        agent: env.agent, range: env.range, seq: env.seq, key: seatKey.publicKey,
        grant: { seat, keys: [seatKey.publicKey], box: seatKey.box.publicKey },
        mint: { parents: [], salt: recordSalt },
        wraps: [wrap],
      },
      seatKey.privateKeyPem,
    ));
    return { name, regime, keyPath: seatKey.path, keyNote, ...admitHuman(dir, name, seat, opts!.keysRoot!, birthOpts?.solo) };
  };

  const exportTo = (dir: string, dest: string, exportOpts?: { readonly clear?: boolean }): ExportReceipt => {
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

    const shelfRoot = shelfRootForDestination(dest, opts?.roots?.() ?? []);
    if (shelfRoot !== null) {
      throw new Error(`export refuses ${dest}: this snapshot would become another editable record ` +
        `under the scanned root ${shelfRoot}. Choose a destination outside the shelf. ` +
        "To work with the original, use its record name with zettel_read and zettel_wait; no export is needed.");
    }

    const held = readDir(dir);
    const cls = classifyRecord(held.txns);
    // SEALED IS AN ON-DISK FACT FIRST, A CLASSIFICATION SECOND. A sealed record whose founding
    // transaction is tampered or missing classifies `malformed-signed` — no regime, no salt — and
    // keying the proof on the classification alone would drop exactly that record into the
    // doc-digest branch, which builds no unsealer and hands `loadDoc` a sealed base. That is the
    // damaged-record path this module preserves copies FOR, so it is the last place to lose the
    // proof. `parseSealedBase` reads the bytes that are actually there, and the byte proof below
    // needs neither a key nor a live chain to run.
    const sealed = parseSealedBase(held.baseJson) !== null
      || (cls.kind === "signed" && cls.regime === "sealed");

    // A PLAINTEXT EXPORT IS A READING, NOT A RECORD (spec §8.3). It is written from the unsealed
    // VIEWS, not copied: base as plaintext, each transaction as its `tv:1` shape with no `sig`.
    // Signatures cover the ciphertext, so an unsealed copy's signatures cannot verify — and the
    // receipt says so, in the spec's own words, rather than leaving a reader to discover it.
    // `clear: true` over a record that was never sealed unseals nothing, so it is just an export:
    // same bytes, same proof, and NO claim about a reading (there was none to make).
    if (exportOpts?.clear === true && sealed) {
      const views = opts?.keysRoot === undefined ? null : viewsOf(dir, opts.keysRoot);
      if (views === null) throw new Error(noKeyToReadSentence(dir));
      mkdirSync(dest, { recursive: true });
      writeFileSync(join(dest, "base.json"), views.baseJson);
      for (const f of views.txns) {
        const target = join(dest, "txns", f.name);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, f.json);
      }
      // PROVE THE READING. A digest proof is unavailable by construction here — the artifact is
      // not a record, so there is no chain to replay it through — so the proof is what a reading
      // can actually promise: every file on disk parses as a transaction, and none went missing.
      const copy = readDir(dest);
      for (const f of copy.txns) {
        try {
          parseAnyTxn(f.json);
        } catch (e) {
          throw new Error(
            `export: the plaintext copy at ${dest} holds a file that is not a transaction ` +
            `(${f.name}: ${(e as Error).message}); the copy is preserved for diagnosis`,
          );
        }
      }
      if (copy.txns.length !== held.txns.length) {
        throw new Error(
          `export: the plaintext copy at ${dest} does not match the held record ` +
          `(held txns=${held.txns.length}, copy txns=${copy.txns.length}); ` +
          "the copy is preserved for diagnosis",
        );
      }
      return {
        dest, txns: copy.txns.length, digest: bytesDigest(copy),
        plaintext: true, note: PLAINTEXT_EXPORT_SENTENCE,
      };
    }

    cpSync(dir, dest, { recursive: true });
    // PROVE THE COPY, both levels: identity equality AND txn-count equality (an identity cannot
    // see a file the walk missed).
    //
    // WHICH identity depends on what the copy is. For a CLEAR or UNSIGNED record it is the
    // convergence check (ADR 015): both sides are replayed and their document digests compared,
    // which catches a copy that lands the same files in a state that reads differently.
    //
    // For a SEALED record it is BYTE equality of every file, and that is deliberate: a digest
    // proof would have to unseal both sides, so a host holding a record it has no key for could
    // not export it at all — and custody is location, not readership. Byte equality proves
    // strictly more about a sealed copy anyway (the ciphertext IS the record, ADR 027's fixed
    // point), and it needs no key to prove it.
    if (sealed) {
      const copy = readDir(dest);
      const mismatch = bytesMismatch(held, copy);
      if (mismatch !== null) {
        // The failed copy is PRESERVED — it is evidence, and records are cheap.
        throw new Error(
          `export: the copy at ${dest} does not match the held record (${mismatch}); ` +
          "the copy is preserved for diagnosis",
        );
      }
      return { dest, txns: copy.txns.length, digest: bytesDigest(copy) };
    }
    const heldRead = readRecord(dir, { keysRoot: opts?.keysRoot });
    const copyRead = readRecord(dest, { keysRoot: opts?.keysRoot });
    const heldDigest = digestOf(docDigest(heldRead.doc));
    const copyDigest = digestOf(docDigest(copyRead.doc));
    if (copyDigest !== heldDigest || copyRead.txns.length !== heldRead.txns.length) {
      throw new Error(
        `export: the copy at ${dest} does not match the held record ` +
        `(held txns=${heldRead.txns.length} ${heldDigest}, copy txns=${copyRead.txns.length} ${copyDigest}); ` +
        `the copy is preserved for diagnosis`,
      );
    }
    return { dest, txns: copyRead.txns.length, digest: copyDigest };
  };

  return { heldRoot, birth, exportTo };
};

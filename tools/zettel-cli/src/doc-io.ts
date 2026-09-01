import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync } from "node:fs";
import { join, dirname, resolve, sep } from "node:path";
import type { TxnFile } from "@zettel/collaboration";
import { isMintableTxnName, seatOfTxnName, seatRefusal } from "@zettel/collaboration/src/seat-grammar.ts";
import { txnFromJson, txnToJson, classifyRecord } from "@zettel/collaboration";
import { suffixHint } from "./shelf.ts";
import { DEFAULT_SERVE_PORT, readServePortChecked } from "./serve-config.ts";

// Doc-directory I/O, extracted from index.ts so it can be unit-tested: index.ts runs a CLI
// dispatch at import time, so nothing defined there is safely importable from a test.

// ---- doc directory on disk -------------------------------------------------

export const readDir = (dir: string): { baseJson: string; txns: TxnFile[] } => {
  const basePath = join(dir, "base.json");
  if (!existsSync(basePath)) throw new Error(`zettel: no base.json in ${dir}${suffixHint(dir)}`);
  const txnsDir = join(dir, "txns");
  const txns: TxnFile[] = [];
  const walk = (d: string, prefix: string): void => {
    if (!existsSync(d)) return;
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isDirectory()) walk(join(d, e.name), rel);
      else if (e.name.endsWith(".json")) txns.push({ name: rel, json: readFileSync(join(d, e.name), "utf8") });
    }
  };
  walk(txnsDir, "");
  return { baseJson: readFileSync(basePath, "utf8"), txns };
};

// THE CHOKE POINT. Every mint — `init`, `append`, `comment`, `reply`, `resolve`, `react`,
// `retract`, and every write verb not yet written — arrives here, so the seat grammar is
// enforced HERE rather than at each door. The doors (the prompt, `--agent`, `ZETTEL_AGENT`,
// the stored seat in seats.json) refuse earlier and with better messages, but this is what
// makes the refusal structural: a new door that forgets to check still cannot mint.
//
// It is also the publish gate for the traversal hole. `--agent "../../evil"` used to write a
// txn OUTSIDE the record directory and exit 0. The grammar closes that for free — `.` is not
// in the alphabet, so `..` is unspellable — and the containment assertion below closes it
// again, explicitly, because a hole that a stranger's first `npx zettel` could fall into is
// not something to guard by implication.
const assertMintable = (dir: string, name: string): void => {
  if (!isMintableTxnName(name)) {
    const seat = seatOfTxnName(name);
    throw new Error(
      seat === null
        ? `refusing to write ${JSON.stringify(name)} — a txn file is named <seat>.<counter-range>.json`
        : `refusing to write a transaction as ${seatRefusal(seat, "the acting seat")}`,
    );
  }
  const txnsRoot = resolve(join(dir, "txns"));
  const target = resolve(join(dir, "txns", name));
  if (target !== txnsRoot && !target.startsWith(txnsRoot + sep)) {
    throw new Error(`refusing to write ${JSON.stringify(name)} — it resolves outside ${txnsRoot}`);
  }
};

// THE SIGNED-RECORD CHOKE (spec §8). A `tv:1` file arrives already signed by a door (Kasten's
// MCP surface or Newsprint) and carries its own proof, so it passes straight through — no
// classification needed, ever. A `tv:0` file is the CLI's own filesystem-direct shape, and a
// signed record must never gain one beside its signed siblings: that would land unsigned
// landfill that quarantines on the next load, a receipt that lied (spec §8). So a `tv:0` write
// is classified first, UNLESS the record has no txns yet — the birth path, where there is
// nothing yet to be signed or unsigned and nothing to classify against.
//
// Cost note: classification means one `readDir` (a full `txns/` read) per `tv:0` write — a
// one-shot CLI cost, accepted (per the brief) rather than threading a cached classification
// through every call site. `tv:1` writes never pay it (the `tv !== 0` return above is before
// any `readDir` call); an unsigned birth's first write DOES call `readDir` (it must, to learn
// there's nothing yet to classify against) but short-circuits on `existing.length === 0` before
// ever calling `classifyRecord` — so it pays one directory read, not the fold.
const refuseTv0IntoSignedRecord = (dir: string, file: TxnFile): void => {
  let tv: unknown;
  try {
    tv = (JSON.parse(file.json) as { readonly tv?: unknown }).tv;
  } catch {
    return; // malformed JSON: not this check's job — the existing write path surfaces the real error
  }
  if (tv !== 0) return;
  const existing = readDir(dir).txns;
  if (existing.length === 0) return; // birth path: nothing yet to classify against
  const cls = classifyRecord(existing);
  if (cls.kind === "signed" || cls.kind === "malformed-signed") {
    throw new Error(signedRefusal(dir));
  }
};

// THE MCP DOOR'S URL ON THIS HOST, derived rather than hardcoded: a host carrying a serve.json
// port would otherwise be handed an address that is wrong for it. Falls back to the compiled
// default when serve.json is unreadable — pointing somewhere is this sentence's whole job, and a
// config error is not the story it is here to tell (`zettel serve` tells that one, loudly, at boot).
const mcpDoorUrl = (): string => {
  const read = readServePortChecked();
  return `http://127.0.0.1:${read.kind === "ok" ? read.port : DEFAULT_SERVE_PORT}/.well-known/zettel/mcp`;
};

/**
 * NAME THE DOOR, NOT THE PRODUCT.
 *
 * This sentence used to read "write through Kasten (MCP or Newsprint)", which named two things
 * that do not exist as anything a reader can run: no binary is called either, and the names
 * appear nowhere but in strings like this one. On 2026-09-01 that cost a whole agent session —
 * it searched PATH, /Applications, the shell profile, and `claude mcp list` for "kasten", found
 * nothing, and correctly concluded the write path was unreachable, while the door was answering
 * on a port it had already found. The record's owner made the same mistake in the same hour,
 * believing Kasten was on his PATH because `zettel` is.
 *
 * So: an ADDRESS, not a product name, and the NEXT refusal named before it is met — a seat that
 * reaches the MCP door still needs a grant, and discovering that as a second surprise is how one
 * dead end becomes two.
 */
const signedRefusal = (dir: string): string =>
  "this record is signed, and no CLI verb can sign — no CLI write can land in it.\n" +
  "Two doors can write here:\n" +
  `  browser  zettel edit ${dir}\n` +
  `  MCP      claude mcp add --transport http colophon ${mcpDoorUrl()}\n` +
  "('zettel serve' prints this host's exact URL.) Through MCP your seat also needs a grant in\n" +
  "this record — if it holds none, that door refuses by name and points at zettel_grant.";

export const writeTxn = (dir: string, file: TxnFile): void => {
  assertMintable(dir, file.name);
  refuseTv0IntoSignedRecord(dir, file);
  const target = join(dir, "txns", file.name);
  mkdirSync(dirname(target), { recursive: true });
  try {
    writeFileSync(target, file.json, { flag: "wx" }); // wx => fail if it exists; atomic, unlike existsSync-then-write
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST")
      throw new Error(`zettel: txn ${file.name} already exists (append-only)`);
    throw err;
  }
};

// A CLI message labels the act without changing its ops or filename. The Client instance is
// deliberately unchanged: CLI clients are one-command-lived, while the bytes written here are
// the durable claim. Re-serializing through txn-io keeps the provisional envelope canonical.
export const withTxnMessage = (file: TxnFile, message: string | null): TxnFile => {
  if (message === null) return file;
  const env = txnFromJson(file.json);
  return {
    name: file.name,
    json: txnToJson({ ...env, meta: { ...env.meta, message } }),
  };
};

// The DOOR is which surface wrote; `meta.origin` is which builder built. One fact per field,
// and additive: a txn with no `door` is PRE-INSTRUMENT, structurally, with no ambiguity for a
// count to inherit. Spreads `...env.meta` first so it composes with `withTxnMessage` in either
// order rather than clobbering whichever ran first.
//
// SURVIVES Task 6b with ZERO production callers left in this file: `envelopeOf` (txn-io.ts) now
// takes a required `door` parameter, so every CLI write path above stamps its door at birth by
// passing it straight into the `Client` verb it calls, rather than patching it on afterwards.
// This function stays exported because Task 7 (meta-tolerance) still needs a standalone
// post-hoc stamper to unit-test `meta.door`/`meta.message` composition in isolation. It is NOT a
// fallback for a caller that "genuinely cannot name a door until after the fact" — no such
// caller exists, in this file or anywhere else in the CLI; that framing was ruled false in
// review (see meta-tolerance.test.ts's `someTxnFile` comment) and survives here only as a test
// seam. Deleting the last test that exercises it is the signal to delete this too.
export const withTxnDoor = (file: TxnFile, door: string): TxnFile => {
  const env = txnFromJson(file.json);
  return { name: file.name, json: txnToJson({ ...env, meta: { ...env.meta, door } }) };
};

// ONE READER FOR EVERY READ PATH (spec §8.1, §8.2, task 8).
//
// Two halves. The behavioural half proves `readRecord` reads a sealed record with the founder's
// key, refuses one it holds no key for in spec §8.2's exact words, and never so much as looks at
// a keystore for a clear record. The STRUCTURAL half proves nothing else in `src/` still calls OR
// IMPORTS `loadDoc` — which is the only thing that can keep the first half true tomorrow. What it
// does NOT claim is that `readRecord` is the only way to build a Doc: `new Client(agent, baseJson,
// txns)` replays the same files too, and routing THAT through unsealed views is the doors slice's
// (Task 10) work, not this gate's.
//
// Fixtures are hand-signed (Task 9's sealed birth does not exist yet), reproducing
// `identity-v2.test.ts`'s sealed shapes and `sync-tracer.test.ts`'s `makeDocDir` in shape rather
// than importing across test files.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { doc as emptyDocOf, materialize, serialize } from "@zettel/model";
import {
  Client, docDigest, loadDoc, mintEpochKey, mintRecordSalt, noKeyToReadSentence,
  parseSealedBase, sameDocument, sealBase, sealContent, sealedHalfOf, signSealedTxnFile, signTxnFile,
  txnFromJson, unsealBase as unsealBaseContent, unsealContent, parseSealedHalf, unwrapEpochKey,
  wrapEpochKey, type TxnFile, type Wrap,
} from "@zettel/collaboration";
import { keyFor } from "../src/keystore.ts";
import { applyFrom, applyOnto, readRecord, replayRecord } from "../src/read-record.ts";
import { signedSealedRecord } from "./signed-fixtures.ts";
import { causalPrefix, reading } from "./helpers/record-reading.ts";

const tmp = (label: string): string => realpathSync(mkdtempSync(join(tmpdir(), label)));
const BASE = serialize(emptyDocOf());

const sealedRecord = () => {
  const keysRoot = tmp("zettel-keys-");
  const founder = "julian";
  const key = keyFor(founder, keysRoot);
  const salt = mintRecordSalt();
  const epochKey = mintEpochKey();

  const client = new Client(founder, BASE);
  const clear: TxnFile[] = [
    client.birth("test/read-record", 0),
    client.append("the sealed reading", "test/read-record", 0),
  ];
  const epochName = clear[0]!.name;

  const sealOne = (file: TxnFile, extra: {
    readonly grant?: { seat: string; keys: string[]; box?: string };
    readonly mint?: { parents: string[]; salt?: string };
    readonly wraps?: readonly Wrap[];
  } = {}): TxnFile => {
    const env = txnFromJson(file.json);
    return signSealedTxnFile(
      {
        name: file.name,
        sealed: {
          epoch: epochName,
          enc: sealContent({
            epochKey, recordSalt: salt, epochName, fileName: file.name,
            plaintext: sealedHalfOf({ meta: env.meta, ops: env.ops }),
          }),
        },
      },
      { agent: founder, range: env.range, seq: env.seq, key: key.publicKey, ...extra },
      key.privateKeyPem,
    );
  };

  const txns: TxnFile[] = [
    sealOne(clear[0]!, {
      grant: { seat: founder, keys: [key.publicKey], box: key.box.publicKey },
      mint: { parents: [], salt },
      wraps: [wrapEpochKey({
        epochKey, recordSalt: salt, epochName,
        granterSeat: founder, granteeSeat: founder, granteeBox: key.box.publicKey,
      })],
    }),
    sealOne(clear[1]!),
  ];
  const sealedBaseJson = sealBase({ epochKey, recordSalt: salt, epochName, baseJson: BASE });

  const write = (label: string, files: readonly TxnFile[], baseJson: string): string => {
    const dir = tmp(label);
    writeFileSync(join(dir, "base.json"), baseJson, "utf8");
    mkdirSync(join(dir, "txns"), { recursive: true });
    for (const f of files) writeFileSync(join(dir, "txns", f.name), f.json, "utf8");
    return dir;
  };

  return {
    keysRoot, founder, key, salt, epochKey, epochName, txns, clear, sealedBaseJson,
    dir: () => write("zettel-sealed-", txns, sealedBaseJson),
    clearDir: () => write("zettel-clear-", clear, BASE),
    write,
  };
};

test("a sealed record read with the founder's key is the same document as its clear twin", () => {
  const r = sealedRecord();
  const dir = r.dir();
  const read = readRecord(dir, { keysRoot: r.keysRoot });

  assert.equal(read.cls.kind === "signed" && read.cls.regime, "sealed");
  assert.deepEqual(read.sealedAbsent, []);
  assert.match(materialize(read.doc), /the sealed reading/);

  // The oracle: the same ops, replayed from the same base, with no sealing anywhere.
  assert.equal(docDigest(read.doc), docDigest(loadDoc(BASE, r.clear, () => { throw new Error("unexpected quarantine"); })));

  // And the same again through a HAND-BUILT unsealer — proving the ring `readRecord` builds is
  // the one this record needs, not merely one that happens to produce a document.
  const handKey = unwrapEpochKey({
    wrap: (JSON.parse(r.txns[0]!.json) as { wraps: Wrap[] }).wraps[0]!,
    recordSalt: r.salt, epochName: r.epochName,
    granterSeat: r.founder, granteeSeat: r.founder,
    granteeBox: r.key.box.publicKey, granteeBoxPrivateKeyPem: r.key.box.privateKeyPem,
  });
  const byHand = loadDoc(r.sealedBaseJson, r.txns, () => { throw new Error("unexpected quarantine"); }, () => {}, {
    unseal: {
      reader: "test-hand-built",
      unsealTxn: (env, name) => parseSealedHalf(unsealContent({
        epochKey: handKey, recordSalt: r.salt, epochName: env.epoch, fileName: name, enc: env.enc,
      })),
      unsealBase: (json) => unsealBaseContent({ epochKey: handKey, recordSalt: r.salt, sealedBaseJson: json }),
    },
  });
  assert.equal(docDigest(read.doc), docDigest(byHand));
});

test("a sealed record this terminal holds no key for refuses in spec §8.2's exact words", () => {
  const r = sealedRecord();
  const dir = r.dir();
  const empty = tmp("zettel-keys-none-");
  assert.throws(
    () => readRecord(dir, { keysRoot: empty }),
    (e: Error) => e.message === noKeyToReadSentence(dir),
  );
  // No keystore in reach at all is the same refusal, not a different one and not a crash.
  assert.throws(
    () => readRecord(dir),
    (e: Error) => e.message === noKeyToReadSentence(dir),
  );
  // Nothing was read: the refusal never falls back to the ciphertext base.
  assert.notEqual(parseSealedBase(readFileSync(join(dir, "base.json"), "utf8")), null);
});

test("a clear record never consults the keystore", () => {
  const r = sealedRecord();
  const dir = r.clearDir();
  const nowhere = join(tmp("zettel-keys-absent-"), "not", "a", "real", "keystore");
  const read = readRecord(dir, { keysRoot: nowhere });
  assert.equal(read.cls.kind, "unsigned");
  assert.match(materialize(read.doc), /the sealed reading/);
  assert.deepEqual(read.sealedAbsent, []);
  assert.equal(existsSync(nowhere), false, "a clear record must not have created a keystore");
  // A SIGNED-but-clear record likewise: signing is not sealing.
  const signed = [
    signTxnFile(r.clear[0]!, { key: r.key.publicKey, grant: { seat: r.founder, keys: [r.key.publicKey] } }, r.key.privateKeyPem),
    signTxnFile(r.clear[1]!, { key: r.key.publicKey }, r.key.privateKeyPem),
  ];
  const signedRead = readRecord(r.write("zettel-signed-clear-", signed, BASE), { keysRoot: nowhere });
  assert.equal(signedRead.cls.kind === "signed" && signedRead.cls.regime, "clear");
  assert.match(materialize(signedRead.doc), /the sealed reading/);
});

test("a file sealed to others is a named absence, and the rest of the record still reads", () => {
  const r = sealedRecord();
  // A well-formed tv:2 file under an epoch nobody wrapped to this reader. Chain-valid (signed by
  // an authorized key), so the fold keeps it; unreadable, so the projection does not.
  const strangerEpoch = "julian.404.json";
  const strangerKey = mintEpochKey();
  const name = "julian.7.json";
  const client = new Client(r.founder, BASE);
  client.birth("test/read-record", 0);
  const carrier = client.append("invisible", "test/read-record", 0);
  const env = txnFromJson(carrier.json);
  const orphan = signSealedTxnFile(
    {
      name,
      sealed: {
        epoch: strangerEpoch,
        enc: sealContent({
          epochKey: strangerKey, recordSalt: r.salt, epochName: strangerEpoch, fileName: name,
          plaintext: sealedHalfOf({ meta: env.meta, ops: env.ops }),
        }),
      },
    },
    { agent: r.founder, range: "7", seq: 7, key: r.key.publicKey },
    r.key.privateKeyPem,
  );
  const dir = r.write("zettel-sealed-partial-", [...r.txns, orphan], r.sealedBaseJson);
  const read = readRecord(dir, { keysRoot: r.keysRoot, onQuarantine: (bad) => assert.fail(`quarantined: ${JSON.stringify(bad)}`) });
  assert.deepEqual(read.sealedAbsent, [{ name, epoch: strangerEpoch }]);
  assert.match(materialize(read.doc), /the sealed reading/);
  assert.equal(/invisible/.test(materialize(read.doc)), false);
});

test("replayRecord replays a subset and refuses a sealed one by the same sentence", () => {
  const r = sealedRecord();
  const firstOnly = replayRecord(r.sealedBaseJson, [r.txns[0]!], "subset", { keysRoot: r.keysRoot });
  assert.equal(/the sealed reading/.test(materialize(firstOnly.doc)), false);
  const whole = replayRecord(r.sealedBaseJson, r.txns, "subset", { keysRoot: r.keysRoot });
  assert.match(materialize(whole.doc), /the sealed reading/);
  assert.throws(
    () => replayRecord(r.sealedBaseJson, r.txns, "docs/secret.zettel"),
    (e: Error) => e.message === noKeyToReadSentence("docs/secret.zettel"),
  );
});

test("a prefix through applyFrom plus a tail through applyOnto equals a full replay", () => {
  // SEALED ON PURPOSE. A sealed record's on-disk `base.json` is CIPHERTEXT, so the tempting
  // shorthand `applyOnto(deserialize(baseJson), txns, ...)` never reaches an assertion — it throws
  // `unsupported doc format version undefined`. `applyFrom` is what unseals a base; `applyOnto` is
  // handed a document and never decides how one was obtained. Testing this on a clear fixture
  // would measure the one shape no real record has.
  const fx = signedSealedRecord();
  const { baseJson, txns, cls, opts } = reading(fx);
  const full = replayRecord(baseJson, txns, fx.dir, opts).doc;

  // Split the log, then enter the second half one step later — with a DOCUMENT, not a baseJson.
  const prefix = causalPrefix(txns, 3);
  const partial = applyFrom(baseJson, prefix, cls, txns, fx.dir, opts).doc;
  const rest = txns.filter((t) => !prefix.includes(t));
  assert.ok(rest.length > 0, "the split left nothing for applyOnto to do");

  const viaOnto = applyOnto(partial, rest, cls, txns, fx.dir, opts).doc;
  assert.equal(sameDocument(viaOnto, full), null);
});

// ---- THE STRUCTURAL GATE ------------------------------------------------------------------
//
// Comments stripped before matching (the same `codeOf` shape `tools/newsprint/web`'s wiring gates
// use, and for the same reason): this gate's subject is the word `loadDoc`, which appears in
// several prose comments explaining why a call site was routed away from it. A gate fooled by its
// own documentation is worse than no gate.
const codeOf = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const SRC = join(import.meta.dirname, "..", "src");
const sources = (): readonly { readonly file: string; readonly code: string }[] =>
  readdirSync(SRC, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith(".ts"))
    .map((e) => {
      const rel = join(e.parentPath.slice(SRC.length + 1), e.name);
      return { file: rel, code: codeOf(readFileSync(join(e.parentPath, e.name), "utf8")) };
    });

const countOf = (code: string, needle: RegExp): number => code.match(needle)?.length ?? 0;

// THE SECOND TOKEN GATE (2026-09-24). `loadDoc` now takes a pre-computed classification, and the
// gate above already keeps every other module away from `loadDoc` entirely — so the parameter
// cannot be reached from outside. What CAN be reached is `applyFrom`, which takes a `cls` from its
// caller and trusts it. A classification computed over a different set than the one it vouches for
// is a second source of truth for who may write: validate a tail, find no founding self-grant,
// withhold everything — or worse, validate the wrong set and apply what it should not.
//
// So `applyFrom(` is allow-listed by file, not banned outright: the reader in Task 5 needs it.
// Adding a name here is the deliberate act of saying "this caller can vouch for its cls".
//
// `applyOnto` is the SAME door one step later — it takes the same `cls` on the same trust, and
// differs only in already holding the document — so it is gated by the same list. A gate that
// named only `applyFrom` would be a gate the cheaper sibling walks straight past.
//
// `record-readings.ts` joined the list in Task 5. What it vouches for changed in fix round 1, so
// the argument is restated here rather than left as the retired one: it computes `classifyRecord`
// over the log AS IT STANDS and passes that, so the classification does describe the set being
// applied. An earlier version carried the previous fold instead, and that was a verification
// bypass — `loadOnto` excludes only the names the fold quarantined, so a file the fold never saw
// was applied unchecked.
//
// A CALLER OF `applyOnto` VOUCHES FOR TWO THINGS, NOT ONE, and the second is the one a widener
// will miss. `applyOnto` applies a tail onto a document somebody else produced, so beyond "this
// `cls` describes these transactions" the caller must also promise that **every file already in
// that document is still applied under the new log** — the fold's verdict is one way that can
// change, and whether this reader can OPEN a sealed file is the other (a §4.5 rewrap heal carries
// no grant and no revoke, so nothing about the tail announces it). `record-readings.ts` answers
// the first by re-folding and the second by refusing to grow a reading that holds any
// `sealedAbsent`. Read `grow`'s own note before widening this list.
const APPLY_FROM_CALLERS = new Set(["read-record.ts", "open-record.ts", "record-readings.ts"]);

test("applyFrom/applyOnto are called only where the caller can vouch for the classification", () => {
  const files = sources();
  assert.equal(files.length > 0, true, "the source tree must not be empty");

  // POSITIVE FIRST, so this cannot pass by finding nothing: `replayRecord` is itself the
  // composition `classifyRecord -> applyFrom`, so read-record.ts must contain a call.
  const own = files.find((f) => f.file === "read-record.ts");
  assert.ok(own, "read-record.ts must exist");
  assert.equal(
    countOf(own!.code, /\bapplyFrom\(/g) >= 1, true,
    "read-record.ts should call applyFrom -- replayRecord is defined as its composition",
  );

  const strangers = files
    .filter((f) => !APPLY_FROM_CALLERS.has(f.file))
    .map((f) => ({ file: f.file, n: countOf(f.code, /\bapplyFrom\b|\bapplyOnto\b/g) }))
    .filter((x) => x.n > 0);
  assert.deepEqual(
    strangers, [],
    "applyFrom/applyOnto take a classification on trust; add the file to APPLY_FROM_CALLERS deliberately, or use readRecord",
  );
});

test("no read path in src/ calls or imports loadDoc or loadOnto except read-record.ts", () => {
  const files = sources();
  assert.equal(files.length > 0, true, "the source tree must not be empty");

  // POSITIVE FIRST, so this can never pass by finding nothing. The sweep replaced nine distinct
  // `loadDoc` call sites; if `readRecord` is not actually wired into that many places, the
  // absence of `loadDoc` below means the readers were deleted, not routed.
  const callers = files.filter((f) => f.file !== "read-record.ts");
  const readRecordCalls = callers.reduce((n, f) => n + countOf(f.code, /\breadRecord\(/g), 0)
    + callers.reduce((n, f) => n + countOf(f.code, /\breplayRecord\(/g), 0);
  assert.equal(
    readRecordCalls >= 9, true,
    `expected at least 9 readRecord/replayRecord call sites outside read-record.ts, found ${readRecordCalls}`,
  );

  // AND THE NEGATIVE, IN TWO ARMS. `read-record.ts` is the one place allowed to say it.
  //
  // `loadOnto` is banned by the same arms. It is the same reading with the deserialize already
  // done, so a module that called it would be the second reader this gate exists to prevent —
  // and, because it is handed an `unsealOf` rather than deriving one, a wronger reader than a
  // stray `loadDoc` would have been.
  const stragglers = callers
    .map((f) => ({ file: f.file, n: countOf(f.code, /\bloadDoc\(|\bloadOnto\(/g) }))
    .filter((x) => x.n > 0);
  assert.deepEqual(stragglers, [], `loadDoc(/loadOnto( must appear only in read-record.ts`);

  // THE CALL-SITE ARM ALONE IS DEFEATED BY ONE WORD (fix 1, review Important 1). The pre-image of
  // `links-verb.ts` said `import { loadDoc as loadFromDir }` and called `loadFromDir(...)` -- a
  // real second reader that the `loadDoc(` pattern above could never see, because the token it
  // bans never appears at the call. So ban the IMPORT too: `/import\s*\{[^}]*\bloadDoc\b/`
  // matches the plain name and every alias of it, which is what makes this arm the one that
  // actually closes the class rather than one spelling of it.
  const importers = callers
    .map((f) => ({ file: f.file, n: countOf(f.code, /import\s*\{[^}]*\b(?:loadDoc|loadOnto)\b/g) }))
    .filter((x) => x.n > 0);
  assert.deepEqual(importers, [], `loadDoc/loadOnto must be imported only by read-record.ts (aliases included)`);

  // And exactly one module builds an unsealer.
  const builders = files
    .map((f) => ({ file: f.file, n: countOf(f.code, /\bunsealerFrom\(|\bunsealerFor\(/g) }))
    .filter((x) => x.n > 0 && x.file !== "epoch-keys.ts");
  assert.deepEqual(builders.map((b) => b.file), ["read-record.ts"]);
});

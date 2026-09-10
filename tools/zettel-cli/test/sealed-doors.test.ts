// THE DOORS SEAL (E2EE spec §2.5, §4.2, §4.4, §4.5, §7, §8.1). Task 10.
//
// Every fixture here births through `custodyHandlers(held, { keysRoot })` and takes the SEALED
// default (task 9) — this file is the one place that asserts what the write doors do when the
// record they are writing into is sealed. `txn-door.test.ts` keeps the clear (tv:1) doors; the
// two files are twins, not duplicates: a claim about the tv:1 chain belongs there, a claim about
// ciphertext, epochs, wraps, heals and evictions belongs here.
//
// The partition scene's forked epochs are HAND-SIGNED (the `mintByHand` helper below), because no
// door mints two concurrent epochs — that is what a partition IS, and reproducing one takes two
// minters who never saw each other.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  Client, classifyRecord, epochsOf, healOwedRefusal, mintEpochKey, nextCounterFor, parseAnyTxn,
  regimeClearInSealed, regimeSealedInClear, revokeEvictionSentence, sealContent, sealedHalfOf,
  sealedUnderReceipt, signSealedTxnFile, signTxnFile, wrapEpochKey,
  type RecordClass, type TxnFile,
} from "@zettel/collaboration";
import { custodyHandlers } from "../src/custody.ts";
import { zettelTools } from "../src/mcp-tools.ts";
import type { McpCtx, McpRecordEntry, McpTool } from "../src/mcp.ts";
import { readDir, writeTxn } from "../src/doc-io.ts";
import { keyFor } from "../src/keystore.ts";
import { grantAtDoor, revokeAtDoor, writeAtDoor } from "../src/identity-door.ts";
import { acceptTxn } from "../src/txn-door.ts";
import { relayHandlers } from "../src/relay-handlers.ts";
import { heldEpochsFor, viewsOf } from "../src/epoch-keys.ts";
import { readRecord } from "../src/read-record.ts";
import { bodyReadings } from "../src/reading.ts";

const tmp = (label: string): string => realpathSync(mkdtempSync(join(tmpdir(), label)));
const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");

type Signed = Extract<RecordClass, { readonly kind: "signed" }>;
const signedOf = (txns: readonly TxnFile[]): Signed => {
  const cls = classifyRecord(txns);
  if (cls.kind !== "signed") throw new Error(`expected a signed record, got ${cls.kind}`);
  return cls;
};

/** A sealed held record, born through the real custody door. `dir` is its directory. */
const sealed = (label: string): { held: string; keysRoot: string; dir: string; custody: ReturnType<typeof custodyHandlers> } => {
  const held = tmp(`sealed-doors-${label}-`);
  const keysRoot = tmp(`sealed-doors-${label}-keys-`);
  const custody = custodyHandlers(held, { keysRoot });
  const receipt = custody.birth("notebook", "julian");
  assert.equal(receipt.regime, "sealed", "fixture sanity: birth seals by default");
  return { held, keysRoot, dir: join(held, "notebook.zettel"), custody };
};

/** The text a reader actually sees, one line per non-empty body block (an empty base document
 *  carries one empty paragraph, which is scaffolding, not a reading). */
const bodyTextOf = (doc: Parameters<typeof bodyReadings>[0]): string =>
  bodyReadings(doc).map((b) => b.text).filter((t) => t !== "").join("\n");
const textOf = (dir: string, keysRoot: string): string =>
  bodyTextOf(readRecord(dir, { keysRoot }).doc);

/** The counter interval a txn FILENAME claims. The allocator ledger is the range tokens, never
 *  the names, so two distinct names can still collide: `ada.2.json` and `ada.2-27.json` are
 *  different files that both spend counter 2, which is an overlapping PositionId, silently. */
const rangeOf = (name: string): { seat: string; from: number; to: number } => {
  const m = /^(.*)\.(\d+)(?:-(\d+))?\.json$/.exec(name);
  if (m === null) throw new Error(`not a txn filename: ${name}`);
  return { seat: m[1]!, from: Number(m[2]), to: Number(m[3] ?? m[2]) };
};

/** No two files in `names` spend the same counter in the same seat's space. */
const assertDisjointRanges = (names: readonly string[]): void => {
  const rows = names.map(rangeOf);
  for (let i = 0; i < rows.length; i++) {
    for (let j = i + 1; j < rows.length; j++) {
      const a = rows[i]!;
      const b = rows[j]!;
      if (a.seat !== b.seat) continue;
      assert.ok(a.to < b.from || b.to < a.from,
        `${names[i]} and ${names[j]} both spend a counter in ${a.seat}'s space`);
    }
  }
};

/** `1 + the highest seq present` — the Lamport discipline every writer in this house follows. */
const nextSeq = (txns: readonly TxnFile[]): number =>
  txns.reduce((m, t) => Math.max(m, parseAnyTxn(t.json).seq), -1) + 1;

/** A carrier minted against the record's UNSEALED views — exactly what `clientFor` hands a door. */
const carrier = (dir: string, keysRoot: string, seat: string, text: string): TxnFile => {
  const views = viewsOf(dir, keysRoot);
  if (views === null) throw new Error("fixture: no key to read this record");
  return new Client(seat, views.baseJson, views.txns).append(text, "test", 0);
};

/** A minting transaction, hand-signed: the one shape no single door produces twice concurrently. */
const mintByHand = (
  dir: string, keysRoot: string, salt: string, minter: string, range: string, seq: number,
  parents: readonly string[], wrapTo: readonly string[],
  extra: { readonly revoke?: { grant: string; frontier: number } } = {},
): { file: TxnFile; epochKey: Buffer } => {
  const name = `${minter}.${range}.json`;
  // A hand-picked range is still a claim on the ledger: assert it does not overlap one already
  // spent, or the fixture itself plants the very defect these tests exist to catch.
  assertDisjointRanges([...readDir(dir).txns.map((t) => t.name), name]);
  const epochKey = mintEpochKey();
  const key = keyFor(minter, keysRoot);
  const enc = sealContent({
    epochKey, recordSalt: salt, epochName: name, fileName: name,
    plaintext: sealedHalfOf({ meta: { agent: minter, origin: "epoch" }, ops: [] }),
  });
  const file = signSealedTxnFile(
    { name, sealed: { epoch: name, enc } },
    {
      agent: minter, range, seq, key: key.publicKey,
      mint: { parents },
      wraps: wrapTo.map((to) => wrapEpochKey({
        epochKey, recordSalt: salt, epochName: name,
        granterSeat: minter, granteeSeat: to, granteeBox: keyFor(to, keysRoot).box.publicKey,
      })),
      ...(extra.revoke === undefined ? {} : { revoke: extra.revoke }),
    },
    key.privateKeyPem,
  );
  writeTxn(dir, file);
  return { file, epochKey };
};

// ── 1. The write door seals ───────────────────────────────────────────────────────────────────

test("writeAtDoor: a plain write into a sealed record lands as tv:2 under epoch zero, and the reading shows the text", () => {
  const { dir, keysRoot } = sealed("write");
  const founding = readDir(dir).txns[0]!;

  const file = carrier(dir, keysRoot, "julian", "hello from behind the seal");
  const { txns } = readDir(dir);
  const landed = writeAtDoor(dir, file, "julian", txns, { keysRoot });
  assert.equal(landed.name, file.name, "the door returns the name it wrote");
  assert.equal(landed.note, undefined, "nothing is owed on a quiet record, so no receipt note");

  const onDisk = readDir(dir).txns.find((t) => t.name === file.name)!;
  const env = parseAnyTxn(onDisk.json);
  assert.equal(env.tv, 2, "the door sealed it: tv:2 on disk, never the tv:0 it was handed");
  if (env.tv !== 2) throw new Error("unreachable");
  assert.equal(env.epoch, founding.name, "epoch zero is named by the founding file (§4.1)");
  assert.equal(env.agent, "julian");
  assert.ok(!onDisk.json.includes("hello from behind the seal"), "the plaintext is not in the bytes");

  // The record still reads — the ciphertext replays to the document it carries.
  assert.equal(textOf(dir, keysRoot), "hello from behind the seal");
  const cls = signedOf(readDir(dir).txns);
  assert.equal(cls.quarantined.length, 0, `nothing quarantines: ${JSON.stringify(cls.quarantined)}`);
  assert.equal(cls.valid.size, 2);
});

test("zettel read renders a sealed held record's text through the CLI's own Client", () => {
  const xdg = tmp("sealed-doors-cli-xdg-");
  const held = tmp("sealed-doors-cli-held-");
  const keysRoot = join(xdg, "zettel", "keys"); // exactly what `defaultKeysRoot()` resolves to
  const custody = custodyHandlers(held, { keysRoot });
  custody.birth("notebook", "julian");
  const dir = join(held, "notebook.zettel");
  const file = carrier(dir, keysRoot, "julian", "a line the terminal must be able to read");
  writeAtDoor(dir, file, "julian", readDir(dir).txns, { keysRoot });

  const out = execFileSync("node", ["--import", "tsx", "src/index.ts", "read", dir], {
    cwd: CLI_DIR, encoding: "utf8", env: { ...process.env, XDG_DATA_HOME: xdg },
  });
  assert.match(out, /a line the terminal must be able to read/);
});

// ── 2. The grant door wraps ───────────────────────────────────────────────────────────────────

test("grantAtDoor: a sealed grant publishes the grantee's box and one wrap per epoch the granter holds; the grantee reads everything", () => {
  const { held, dir, keysRoot } = sealed("grant");
  const keysRootB = tmp("sealed-doors-grant-keys-b-"); // nik's own machine
  const nikKey = keyFor("nik", keysRootB);

  writeAtDoor(dir, carrier(dir, keysRoot, "julian", "written before nik arrived"), "julian", readDir(dir).txns, { keysRoot });

  const ctx = { resolveDir: (name: string) => (name === "notebook" ? { dir } : null) };
  const result = grantAtDoor(ctx, keysRoot)({
    record: "notebook", seat: "julian", grantee: "nik",
    key: nikKey.publicKey, box: nikKey.box.publicKey,
  });
  assert.equal(result.ok, true, result.ok ? "" : result.refusal);

  const grantFile = readDir(dir).txns.find((t) => t.name.startsWith("julian.") && t.name !== readDir(dir).txns[0]!.name
    && (parseAnyTxn(t.json) as { grant?: unknown }).grant !== undefined)!;
  const env = parseAnyTxn(grantFile.json);
  assert.equal(env.tv, 2, "a grant into a sealed record is itself sealed");
  if (env.tv !== 2) throw new Error("unreachable");
  assert.equal(env.grant!.seat, "nik");
  assert.deepEqual(env.grant!.keys, [nikKey.publicKey]);
  assert.equal(env.grant!.box, nikKey.box.publicKey, "the grantee's box key is published in the clear (§3.1)");
  assert.equal(env.mint, undefined, "a grant does not mint (§4.2): the grantee joins the current epochs");
  const founding = readDir(dir).txns.find((t) => t.name.endsWith(".0.json"))!;
  assert.deepEqual(env.wraps!.map((w) => ({ epoch: w.epoch, to: w.to })), [{ epoch: founding.name, to: "nik" }]);

  // nik, on their own machine with only their own key, reads the whole record.
  assert.equal(textOf(dir, keysRootB), "written before nik arrived");
  assert.deepEqual(readRecord(dir, { keysRoot: keysRootB }).sealedAbsent, [], "nik holds every epoch");
  assert.ok(held.length > 0);
});

// ── 3. The revoke door mints, and evicts ──────────────────────────────────────────────────────

test("revokeAtDoor: the revoke mints an epoch named by its own file, wraps only the survivors, and the receipt carries the eviction sentence", () => {
  const { dir, keysRoot } = sealed("revoke");
  const keysRootB = tmp("sealed-doors-revoke-keys-b-");
  const nikKey = keyFor("nik", keysRootB);
  const ctx = { resolveDir: (name: string) => (name === "notebook" ? { dir } : null) };

  const founding = readDir(dir).txns[0]!;
  assert.equal(grantAtDoor(ctx, keysRoot)({
    record: "notebook", seat: "julian", grantee: "nik", key: nikKey.publicKey, box: nikKey.box.publicKey,
  }).ok, true);
  writeAtDoor(dir, carrier(dir, keysRoot, "julian", "before the revoke"), "julian", readDir(dir).txns, { keysRoot });
  assert.equal(textOf(dir, keysRootB), "before the revoke", "nik reads the record while a member");

  const landedNames: string[] = [];
  const result = revokeAtDoor(ctx, keysRoot, { onLanded: (_d, files) => landedNames.push(...files) })(
    { record: "notebook", seat: "julian", target: "nik" },
  );
  assert.equal(result.ok, true, result.ok ? "" : result.refusal);
  if (!result.ok) throw new Error("unreachable");
  const receipt = JSON.parse(result.receipt) as {
    revoked: string; epoch: string; wrapped: number; healed: boolean;
    evictionSentence: string; readForeverSentence?: string;
  };
  assert.equal(receipt.revoked, "nik");
  assert.equal(receipt.healed, false, "a quiet record's revoke folds no heal in");
  assert.equal(receipt.wrapped, 1, "julian is the only survivor");
  assert.equal(receipt.readForeverSentence, undefined, "the clear record's sentence is replaced, not printed beside (§7)");
  assert.equal(receipt.evictionSentence, revokeEvictionSentence("nik", [founding.name], receipt.epoch));
  assert.deepEqual(landedNames, [receipt.epoch], "the revoke rings the bell: others must learn this epoch");

  // The minted epoch IS the revoke's own file, wrapped to julian alone.
  const minted = readDir(dir).txns.find((t) => t.name === receipt.epoch)!;
  const env = parseAnyTxn(minted.json);
  if (env.tv !== 2) throw new Error("a sealed record's revoke is tv:2");
  assert.equal(env.epoch, receipt.epoch, "the mint seals its own half under the epoch it mints");
  assert.deepEqual(env.mint!.parents, [founding.name], "parents are the tips the minter saw");
  assert.deepEqual(env.wraps!.map((w) => w.to), ["julian"], "never a wrap to the revoked seat (§7)");
  assert.equal(env.revoke!.frontier >= 0, true);

  // The next write seals under the NEW epoch, and nik can never read it.
  const after = writeAtDoor(dir, carrier(dir, keysRoot, "julian", "after the revoke"), "julian", readDir(dir).txns, { keysRoot });
  const afterEnv = parseAnyTxn(readDir(dir).txns.find((t) => t.name === after.name)!.json);
  if (afterEnv.tv !== 2) throw new Error("unreachable");
  assert.equal(afterEnv.epoch, receipt.epoch, "the writer seals under the tip, which is now the revoke's epoch");

  const nikReads = readRecord(dir, { keysRoot: keysRootB });
  assert.equal(bodyTextOf(nikReads.doc), "before the revoke",
    "nik keeps the history it was wrapped into, and gains nothing after (§7)");
  assert.deepEqual(nikReads.sealedAbsent.map((a) => a.name).sort(), [after.name, receipt.epoch].sort(),
    "the post-revoke files are named absences to nik, not content");
});

// ── 4. The partition, and the heal ────────────────────────────────────────────────────────────

/** The spec's §4.7 partition, built on disk: two concurrent revokes off epoch zero, both tainted. */
const partition = (label: string, seed?: string) => {
  const { held, dir, keysRoot } = sealed(label);
  const ctx = { resolveDir: (name: string) => (name === "notebook" ? { dir } : null) };
  const grant = grantAtDoor(ctx, keysRoot);
  for (const seat of ["nik", "ada", "wen"]) {
    const r = grant({ record: "notebook", seat: "julian", grantee: seat });
    assert.equal(r.ok, true, r.ok ? "" : r.refusal);
  }
  // Optional content, written BEFORE the fork (a comment needs a block to hang on, and writing
  // one after the fork would heal it).
  if (seed !== undefined) {
    writeAtDoor(dir, carrier(dir, keysRoot, "julian", seed), "julian", readDir(dir).txns, { keysRoot });
  }
  const txns = readDir(dir).txns;
  const cls = signedOf(txns);
  const salt = cls.salt!;
  const zero = epochsOf(cls, txns).tips[0]!;
  const grantOf = (seat: string): string => txns.find((t) => {
    const e = parseAnyTxn(t.json);
    return e.tv === 2 && e.grant?.seat === seat;
  })!.name;

  // Two revokes by julian's two sessions, neither aware of the other: both name epoch zero as
  // their only parent, and each wraps the member the OTHER has just revoked — so both taint.
  const seq = nextSeq(txns);
  const next = nextCounterFor(txns.map((t) => t.name), "julian"); // never a range already spent
  const k1 = mintByHand(dir, keysRoot, salt, "julian", String(next), seq, [zero], ["julian", "ada", "wen"],
    { revoke: { grant: grantOf("nik"), frontier: 99 } });
  const k2 = mintByHand(dir, keysRoot, salt, "julian", String(next + 1), seq, [zero], ["julian", "ada", "nik"],
    { revoke: { grant: grantOf("wen"), frontier: 99 } });
  return { held, dir, keysRoot, zero, k1: k1.file.name, k2: k2.file.name };
};

test("the partition: an eligible writer heals FIRST and seals under the heal; both files land, the heal named first", () => {
  const { dir, keysRoot, k1, k2 } = partition("partition");
  const before = readDir(dir).txns;
  const view = epochsOf(signedOf(before), before);
  assert.deepEqual([...view.tips].sort(), [k1, k2].sort(), "fixture: two tips");
  assert.deepEqual([...view.tainted].sort(), [k1, k2].sort(), "fixture: both tainted");
  assert.equal(view.healOwed, true);
  assert.equal(view.expectedHealer, "ada");

  const landed: string[] = [];
  const file = carrier(dir, keysRoot, "ada", "the write that heals");
  const result = writeAtDoor(dir, file, "ada", before, { keysRoot }, { syncRoot: tmp("sealed-doors-partition-sync-"), onLanded: (_d, files) => landed.push(...files) });

  const after = readDir(dir).txns;
  assert.equal(after.length, before.length + 2, "two files land: the heal, then the write");
  assert.equal(landed.length, 2);
  assert.equal(landed[1], result.name, "the write is second");
  const healName = landed[0]!;
  assert.notEqual(healName, result.name);

  const heal = parseAnyTxn(after.find((t) => t.name === healName)!.json);
  if (heal.tv !== 2) throw new Error("the heal is sealed");
  assert.deepEqual([...heal.mint!.parents].sort(), [k1, k2].sort(), "the heal's parents are every tip (§4.5)");
  assert.deepEqual(heal.wraps!.map((w) => w.to).sort(), ["ada", "julian"],
    "wrapped to exactly the merged member set, never to a revoked seat (§4.5)");
  assert.equal(heal.epoch, healName, "the heal seals its own empty half under the epoch it mints");

  const written = parseAnyTxn(after.find((t) => t.name === result.name)!.json);
  if (written.tv !== 2) throw new Error("unreachable");
  assert.equal(written.epoch, healName, "the write is sealed under the heal, not under a tainted tip");

  // The debt is settled: one tip, untainted, fully covered.
  const healedView = epochsOf(signedOf(after), after);
  assert.deepEqual(healedView.tips, [healName]);
  assert.equal(healedView.healOwed, false);
  assert.equal(healedView.tainted.size, 0);
  assert.equal(textOf(dir, keysRoot), "the write that heals");
});

test("the partition: an INELIGIBLE writer holding no untainted tip is refused with the spec's exact sentence, and nothing lands", () => {
  const { dir, keysRoot, k1 } = partition("partition-refuse");
  const before = readDir(dir).txns;
  // nik was revoked by k1 and wrapped by k2 — it holds epoch zero and k2, never k1, and both
  // tips are tainted, so there is no safe epoch for it to seal under.
  const held = heldEpochsFor(before, "nik", keysRoot);
  assert.equal(held.has(k1), false, "fixture: nik holds no wrap for k1");

  const file = carrier(dir, keysRoot, "nik", "a write with nowhere safe to go");
  assert.throws(
    () => writeAtDoor(dir, file, "nik", before, { keysRoot }),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.equal(err.message, healOwedRefusal(k1, "ada"), "the spec's sentence, verbatim");
      return true;
    },
  );
  assert.equal(readDir(dir).txns.length, before.length, "refused, so nothing was written — not even a heal");
});

test("an ineligible writer holding a SAFE tip seals under it and the receipt names the debt (§4.4)", () => {
  const { dir, keysRoot } = sealed("debt");
  const ctx = { resolveDir: (name: string) => (name === "notebook" ? { dir } : null) };
  const grant = grantAtDoor(ctx, keysRoot);
  for (const seat of ["ada", "wen"]) assert.equal(grant({ record: "notebook", seat: "julian", grantee: seat }).ok, true);

  const txns = readDir(dir).txns;
  const cls = signedOf(txns);
  const zero = epochsOf(cls, txns).tips[0]!;
  const seq = nextSeq(txns);
  // Two heals mint concurrently off epoch zero: julian's covers every member, ada's forgets wen.
  const names = txns.map((t) => t.name);
  const h1 = mintByHand(dir, keysRoot, cls.salt!, "julian", String(nextCounterFor(names, "julian")), seq, [zero], ["julian", "ada", "wen"]).file.name;
  const h2 = mintByHand(dir, keysRoot, cls.salt!, "ada", String(nextCounterFor(names, "ada")), seq, [zero], ["julian", "ada"]).file.name;

  const before = readDir(dir).txns;
  const view = epochsOf(signedOf(before), before);
  assert.deepEqual([...view.tips].sort(), [h1, h2].sort());
  assert.equal(view.healOwed, true, "h2 is under-covered: wen lacks it");
  assert.deepEqual(view.eligible, ["ada", "julian"]);

  const result = writeAtDoor(dir, carrier(dir, keysRoot, "wen", "wen writes anyway"), "wen", before, { keysRoot });
  assert.equal(readDir(dir).txns.length, before.length + 1, "an ineligible writer mints no heal");
  const env = parseAnyTxn(readDir(dir).txns.find((t) => t.name === result.name)!.json);
  if (env.tv !== 2) throw new Error("unreachable");
  assert.equal(env.epoch, h1, "sealed under the canonically-first UNTAINTED tip this writer holds");
  assert.equal(result.note, sealedUnderReceipt(h1, "ada", 0), "the receipt carries the standing debt, verbatim");
});

// ── 5. Regime: both doors, one voice (§2.5) ───────────────────────────────────────────────────

test("regime: a tv:1 body into a sealed record is refused with the SAME sentence at the host door and the relay's gate", () => {
  const { dir, keysRoot } = sealed("regime-clear-in-sealed");
  const { baseJson, txns } = readDir(dir);
  const founding = txns[0]!;

  // A perfectly well-formed CLEAR transaction, signed by the founder's own authorized key.
  const views = viewsOf(dir, keysRoot)!;
  const minted = new Client("julian", views.baseJson, views.txns).append("a clear line", "test", 0);
  const key = keyFor("julian", keysRoot);
  const clearFile = signTxnFile(minted, { key: key.publicKey }, key.privateKeyPem);
  assert.equal((JSON.parse(clearFile.json) as { tv: number }).tv, 1);

  const hostDoor = acceptTxn(keysRoot);
  const hostSays = hostDoor(dir, clearFile.name, clearFile.json);
  assert.deepEqual(hostSays, { ok: false, refusal: `refused: ${regimeClearInSealed(clearFile.name)}` });
  assert.equal(readDir(dir).txns.length, 1, "refused, so nothing landed");

  // The relay's gate, over an independently-created mailbox holding the IDENTICAL founding bytes.
  const relay = relayHandlers(tmp("sealed-doors-regime-relay-"));
  const created = relay.create({ base: baseJson, founding: { name: founding.name, json: founding.json } }) as
    { status: number; body: { recordId: string } };
  assert.equal(created.status, 201, "a sealed record's founding transaction opens a mailbox");
  const relaySays = relay.txnPost(created.body.recordId, { name: clearFile.name, json: clearFile.json }) as
    { status: number; body: { error: string } };
  assert.equal(relaySays.status, 403);
  assert.equal(relaySays.body.error, hostSays.ok ? "" : hostSays.refusal, "the two doors must speak with one voice");
});

test("regime: a tv:2 body into a CLEAR record is refused with the mirror sentence at both doors", () => {
  const held = tmp("sealed-doors-regime-mirror-");
  const keysRoot = tmp("sealed-doors-regime-mirror-keys-");
  const custody = custodyHandlers(held, { keysRoot });
  custody.birth("notebook", "julian", { clear: true });
  const dir = join(held, "notebook.zettel");
  const { baseJson, txns } = readDir(dir);
  const founding = txns[0]!;
  const key = keyFor("julian", keysRoot);

  // A SEALED transaction offered to a record that has been clear since birth. Its `enc` is never
  // opened by anyone: the refusal fires on the dialect, before any key is consulted.
  const name = "julian.1.json";
  const sealedFile = signSealedTxnFile(
    { name, sealed: { epoch: founding.name, enc: "AA" } },
    { agent: "julian", range: "1", seq: nextSeq(txns), key: key.publicKey },
    key.privateKeyPem,
  );

  const hostSays = acceptTxn(keysRoot)(dir, name, sealedFile.json);
  assert.deepEqual(hostSays, { ok: false, refusal: `refused: ${regimeSealedInClear(name)}` });

  const relay = relayHandlers(tmp("sealed-doors-regime-mirror-relay-"));
  const created = relay.create({ base: baseJson, founding: { name: founding.name, json: founding.json } }) as
    { status: number; body: { recordId: string } };
  assert.equal(created.status, 201);
  const relaySays = relay.txnPost(created.body.recordId, { name, json: sealedFile.json }) as
    { status: number; body: { error: string } };
  assert.equal(relaySays.status, 403);
  assert.equal(relaySays.body.error, hostSays.ok ? "" : hostSays.refusal, "one voice, both directions");
});

// ── 6. Signature before unsealing, and the wire's own tv:0 path ───────────────────────────────

test("a flipped ciphertext byte is refused by the SIGNATURE, before any key is touched", () => {
  const { dir, keysRoot } = sealed("tamper");
  const file = carrier(dir, keysRoot, "julian", "the real sealed line");
  const landed = writeAtDoor(dir, file, "julian", readDir(dir).txns, { keysRoot });
  const onDisk = readDir(dir).txns.find((t) => t.name === landed.name)!;

  const env = JSON.parse(onDisk.json) as { enc: string };
  const flipped = onDisk.json.replace(
    `"enc":"${env.enc}"`,
    `"enc":"${env.enc.slice(0, -2)}${env.enc.slice(-2) === "AA" ? "AB" : "AA"}"`,
  );
  assert.notEqual(flipped, onDisk.json);

  const decision = acceptTxn(keysRoot)(dir, landed.name, flipped);
  assert.equal(decision.ok, false);
  if (decision.ok) throw new Error("unreachable");
  assert.match(decision.refusal, /signature does not verify/);
});

test("acceptTxn: a tv:0 body into a sealed record is SEALED AND SIGNED at the door — Newsprint's POST /txn path", () => {
  const { dir, keysRoot } = sealed("accept-tv0");
  const founding = readDir(dir).txns[0]!;
  const minted = carrier(dir, keysRoot, "julian", "posted in the clear, stored sealed");
  assert.equal((JSON.parse(minted.json) as { tv: number }).tv, 0, "the browser posts tv:0");

  const decision = acceptTxn(keysRoot)(dir, minted.name, minted.json);
  assert.equal(decision.ok, true);
  if (!decision.ok) throw new Error("unreachable");
  const env = parseAnyTxn(decision.bytes);
  assert.equal(env.tv, 2, "the door sealed the posted bytes");
  if (env.tv !== 2) throw new Error("unreachable");
  assert.equal(env.epoch, founding.name);
  assert.ok(!decision.bytes.includes("posted in the clear"), "the plaintext is not in the stored bytes");

  writeFileSync(join(dir, "txns", minted.name), decision.bytes);
  assert.equal(textOf(dir, keysRoot), "posted in the clear, stored sealed");
});

test("acceptTxn: an ungranted seat's tv:0 post into a sealed record is refused before anything is sealed", () => {
  const { dir, keysRoot } = sealed("accept-ungranted");
  const views = viewsOf(dir, keysRoot)!;
  const minted = new Client("nik", views.baseJson, views.txns).append("an impostor's line", "test", 0);
  const decision = acceptTxn(keysRoot)(dir, minted.name, minted.json);
  assert.equal(decision.ok, false);
  if (decision.ok) throw new Error("unreachable");
  assert.match(decision.refusal, /holds no granted key in this record/);
  assert.equal(readDir(dir).txns.length, 1);
});

test("readFileSync is never needed to prove a wrap: a granter who holds no epoch cannot grant into a sealed record", () => {
  // A record whose founder's keystore is gone: the granter is authorized on paper (the chain says
  // so) but holds no epoch key, so it has nothing to wrap and refuses by name rather than minting
  // a grant that admits a member who could never read.
  const { dir, keysRoot } = sealed("grant-no-epoch");
  const emptyKeys = tmp("sealed-doors-grant-no-epoch-empty-");
  // Give the empty keystore julian's SIGNING key but not the box key that opens the wraps.
  const real = keyFor("julian", keysRoot);
  const path = join(emptyKeys, "julian.pem");
  writeFileSync(path, readFileSync(real.path, "utf8"), { mode: 0o600 });

  const ctx = { resolveDir: (name: string) => (name === "notebook" ? { dir } : null) };
  const result = grantAtDoor(ctx, emptyKeys)({ record: "notebook", seat: "julian", grantee: "nik" });
  assert.equal(result.ok, false);
  if (result.ok) throw new Error("unreachable");
  assert.match(result.refusal, /holds no epoch key/);
  assert.equal(readDir(dir).txns.length, 1, "refused, so nothing was minted");
});

// ── 7. The MCP surface, over a sealed record ──────────────────────────────────────────────────
//
// The tool layer is where `clientFor`'s unsealed views and the debt-receipt channel actually meet
// a caller. `mcp-tools.test.ts`'s own signed section stays CLEAR (its claims are about the tv:1
// chain, in so many words), so the sealed twin of "a tool writes, a tool reads it back" lives
// here, beside the doors it exercises.

const ctxOver = (heldRoot: string): McpCtx => {
  const list = (): McpRecordEntry[] => readdirSync(heldRoot)
    .filter((n) => n.endsWith(".zettel"))
    .map((n) => ({ name: n.slice(0, -".zettel".length), dir: join(heldRoot, n), custody: "held" as const }));
  return { list, resolveDir: (name) => list().find((e) => e.name === name) ?? null };
};
const toolNamed = (tools: readonly McpTool[], name: string): McpTool => {
  const t = tools.find((x) => x.name === name);
  if (t === undefined) throw new Error(`no tool named ${name}`);
  return t;
};

test("the MCP tools write and read a sealed record: zettel_append seals, zettel_read unseals, zettel_grant wraps", async () => {
  const { held, dir, keysRoot } = sealed("mcp");
  const tools = zettelTools(custodyHandlers(held, { keysRoot }), { keysRoot });
  const ctx = ctxOver(held);

  const receipt = await toolNamed(tools, "zettel_append").call(
    { record: "notebook", markdown: "written through the MCP door", seat: "julian" }, ctx);
  assert.doesNotMatch(receipt, /a heal is owed/, "a quiet record owes nothing, so the receipt says nothing");

  for (const t of readDir(dir).txns) assert.match(t.json, /"tv":2/, `${t.name} must be tv:2 in a sealed record`);
  const body = await toolNamed(tools, "zettel_read").call({ record: "notebook" }, ctx);
  assert.match(body, /written through the MCP door/, "the reading unseals what the write sealed");

  // And a grant through the tool wraps: nik reads the record from a keystore holding only nik.
  const granted = JSON.parse(await toolNamed(tools, "zettel_grant").call(
    { record: "notebook", seat: "julian", grantee: "nik" }, ctx)) as { granted: string };
  assert.equal(granted.granted, "nik");
  const nikOnly = tmp("sealed-doors-mcp-nik-");
  writeFileSync(join(nikOnly, "nik.pem"), readFileSync(keyFor("nik", keysRoot).path, "utf8"), { mode: 0o600 });
  writeFileSync(join(nikOnly, "nik.box.pem"), readFileSync(keyFor("nik", keysRoot).box.path, "utf8"), { mode: 0o600 });
  assert.equal(textOf(dir, nikOnly), "written through the MCP door");
});

// ── 8. Fix round 1 ────────────────────────────────────────────────────────────────────────────

test("a heal never takes a sibling's counter: zettel_comment on a FORKED record lands one heal and both files", async () => {
  // The bug this pins: a tool that mints two files from ONE Client used to hand BOTH door calls
  // the same stale `txns`. The first call's heal was named from `nextCounterFor(disk + the file
  // being sealed)` — which is exactly the counter the sibling reply already held — so the heal
  // landed under the reply's name, the second call re-decided against the same stale view and
  // minted a SECOND heal, and the reply's own `writeTxn` then refused `wx`.
  const { held, dir, keysRoot } = partition("sibling-counter", "a paragraph to comment on");
  const tools = zettelTools(custodyHandlers(held, { keysRoot }), { keysRoot });
  const ctx = ctxOver(held);
  const before = readDir(dir).txns;

  const handles = await toolNamed(tools, "zettel_read").call({ record: "notebook", view: "handles" }, ctx);
  const handle = handles.split("\n").find((l) => l.includes("a paragraph to comment on"))?.split(" ")[0];
  assert.ok(handle, `a block handle to comment on: ${handles}`);

  const receipt = await toolNamed(tools, "zettel_comment").call(
    { record: "notebook", handle, text: "commented across the fork", seat: "ada" }, ctx);
  assert.match(receipt, /"thread"/);

  const after = readDir(dir).txns;
  const fresh = after.filter((t) => !before.some((b) => b.name === t.name));
  assert.equal(fresh.length, 3, `exactly the heal, the comment and its reply: ${fresh.map((f) => f.name).join(", ")}`);
  assert.equal(new Set(after.map((t) => t.name)).size, after.length, "every file name distinct");
  // The stronger claim, and the one the bug actually broke: distinct NAMES can still spend the
  // same counter. `ada.2.json` (the stolen heal) and `ada.2-27.json` (the reply) were the exact
  // pair this produced before the fix.
  assertDisjointRanges(after.map((t) => t.name));

  const view = epochsOf(signedOf(after), after);
  assert.equal(view.tips.length, 1, "ONE heal, not two: the second door call saw the first one land");
  assert.equal(view.healOwed, false);
  const healName = view.tips[0]!;
  for (const f of fresh) {
    if (f.name === healName) continue;
    const env = parseAnyTxn(f.json);
    if (env.tv !== 2) throw new Error("unreachable");
    assert.equal(env.epoch, healName, `${f.name} must be sealed under the one heal`);
  }
  assert.match(await toolNamed(tools, "zettel_read").call({ record: "notebook" }, ctx), /commented across the fork/);
});

/** Two heals off epoch zero, one of them under-covering: julian's covers wen, ada's does not.
 *  The one fixture behind every `cannotRead > 0` claim below. */
const underCovered = (label: string) => {
  const { held, dir, keysRoot } = sealed(label);
  const ctx = { resolveDir: (name: string) => (name === "notebook" ? { dir } : null) };
  const grant = grantAtDoor(ctx, keysRoot);
  for (const seat of ["ada", "wen"]) assert.equal(grant({ record: "notebook", seat: "julian", grantee: seat }).ok, true);
  const txns = readDir(dir).txns;
  const cls = signedOf(txns);
  const zero = epochsOf(cls, txns).tips[0]!;
  const seq = nextSeq(txns);
  const names = txns.map((t) => t.name);
  const h1 = mintByHand(dir, keysRoot, cls.salt!, "julian", String(nextCounterFor(names, "julian")), seq, [zero], ["julian", "wen"]).file.name;
  const h2 = mintByHand(dir, keysRoot, cls.salt!, "ada", String(nextCounterFor(names, "ada")), seq, [zero], ["julian", "ada"]).file.name;
  return { held, dir, keysRoot, h1, h2 };
};

test("§4.4's under-coverage receipt names how many members cannot read: `cannotRead > 0`, verbatim", () => {
  const { dir, keysRoot, h1 } = underCovered("cannot-read");
  const before = readDir(dir).txns;
  const view = epochsOf(signedOf(before), before);
  assert.equal(view.healOwed, true);
  assert.deepEqual(view.eligible, ["julian"], "only julian holds both tips");

  // wen holds h1 and nothing else: it seals under h1 — untainted, safe — and h1 is missing ada.
  const result = writeAtDoor(dir, carrier(dir, keysRoot, "wen", "wen writes under a partial tip"), "wen", before, { keysRoot });
  assert.equal(result.note, sealedUnderReceipt(h1, "julian", 1), "the sentence names the count, verbatim");
  assert.match(result.note!, /which 1 member\(s\) cannot read/);
});

test("the MCP receipt carries §4.4's debt sentence verbatim, after the JSON", async () => {
  const { held, dir, keysRoot, h1 } = underCovered("mcp-note");
  const tools = zettelTools(custodyHandlers(held, { keysRoot }), { keysRoot });
  const ctx = ctxOver(held);
  const receipt = await toolNamed(tools, "zettel_append").call(
    { record: "notebook", markdown: "wen writes through the tool", seat: "wen" }, ctx);
  assert.match(receipt, new RegExp(sealedUnderReceipt(h1, "julian", 1).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
    `the tool's receipt must carry the debt sentence: ${receipt}`);
  assert.match(receipt, /^\{/, "the JSON receipt is still first");
  assert.ok(readDir(dir).txns.length > 0);
});

test("§4.4's empty-set refusal: when NO member holds every tip, the sentence says so", () => {
  const { dir, keysRoot } = sealed("no-healer");
  const ctx = { resolveDir: (name: string) => (name === "notebook" ? { dir } : null) };
  const grant = grantAtDoor(ctx, keysRoot);
  for (const seat of ["ada", "nik"]) assert.equal(grant({ record: "notebook", seat: "julian", grantee: seat }).ok, true);
  const txns = readDir(dir).txns;
  const cls = signedOf(txns);
  const zero = epochsOf(cls, txns).tips[0]!;
  const seq = nextSeq(txns);
  // Two heals minted by two different seats, each wrapping only itself: no member is covered by
  // both, so the fold has no eligible healer to name and history stays split until a grant or a
  // heal changes that (spec §4.5's last paragraph).
  const names = txns.map((t) => t.name);
  mintByHand(dir, keysRoot, cls.salt!, "julian", String(nextCounterFor(names, "julian")), seq, [zero], ["julian"]);
  mintByHand(dir, keysRoot, cls.salt!, "ada", String(nextCounterFor(names, "ada")), seq, [zero], ["ada"]);

  const before = readDir(dir).txns;
  const view = epochsOf(signedOf(before), before);
  assert.equal(view.tips.length, 2);
  assert.deepEqual(view.eligible, [], "no member holds every tip");
  assert.equal(view.expectedHealer, null);

  const first = view.tips[0]!; // nik holds neither, so the refusal names the canonically-first
  assert.throws(
    () => writeAtDoor(dir, carrier(dir, keysRoot, "nik", "nowhere to go at all"), "nik", before, { keysRoot }),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.equal(err.message, healOwedRefusal(first, null), "the empty-set sentence, verbatim");
      assert.match(err.message, /no member currently can; history stays split until a grant or heal changes that/);
      return true;
    },
  );
  assert.equal(readDir(dir).txns.length, before.length, "refused, so nothing was written");
});

test("a sealed revoke refuses unless the revoker holds every tip — a mint's parents are all of them (§4.2, §4.5)", () => {
  const { dir, keysRoot, h1 } = underCovered("revoke-ineligible");
  const ctx = { resolveDir: (name: string) => (name === "notebook" ? { dir } : null) };
  const before = readDir(dir).txns;
  const view = epochsOf(signedOf(before), before);
  assert.deepEqual(view.eligible, ["julian"]);

  // wen holds h1 alone. It could SEAL under h1 (§4.4's availability arm) — but a revoke MINTS,
  // and a mint names every tip as its parent, so a revoker that cannot open one of them cannot
  // carry that history forward. It refuses in the writer rule's own words.
  const result = revokeAtDoor(ctx, keysRoot)({ record: "notebook", seat: "wen", target: "wen" });
  assert.equal(result.ok, false);
  if (result.ok) throw new Error("unreachable");
  assert.equal(result.refusal, healOwedRefusal(h1, "julian"), "the writer rule's sentence, verbatim");
  assert.equal(readDir(dir).txns.length, before.length, "refused, so nothing was minted");

  // julian, who holds both, revokes and the heal folds into the same file (§4.2's revoke row).
  const ok = revokeAtDoor(ctx, keysRoot)({ record: "notebook", seat: "julian", target: "wen" });
  assert.equal(ok.ok, true, ok.ok ? "" : ok.refusal);
  if (!ok.ok) throw new Error("unreachable");
  const receipt = JSON.parse(ok.receipt) as { epoch: string; healed: boolean; wrapped: number };
  assert.equal(receipt.healed, true, "the revoke folded the owed heal in");
  assert.equal(receipt.wrapped, 2, "julian and ada — the members minus the target");
  const after = readDir(dir).txns;
  const healedView = epochsOf(signedOf(after), after);
  assert.deepEqual(healedView.tips, [receipt.epoch], "one tip: the revoke closed the fork");
  assert.equal(healedView.healOwed, false, "and the re-wraps settled the debt");
  const env = parseAnyTxn(after.find((t) => t.name === receipt.epoch)!.json);
  if (env.tv !== 2) throw new Error("unreachable");
  assert.equal(env.wraps!.some((w) => w.to === "wen"), false, "never a wrap to the revoked seat, re-wraps included");
});

test("zettel_revoke rings the doorbell with the minted epoch and the door provenance", async () => {
  const { held, dir, keysRoot } = sealed("revoke-bell");
  const tools = zettelTools(
    custodyHandlers(held, { keysRoot }), { keysRoot },
    { syncRoot: tmp("sealed-doors-revoke-bell-sync-"), onLanded: (d, files, provenance) => rings.push({ d, files: [...files], provenance }) },
  );
  const rings: { d: string; files: string[]; provenance: string }[] = [];
  const ctx = ctxOver(held);
  await toolNamed(tools, "zettel_grant").call({ record: "notebook", seat: "julian", grantee: "nik" }, ctx);
  rings.length = 0;

  const receipt = JSON.parse(await toolNamed(tools, "zettel_revoke").call(
    { record: "notebook", seat: "julian", target: "nik" }, ctx)) as { epoch: string };
  assert.deepEqual(rings, [{ d: dir, files: [receipt.epoch], provenance: "door" }],
    "a revoke mints an epoch other replicas must learn, so it rings like every other door write");
});

test("the door's own belt: a heal skips the counters its caller's Client has minted but not landed", () => {
  // `withWrites` re-reads the directory before every door call, which closes this window through
  // the MCP tools — so this claim needs a test at the DOOR, where a caller holding a live Client
  // is the one thing the directory cannot see. Two files minted from one Client, only the first
  // offered: the heal must skip BOTH counters, not just the one it is sealing.
  const { dir, keysRoot } = partition("door-reserved");
  const views = viewsOf(dir, keysRoot)!;
  const client = new Client("ada", views.baseJson, views.txns);
  const first = client.append("the first of two", "test", 0);
  const second = client.append("the second of two", "test", 0);
  assert.notEqual(first.name, second.name);

  const landed = writeAtDoor(dir, first, "ada", readDir(dir).txns, { keysRoot }, undefined, [second.name]);
  assert.equal(landed.minted.length, 1, "a heal was owed, so the door minted one");
  const healName = landed.minted[0]!.name;
  // Not merely a different NAME: a different counter RANGE. Without the `reserved` spread the heal
  // is named `ada.2.json` while the unlanded second file holds `ada.2-27.json` — two names, one
  // counter, an overlapping PositionId nothing would ever report.
  assertDisjointRanges([first.name, second.name, healName]);

  // And the second file still lands, under the heal, with no collision.
  client.reserveCounters(landed.minted);
  const third = client.append("minted after the heal", "test", 0);
  assert.notEqual(third.name, healName, "reserving the door's mint keeps the Client's ledger honest");
  writeAtDoor(dir, second, "ada", readDir(dir).txns, { keysRoot });
  const after = readDir(dir).txns;
  assertDisjointRanges(after.map((t) => t.name));
  assert.equal(epochsOf(signedOf(after), after).tips.length, 1, "one heal settled the fork");
});

test("a Client that mints AFTER a door call sees the heal's counter: zettel_ask on a forked record", async () => {
  // The reverse direction of Critical 1. `zettel_ask`'s body form writes the question card and
  // THEN mints its `kind=question` / `recommended` marks from the same Client — a Client that has
  // never heard of the heal the door minted in between, and would draw its next counter straight
  // through the range the heal just spent.
  const { held, dir, keysRoot } = partition("ask-after-heal");
  const tools = zettelTools(custodyHandlers(held, { keysRoot }), { keysRoot });
  const ctx = ctxOver(held);
  const before = readDir(dir).txns;

  await toolNamed(tools, "zettel_ask").call({
    record: "notebook", seat: "ada", question: "Which way across the fork?",
    options: ["heal first", "wait"], recommended: 0,
  }, ctx);

  const after = readDir(dir).txns;
  assertDisjointRanges(after.map((t) => t.name));
  assert.ok(after.length > before.length + 1, "the card and its marks all landed");
  const view = epochsOf(signedOf(after), after);
  assert.equal(view.tips.length, 1, "one heal, however many files the card took");
  assert.equal(view.healOwed, false);
  assert.match(await toolNamed(tools, "zettel_read").call({ record: "notebook" }, ctx), /Which way across the fork\?/);
});

test("current-main post and suggestion tools seal, read, and preserve counter disjointness", async () => {
  const { held, dir, keysRoot } = sealed("new-tools");
  const tools = zettelTools(custodyHandlers(held, { keysRoot }), { keysRoot });
  const ctx = ctxOver(held);
  const call = (name: string, args: Record<string, unknown>) => toolNamed(tools, name).call({ record: "notebook", seat: "julian", ...args }, ctx);
  await call("zettel_append", { markdown: "original words" });
  const handle = bodyReadings(readRecord(dir, { keysRoot }).doc).find((b) => b.text === "original words")!.handle;
  await call("zettel_post", { text: "a private conversation" });
  const proposal = JSON.parse(await call("zettel_suggest", { handle, text: "replacement words" }));
  await call("zettel_accept", { handle: proposal.thread });
  const rejected = JSON.parse(await call("zettel_suggest", { handle, text: "discarded words" }));
  await call("zettel_reject", { handle: rejected.thread });
  assert.equal(textOf(dir, keysRoot), "replacement words");
  const reading = await call("zettel_read", {});
  assert.match(reading, /^regime: sealed · tips: .* · heal owed: no/);
  assert.match(reading, /a private conversation/);
  assertDisjointRanges(readDir(dir).txns.map((t) => t.name));
  for (const file of readDir(dir).txns) {
    assert.equal(parseAnyTxn(file.json).tv, 2);
    assert.doesNotMatch(file.json, /original words|replacement words|a private conversation/);
  }
});

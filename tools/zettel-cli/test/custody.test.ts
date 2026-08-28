import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadDoc, docDigest, classifyRecord } from "@zettel/collaboration";
import { custodyHandlers, defaultHeldRoot } from "../src/custody.ts";
import { readDir } from "../src/doc-io.ts";
import { keyFor } from "../src/keystore.ts";

const tmp = (label: string): string => realpathSync(mkdtempSync(join(tmpdir(), label)));

test("birth makes a held record shaped exactly like zettel init's", () => {
  const held = tmp("custody-birth-");
  const custody = custodyHandlers(held);
  const receipt = custody.birth("notebook", "julian");
  assert.equal(receipt.name, "notebook");
  const dir = join(held, "notebook.zettel");
  assert.ok(existsSync(join(dir, "base.json")), "an empty serialized base");
  const { baseJson, txns } = readDir(dir);
  assert.equal(txns.length, 1, "one birth transaction, under the caller's seat");
  assert.match(txns[0]!.name, /^julian\.\d+(-\d+)?\.json$/, "range-token filename, allocator rules inherited");
  // The birth must replay: a base that cannot load is a record that cannot live.
  loadDoc(baseJson, txns, (bad) => assert.fail(`quarantined: ${JSON.stringify(bad)}`));
});

test("birth refuses a second record of the same name, a pathy name, and an empty seat", () => {
  const held = tmp("custody-refuse-");
  const custody = custodyHandlers(held);
  custody.birth("notebook", "julian");
  assert.throws(() => custody.birth("notebook", "julian"), /already/);
  assert.throws(() => custody.birth("a/b", "julian"), /single segment/);
  assert.throws(() => custody.birth("elsewhere", ""), /seat/);
});

test("export copies byte-faithfully and proves it by digest and count", () => {
  const held = tmp("custody-export-");
  const custody = custodyHandlers(held);
  custody.birth("notebook", "julian");
  const dir = join(held, "notebook.zettel");
  const dest = join(tmp("custody-dest-"), "notebook.zettel");
  const receipt = custody.exportTo(dir, dest);
  assert.equal(receipt.dest, dest);
  assert.equal(receipt.txns, 1);
  const a = readDir(dir); const b = readDir(dest);
  assert.equal(a.baseJson, b.baseJson, "base.json byte-identical");
  assert.deepEqual(a.txns, b.txns, "every txn file byte-identical");
  assert.equal(docDigest(loadDoc(a.baseJson, a.txns)), docDigest(loadDoc(b.baseJson, b.txns)));
  // The held record REMAINS live and authoritative — export is a snapshot, not a move (spec §5).
  assert.ok(existsSync(join(dir, "base.json")));
  assert.throws(() => custody.exportTo(dir, dest), /already exists/, "export refuses to overwrite");
});

test("export refuses a dest inside the held root", () => {
  const held = tmp("custody-contain-held-");
  const custody = custodyHandlers(held);
  custody.birth("notebook", "julian");
  const dir = join(held, "notebook.zettel");
  const dest = join(held, "escaped.zettel");
  assert.throws(() => custody.exportTo(dir, dest), /inside the held root/);
  assert.ok(!existsSync(dest), "the refused export planted nothing");
});

test("export refuses a dest inside an existing record's directory (its txns/ included)", () => {
  const held = tmp("custody-contain-record-");
  const custody = custodyHandlers(held);
  custody.birth("notebook", "julian");
  const dir = join(held, "notebook.zettel");
  // An unrelated record, outside heldRoot entirely, standing in for "any" existing record --
  // the rule is general, not scoped to held records.
  const otherRecord = join(tmp("custody-other-record-"), "other.zettel");
  mkdirSync(otherRecord, { recursive: true });
  writeFileSync(join(otherRecord, "base.json"), "{}");
  const dest = join(otherRecord, "txns", "junk.zettel");
  assert.throws(() => custody.exportTo(dir, dest), /existing record's directory/);
  assert.ok(!existsSync(dest), "the refused export planted nothing");
});

test("birth refuses '.' and '..' as a name, and creates nothing outside heldRoot", () => {
  // A dedicated parent, not the bare OS tmpdir: other tests' fixtures land beside a
  // mkdtempSync'd directory concurrently, and a before/after diff against the shared tmpdir
  // would be flaky on that traffic alone. This parent is touched by nothing but this test.
  const parent = mkdtempSync(join(tmpdir(), "custody-dotname-parent-"));
  const held = join(parent, "held");
  mkdirSync(held, { recursive: true });
  const custody = custodyHandlers(held);
  const before = readdirSync(parent).sort();

  assert.throws(() => custody.birth("..", "julian"), /single segment/, "'..' must not escape heldRoot");
  assert.throws(() => custody.birth(".", "julian"), /single segment/, "'.' must not escape heldRoot");

  const after = readdirSync(parent).sort();
  assert.deepEqual(after, before, "nothing was created outside heldRoot");
});

test("birth refuses a bad seat before touching disk, leaving no half-born record", () => {
  const held = tmp("custody-badseat-");
  const custody = custodyHandlers(held);

  assert.throws(() => custody.birth("notebook", "../evil"), /seat/, "a pathy seat is refused");
  assert.ok(!existsSync(join(held, "notebook.zettel")), "the refused seat created nothing");

  assert.throws(() => custody.birth("notebook", "UPPER CASE"), /seat/, "an invalid-grammar seat is refused");
  assert.ok(!existsSync(join(held, "notebook.zettel")), "the refused seat created nothing");

  // The name is not burned: a GOOD seat can still birth "notebook" afterwards.
  const receipt = custody.birth("notebook", "julian");
  assert.equal(receipt.name, "notebook");
});

test("defaultHeldRoot honors XDG_DATA_HOME and falls back to ~/.local/share", () => {
  assert.equal(defaultHeldRoot({ XDG_DATA_HOME: "/x/data" }), join("/x/data", "zettel", "held"));
  assert.match(defaultHeldRoot({}), /\.local\/share\/zettel\/held$/);
});

// ---- signed births (spec §5, controller Ruling 1) --------------------------------------------
//
// Ruling 1: `custodyHandlers(heldRoot, opts?)` signs births by default IFF `opts.keysRoot` is
// provided. Every test above passes no second argument at all, so those births stay tv:0 —
// they are the gate that proves this task did not flip a single existing caller.

test("birth signs by default when keysRoot is provided — signed on disk, founder correct, key-loss sentence in the receipt", () => {
  const held = tmp("custody-signed-birth-");
  const keysRoot = tmp("custody-signed-birth-keys-");
  const custody = custodyHandlers(held, { keysRoot });
  const receipt = custody.birth("notebook", "julian");
  assert.equal(receipt.name, "notebook");

  const seatKey = keyFor("julian", keysRoot); // loads (not mints) the same key birth used
  assert.equal(receipt.keyPath, seatKey.path);
  assert.equal(
    receipt.keyNote,
    `your key lives at ${seatKey.path}; if you lose it and you're the only member, this record becomes read-only.`,
  );

  const dir = join(held, "notebook.zettel");
  const { txns } = readDir(dir);
  assert.equal(txns.length, 1);
  assert.equal((JSON.parse(txns[0]!.json) as { tv: unknown }).tv, 1, "the birth transaction on disk is tv:1");

  // The choke's whole point: classifyRecord on the ACTUAL FILE, never a receipt claim (ADR gate 2).
  const cls = classifyRecord(txns);
  assert.equal(cls.kind, "signed");
  if (cls.kind === "signed") {
    assert.equal(cls.founder, "julian");
    assert.equal(cls.quarantined.length, 0, "zero quarantined");
    assert.equal(cls.valid.size, 1, "the birth txn is chain-valid");
  }
});

test("birth's `unsigned: true` escape hatch, WITH a keysRoot present, byte-matches a default (no-keysRoot) birth", () => {
  const heldA = tmp("custody-unsigned-escape-a-");
  const heldB = tmp("custody-unsigned-escape-b-");
  const keysRoot = tmp("custody-unsigned-escape-keys-");

  // No opts at all — today's exact call shape, every existing caller in this codebase.
  const plain = custodyHandlers(heldA);
  const plainReceipt = plain.birth("notebook", "julian");
  assert.equal(plainReceipt.keyPath, undefined);
  assert.equal(plainReceipt.keyNote, undefined);

  // keysRoot present, but the caller explicitly asked for the old shape.
  const withKeys = custodyHandlers(heldB, { keysRoot });
  const escapedReceipt = withKeys.birth("notebook", "julian", { unsigned: true });
  assert.equal(escapedReceipt.keyPath, undefined);
  assert.equal(escapedReceipt.keyNote, undefined);

  // A key must NOT have been minted just because keysRoot was configured — the escape hatch
  // means "do not touch the keystore at all" for this birth, not "sign anyway".
  assert.ok(!existsSync(join(keysRoot, "julian.pem")), "unsigned:true must not mint a key");

  const a = readDir(join(heldA, "notebook.zettel"));
  const b = readDir(join(heldB, "notebook.zettel"));
  assert.equal(a.baseJson, b.baseJson, "base.json byte-identical");
  assert.deepEqual(a.txns, b.txns, "the birth transaction is byte-identical, tv:0, unsigned");
  assert.equal((JSON.parse(a.txns[0]!.json) as { tv: unknown }).tv, 0);

  const cls = classifyRecord(a.txns);
  assert.equal(cls.kind, "unsigned");
});

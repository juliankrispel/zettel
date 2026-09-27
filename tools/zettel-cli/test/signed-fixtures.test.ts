import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyRecord, parseAnyTxn, orderKeyOf } from "@zettel/collaboration";
import { compareOrder } from "@zettel/editor-core";
import { readDir } from "../src/doc-io.ts";
import { highKeyOf } from "../src/snapshot.ts";
import { signedSealedRecord, signedClearRecord, unsignedRecord, appendToFixture } from "./signed-fixtures.ts";

// Each builder must produce what it CLAIMS. The snapshot work's whole detour came from a fixture
// whose regime nobody had checked, so this file checks the regime and nothing else.

test("signedSealedRecord is signed, sealed, and its envelopes are tv:2 carrying an epoch", () => {
  const fx = signedSealedRecord();
  const { txns } = readDir(fx.dir);
  const cls = classifyRecord(txns);
  assert.equal(cls.kind, "signed");
  assert.equal(cls.kind === "signed" ? cls.regime : null, "sealed");
  assert.ok(txns.length > 0, "a birth writes at least one transaction");
  for (const t of txns) {
    const env = JSON.parse(t.json) as { tv?: number; epoch?: string; sig?: string };
    assert.equal(env.tv, 2, `${t.name} should be the sealed dialect`);
    assert.equal(typeof env.epoch, "string", `${t.name} should name its epoch`);
    assert.equal(typeof env.sig, "string", `${t.name} should be signed`);
  }
});

test("signedClearRecord is signed and clear, and still signed", () => {
  const fx = signedClearRecord();
  const { txns } = readDir(fx.dir);
  const cls = classifyRecord(txns);
  assert.equal(cls.kind, "signed");
  assert.equal(cls.kind === "signed" ? cls.regime : null, "clear");
  for (const t of txns) {
    const env = JSON.parse(t.json) as { sig?: string };
    assert.equal(typeof env.sig, "string", `${t.name} should be signed even though the record is clear`);
  }
});

test("unsignedRecord is NOT signed and carries no signature — the exception, stated", () => {
  const fx = unsignedRecord();
  const { txns } = readDir(fx.dir);
  assert.notEqual(classifyRecord(txns).kind, "signed");
  for (const t of txns) {
    const env = JSON.parse(t.json) as { sig?: string; key?: string };
    assert.equal(env.sig, undefined, `${t.name} should carry no signature`);
    assert.equal(env.key, undefined, `${t.name} should carry no key`);
  }
});

test("a sealed record's transactions are readable as identities without any key", () => {
  // The property the snapshot design leans on: {agent, range} is in the clear on a sealed
  // envelope, so naming a transaction never needs the keystore.
  const fx = signedSealedRecord();
  const { txns } = readDir(fx.dir);
  for (const t of txns) {
    const env = parseAnyTxn(t.json);
    assert.equal(typeof env.agent, "string");
  }
});

test("the three builders do not collide — each gets its own directory and keystore", () => {
  const a = signedSealedRecord(), b = signedClearRecord(), c = unsignedRecord();
  const dirs = [a.dir, b.dir, c.dir];
  assert.equal(new Set(dirs).size, 3, "each fixture is its own record");
  assert.equal(new Set([a.keysRoot, b.keysRoot, c.keysRoot]).size, 3, "each fixture is its own keystore");
});

test("a fixture can grow, and the new transaction sorts last", () => {
  const fx = signedSealedRecord();
  const before = readDir(fx.dir).txns;
  const landed = appendToFixture(fx, "One more paragraph.");
  const after = readDir(fx.dir).txns;

  assert.equal(after.length, before.length + 1);
  assert.ok(after.some((t) => t.name === landed.name));
  // The point of the helper: it appends. A transaction that sorted early would silently make
  // every stage-two test exercise the rebuild path instead of the incremental one.
  const hi = highKeyOf(before)!;
  assert.equal(compareOrder(orderKeyOf(parseAnyTxn(landed.json)), hi) > 0, true,
    "appendToFixture produced a transaction that does not sort after the record");
});

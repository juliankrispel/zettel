import { test } from "node:test";
import assert from "node:assert/strict";
import { doc, text, marker, pid, apply, tx, serialize, spliceAt, addMark } from "@zettel/model";
import type { Transaction } from "@zettel/model";
import { commentThreadIsland, setResolved } from "@zettel/island-comment";
import { txnToJson, txnFromJson, txnOf, envelopeOf, rangeToken } from "../src/txn-io.ts";

// tv:0 provisional txn format. These pin round-trip fidelity + semantic equivalence
// (apply of a round-tripped txn is byte-identical to apply of the original) through the
// REAL model. Run under tsx (see package.json test:model).

const base = () => doc(marker(pid("m", 0), "paragraph"), text(pid("m", 1), "hello"));
const meta = { origin: "test", agent: "julian" as const };

const roundTrip = (t: Transaction, range = "0-0", opts?: { seq?: number; time?: number }) => {
  const j = txnToJson(envelopeOf(t, range, "test", opts));
  return { j, env: txnFromJson(j) };
};

test("round-trips a text-insert splice and re-encodes to identical bytes", () => {
  const d = base();
  const t = tx(meta, spliceAt(d, 6, 0, [text(pid("julian", 0), " world")]));
  const { j, env } = roundTrip(t, "0-5");
  assert.equal(env.tv, 0);
  assert.equal(env.agent, "julian");
  assert.equal(env.range, "0-5");
  // canonical fixpoint: re-encoding the decoded envelope yields identical bytes
  assert.equal(txnToJson({ agent: env.agent, range: env.range, seq: env.seq, meta: env.meta, ops: env.ops }), j);
});

test("semantic equivalence: applying a round-tripped txn is byte-identical to the original", () => {
  const d = base();
  const t = tx(meta, spliceAt(d, 6, 0, [text(pid("julian", 0), " world")]));
  const { env } = roundTrip(t);
  assert.equal(serialize(apply(d, t)), serialize(apply(d, txnOf(env))));
});

test("a splice inserting a comment-thread ISLAND round-trips its body-slot Doc", () => {
  const d = base();
  const body = doc(marker(pid("r", 0), "paragraph"), text(pid("r", 1), "nice point"));
  const thread = commentThreadIsland(pid("julian", 10), body);
  const t = tx(meta, spliceAt(d, 5, 0, [thread]));
  const { env } = roundTrip(t, "10-13");
  // the decoded op carries a real island run whose body slot is a real Doc again
  const op = env.ops[0] as unknown as { insert: { content: { kind: string; slots: Record<string, unknown> }[] } };
  const isl = op.insert.content[0]!;
  assert.equal(isl.kind, "island");
  const bodySlot = isl.slots["body"] as { store?: unknown };
  assert.ok(bodySlot.store, "body slot rebuilt as a Doc");
  // and the whole transaction is operationally identical
  assert.equal(serialize(apply(d, t)), serialize(apply(d, txnOf(env))));
});

test("round-trips a (non-expanding) comment mark op carrying a thread-handle value", () => {
  const d = base();
  const t = tx(meta, addMark(d, 0, 5, "comment", pid("julian", 0), "5.aGVsbG8"));
  const { env } = roundTrip(t);
  const op = env.ops[0] as { markOp: { type: string; value: unknown } };
  assert.equal(op.markOp.type, "comment");
  assert.equal(op.markOp.value, "5.aGVsbG8");
  assert.equal(serialize(apply(d, t)), serialize(apply(d, txnOf(env))));
});

test("round-trips an island setResolved op", () => {
  const t = tx(meta, setResolved(pid("c", 0), pid("julian", 0), true));
  const { env } = roundTrip(t);
  assert.deepEqual(env.ops[0], { op: "island", islandId: pid("c", 0), change: { kind: "setResolved", id: pid("julian", 0), value: true } });
});

test("claimed wall-time rides meta and survives the round-trip", () => {
  const d = base();
  const t = tx(meta, spliceAt(d, 6, 0, [text(pid("julian", 0), "!")]));
  const { env } = roundTrip(t, "0-0", { time: 1_753_300_000_000 });
  assert.equal(env.meta.time, 1_753_300_000_000);
});

test("rangeToken formats single vs range", () => {
  assert.equal(rangeToken(4, 4), "4");
  assert.equal(rangeToken(0, 9), "0-9");
});

test("txnFromJson is strict on the envelope (no silent fallback)", () => {
  assert.throws(() => txnFromJson('{"tv":1,"agent":"x","range":"0","seq":0,"meta":{},"ops":[]}'), /unsupported txn format tv 1/);
  assert.throws(() => txnFromJson('{"tv":0,"range":"0","seq":0,"meta":{},"ops":[]}'), /missing string `agent`/);
  assert.throws(() => txnFromJson('{"tv":0,"agent":"x","seq":0,"meta":{},"ops":[]}'), /missing string `range`/);
  assert.throws(() => txnFromJson('{"tv":0,"agent":"x","range":"0","meta":{},"ops":[]}'), /missing number `seq`/);
  assert.throws(() => txnFromJson('{"tv":0,"agent":"x","range":"0","seq":0,"ops":[]}'), /missing object `meta`/);
  assert.throws(() => txnFromJson('{"tv":0,"agent":"x","range":"0","seq":0,"meta":{}}'), /`ops` must be an array/);
});

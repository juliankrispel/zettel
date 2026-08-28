import { test } from "node:test";
import assert from "node:assert/strict";
import { doc, text, marker, pid, apply, tx, serialize, addMark } from "@zettel/model";
import type { Transaction, Op } from "@zettel/model";
import { commentThreadIsland } from "@zettel/island-comment";
import { txnToJson, txnFromJson, txnOf, envelopeOf } from "../src/txn-io.ts";

// G7's wire-twin half (spec §6): `island-file`'s own `island` carries a Doc slot value just
// like a placed island's slot does inside a splice's `insert.content` — `opToPlain`/`plainToOp`
// reuse `runToPlain`/`plainToRun` (== `docToBody`/`bodyToDoc`) for it, so this round-trips the
// SAME way the existing "a splice inserting a comment-thread ISLAND round-trips its body-slot
// Doc" test does in txn-io.test.ts, just via `island-file` instead of a splice insert.
//
// Task 7 landed the opToPlain/plainToOp island-file arms early to unblock its own writers; this
// gate started GREEN for the op-conversion half (mutation-proved below, not a red-first). What
// this task's serialize.ts v2 work adds is the reason the FULL round trip is byte-identical: the
// resulting doc's `unplaced` map now actually survives serialize/deserialize (bodyToDoc's
// version-by-key-presence pick), so `apply(d, t)` and `apply(d, txnOf(env))` serialize to the
// same v2 bytes instead of silently losing the unplaced island on one side.

const base = () => doc(marker(pid("m", 0), "paragraph"), text(pid("m", 1), "hello"));
const meta = { origin: "test", agent: "julian" as const };

test("wire: an island-file op (island with a populated body slot + slot marks) round-trips txnToJson∘txnFromJson to byte-identical re-serialization", () => {
  const d = base();

  // Body slot carries a real inline mark — proves the recursive docToBody/bodyToDoc machinery
  // handles an UNPLACED island's slots exactly as it already does for a placed one.
  let body = doc(marker(pid("r", 0), "paragraph"), text(pid("r", 1), "nice point"));
  body = apply(body, tx({ origin: "e", agent: "r" }, addMark(body, 0, 4, "bold", pid("r", 20), true)));
  const thread = commentThreadIsland(pid("julian", 10), body);
  const file: Op = { op: "island-file", island: thread };
  const t: Transaction = tx(meta, file);

  const j = txnToJson(envelopeOf(t, "10-10", "test"));
  const env = txnFromJson(j);

  const applied = apply(d, t);
  assert.equal(applied.unplaced.size, 1, "precondition: the island actually filed unplaced");

  // canonical fixpoint: re-encoding the decoded envelope yields identical bytes
  assert.equal(
    txnToJson({ agent: env.agent, range: env.range, seq: env.seq, meta: env.meta, ops: env.ops }),
    j,
  );
  // semantic + byte equivalence: applying the round-tripped txn re-serializes identically,
  // INCLUDING the unplaced island's body-slot mark (v2 emission, spec §6).
  assert.equal(serialize(applied), serialize(apply(d, txnOf(env))));
});

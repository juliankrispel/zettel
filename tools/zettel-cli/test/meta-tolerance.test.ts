import { test } from "node:test";
import assert from "node:assert/strict";
import { doc as emptyDocOf, serialize, type Transaction } from "@zettel/model";
import { Client } from "../../collab-proto/src/client-core.ts";
import { loadDoc, type TxnFile } from "../../collab-proto/src/doc-dir.ts";
import { envelopeOf, txnFromJson, txnToJson } from "../../collab-proto/src/txn-io.ts";
import { withTxnDoor, withTxnMessage } from "../src/doc-io.ts";

// Task 7 gate: version skew across the sneakernet must stay boring, and stamping a door onto
// a txn must be ADDITIVE. Half one pins the first property directly (an older binary reading a
// newer, door-stamped record must not quarantine it). Half two recovers the second: Task 6b
// deleted web/doors.ts and with it the only assertion that `envelopeOf`'s
// `meta: {...txn.meta, door}` (tools/collab-proto/src/txn-io.ts) is additive -- nobody caught
// the loss in review, a cardinality check did (collab-proto 144 -> 143).

const EMPTY_BASE = serialize(emptyDocOf());

// A minted, valid TxnFile to stamp a door onto after the fact. `withTxnDoor` has zero production
// callers (newsprint deleted its own identical `withDoor` in Task 6b for the same reason: every
// real write path now stamps its door at birth) -- it survives purely as this file's test seam
// for `door`/`message` composition, exercised below.
const someTxnFile = (): TxnFile => {
  const client = new Client("agent/fixture", EMPTY_BASE);
  return client.append("hello", "test/fixture");
};

// ---- Half one: version skew stays boring ------------------------------------------------

test("an unknown meta key survives txnFromJson -> txnToJson -> loadDoc intact", () => {
  const file = someTxnFile();
  const stamped = withTxnDoor(file, "append/blocks");
  const round = txnToJson(txnFromJson(stamped.json));
  assert.equal(JSON.parse(round).meta.door, "append/blocks");
  assert.doesNotThrow(() => loadDoc(EMPTY_BASE, [{ name: stamped.name, json: round }]));
});

test("door and message compose rather than clobber, in EITHER order", () => {
  const file = someTxnFile();
  for (const [a, b] of [["door", "message"], ["message", "door"]] as const) {
    const first = a === "door" ? withTxnDoor(file, "append/blocks") : withTxnMessage(file, "the intent");
    const both = b === "door" ? withTxnDoor(first, "append/blocks") : withTxnMessage(first, "the intent");
    const meta = JSON.parse(both.json).meta;
    assert.equal(meta.door, "append/blocks", `order ${a} then ${b} lost the door`);
    assert.equal(meta.message, "the intent", `order ${a} then ${b} lost the message`);
  }
});

// ---- Half two: stamping a door is additive (the property web/doors.ts used to pin) ------
//
// `envelopeOf` is the ONE choke point every txn envelope is built through (txn-io.ts). These
// three tests each target one way "additive" can quietly stop being true, per the mid-slice
// amendment naming the exact mutations a reviewer missed:
//   - meta: { door }                    -- drops origin/agent/message entirely
//   - meta: { door, ...txn.meta }       -- reversed spread: a STALE door beats the fresh one
//   - mutating txn.meta in place        -- still produces a correct-looking output; only an
//                                          identity check on the CALLER's object catches it

test("envelopeOf preserves existing meta fields (origin/agent/message) alongside a fresh door", () => {
  const t = { ops: [], meta: { origin: "test", agent: "agent/fixture", message: "the intent" } } as unknown as Transaction;
  const env = envelopeOf(t, "1", "append/blocks");
  assert.equal(env.meta.origin, "test");
  assert.equal(env.meta.agent, "agent/fixture");
  assert.equal(env.meta.message, "the intent");
  assert.equal(env.meta.door, "append/blocks");
});

test("envelopeOf's fresh door always wins over a stale door already sitting in meta", () => {
  const t = { ops: [], meta: { origin: "test", agent: "agent/fixture", door: "stale/door" } } as unknown as Transaction;
  const env = envelopeOf(t, "1", "fresh/door");
  assert.equal(env.meta.door, "fresh/door");
});

test("envelopeOf does not mutate the input transaction's meta object in place", () => {
  const meta = { origin: "test", agent: "agent/fixture" };
  const t = { ops: [], meta } as unknown as Transaction;
  envelopeOf(t, "1", "append/blocks");
  assert.equal("door" in meta, false, "envelopeOf mutated the caller's meta object");
});

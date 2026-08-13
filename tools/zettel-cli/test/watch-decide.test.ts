import { test } from "node:test";
import assert from "node:assert/strict";
import { decideWake } from "../src/watch/decide.ts";

// Is a txn file a summons for this seat? Decided from the ENVELOPE ALONE -- no document is
// loaded, which is the architectural point of the whole verb (spec, "Decide, cheaply"): a
// watcher that holds no document gets convergence for free and cannot drift from the record.

const SELF = "cc/confident-pasteur-d734d6";

// The envelope is FLAT -- { tv, agent, range, seq, meta, ops } -- and a mention run is
// `kind: "inline-object"`, NOT "object". Both copied from a real txn in the live record
// (julian.800-817.json):
//
//   {"id":{"agent":"julian","counter":801},"kind":"inline-object",
//    "objectType":"mention","props":{"seat":"cc/confident-pasteur-d734d6"}}
//
// `mentionedSeats` reads `.ops` off what it is given, so the parsed envelope is passed straight
// in; there is no nested `txn` key to reach through. Guessing this shape is how the first draft
// of this file asserted `null === null` for every "wake" case and looked green in the failure
// direction only -- hence the fixture assertion below.
const envelope = (agent: string, mentions: string[]): string =>
  JSON.stringify({
    tv: 0,
    agent,
    range: "0",
    seq: 1,
    meta: { agent, origin: "reply", time: 0 },
    ops: [
      {
        insert: {
          content: mentions.map((seat, i) => ({
            id: { agent, counter: 800 + i },
            kind: "inline-object",
            objectType: "mention",
            props: { seat },
          })),
        },
      },
    ],
  });

// Prove the FIXTURE before the property: if this envelope did not actually carry a mention that
// `mentionedSeats` can see, every "not a wake" assertion below would pass for free.
test("fixture check: the test envelope really does carry a mention mentionedSeats can read", async () => {
  const { mentionedSeats } = await import("@zettel/marginalia");
  assert.deepEqual(mentionedSeats(JSON.parse(envelope("julian", [SELF]))), [SELF]);
});

test("a txn mentioning my seat is a wake, and names who summoned me", () => {
  const got = decideWake("julian.800-817.json", envelope("julian", [SELF]), SELF);
  // `seq` rides along so a reader can resume from a cursor rather than from a guess — the
  // envelope above carries seq 1.
  assert.deepEqual(got, { file: "julian.800-817.json", from: "julian", seq: 1 });
});

// The only rule standing between the doorbell and a runaway: a reply this seat writes is itself
// a new file, so answering it would loop forever.
test("my OWN txn is never a wake, even when it mentions me", () => {
  assert.equal(decideWake("cc/mine.0.json", envelope(SELF, [SELF]), SELF), null);
});

test("a txn mentioning a different seat is not my summons", () => {
  assert.equal(decideWake("julian.9.json", envelope("julian", ["advisor/claude"]), SELF), null);
});

test("a txn mentioning several seats including mine is a wake", () => {
  const got = decideWake("julian.9.json", envelope("julian", ["advisor/claude", SELF]), SELF);
  assert.equal(got?.from, "julian");
});

test("a txn mentioning nobody is not a wake", () => {
  assert.equal(decideWake("julian.9.json", envelope("julian", []), SELF), null);
});

// Loader-quarantine posture (row 2). fs.watch also fires on files that are still being written,
// so a parse failure here is EXPECTED traffic, not an error condition -- one bad file must never
// stop the doorbell answering the next one.
test("malformed JSON is quarantined, not thrown", () => {
  assert.equal(decideWake("bad.json", "{ this is not json", SELF), null);
});

test("an envelope with no string agent is quarantined", () => {
  assert.equal(decideWake("bad.json", JSON.stringify({ ops: [] }), SELF), null);
});

test("an envelope whose ops are not an array is quarantined", () => {
  assert.equal(decideWake("bad.json", JSON.stringify({ agent: "julian", ops: "nope" }), SELF), null);
});

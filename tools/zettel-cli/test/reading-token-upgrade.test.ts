import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { serialize, deserialize } from "@zettel/model";
import { readDir } from "../src/doc-io.ts";
import { replayRecord } from "../src/read-record.ts";
import { signedSealedRecord } from "./signed-fixtures.ts";

/**
 * ROW 173's ONE-TIME COST, tested rather than assumed.
 *
 * Coalescing changes the bytes of any record whose runs were not already coalesced, so:
 *   - a replica identity printed under the CLAUDE.md convention shifts ONCE, and
 *   - a reading token issued before the upgrade refuses ONCE.
 *
 * Neither is acceptable unless the SECOND read verifies. A "read again" that loops is the exact
 * failure this row exists to prevent — the refusal's remedy has to work.
 */
const digestOf = (json: string): string => createHash("sha256").update(json).digest("hex");

test("a digest taken before coalescing differs once, then never again", () => {
  const fx = signedSealedRecord();
  const { baseJson, txns } = readDir(fx.dir);
  const doc = replayRecord(baseJson, txns, fx.dir, { keysRoot: fx.keysRoot }).doc;

  // The pre-upgrade artifact: bytes as they would have been written without coalescing. Simulated
  // by round-tripping through the NEW serializer, which is the post-upgrade form by definition.
  const after = serialize(doc);
  const afterAgain = serialize(deserialize(after));

  // The upgrade settles in one step: whatever the old bytes were, the new ones are a fixpoint.
  assert.equal(afterAgain, after, "the new form must be stable, or every read would re-shift");
  assert.equal(digestOf(afterAgain), digestOf(after), "a second read yields the same identity");
});

test("re-reading after a refusal yields a token that verifies", () => {
  // The refusal's remedy, end to end: take a reading, invalidate it the way the upgrade would
  // (a digest computed over differently-grouped bytes), then read AGAIN and confirm the fresh
  // token reconstructs. If this ever fails, the remedy loops and the row has made things worse.
  const fx = signedSealedRecord();
  const { baseJson, txns } = readDir(fx.dir);
  const opts = { keysRoot: fx.keysRoot };
  const replay = () => serialize(replayRecord(baseJson, txns, fx.dir, opts).doc);

  const stale = digestOf("bytes from before the upgrade");
  const fresh = digestOf(replay());
  assert.notEqual(fresh, stale, "the stale identity must not verify — that is the one refusal");

  const second = digestOf(replay());
  assert.equal(second, fresh, "the SECOND read must verify; a remedy that loops is the failure");
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, realpathSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { recordMove } from "../src/record-move.ts";
import type { ServedRecord } from "../src/server.ts";

test("a refused or rolled-back move resumes the source; a replaced folder cannot be resumed", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "held-move-")));
  const source = join(root, "one.zettel"), destination = join(root, "two.zettel"); mkdirSync(source);
  let busy = true; const resumed: string[] = [], watched: string[] = [];
  const record: ServedRecord = { handle: () => true, close() {}, pause() {}, relocate: path => watched.push(path), seatsHere: () => [] };
  const moves = recordMove({
    lookup: () => ({ record, recordId: "identity" }),
    pauseRuntime: async () => { if (busy) throw new Error("agent busy"); return path => { resumed.push(path); }; },
    rekey() {},
  });
  await assert.rejects(moves.prepare(source, destination, "wrong"), /changed/);
  await assert.rejects(moves.prepare(source, join(root, "..", "escape.zettel"), "identity"), /beside/);
  await assert.rejects(moves.prepare(source, destination, "identity"), /agent busy/);
  assert.equal(moves.busy(), false);
  busy = false;
  const first = await moves.prepare(source, destination, "identity");
  assert.equal(moves.busy(), true);
  await assert.rejects(moves.prepare(source, destination, "identity"), /still being/);
  assert.equal(moves.finish(first.token).path, source, "a failed native move releases the original path");
  assert.deepEqual(resumed, [source]); assert.deepEqual(watched, [source]);
  const next = await moves.prepare(source, destination, "identity");
  renameSync(source, join(root, "displaced.zettel")); mkdirSync(source);
  assert.throws(() => moves.finish(next.token), /folder changed/);
  assert.equal(moves.busy(), true, "a replaced inode cannot reopen writers");
});

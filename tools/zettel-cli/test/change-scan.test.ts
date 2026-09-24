// The four pins of change-awareness slice 1, Task 1 (plan 2026-09-21):
// a reply is not a change; the cap is shared and `truncated` says so; `since` returns only what
// followed and `through` round-trips; a title change names its seat.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readRecord } from "../src/read-record.ts";
import { CHANGE_SCAN_CAP, scanChanges } from "../src/change-scan.ts";
import { append, blockHandles, comment, filesAddedBy, newRecord, reply, revise } from "./helpers/record-steps.ts";

test("a reply does not count as a change; the paragraph beside it does", () => {
  const dir = newRecord("julian");
  append(dir, "julian", "# Open questions");
  const paragraphFiles = filesAddedBy(dir, () => append(dir, "alex", "The update installed."));
  const thread = comment(dir, "alex", blockHandles(dir)[1]!, "does the download work?");
  const replyFiles = filesAddedBy(dir, () => reply(dir, "nik", thread, "yes, it installed fine"));

  const { baseJson, txns } = readRecord(dir);
  const scan = scanChanges(baseJson, txns);
  const counted = new Set(scan.edits.map((edit) => edit.file));

  for (const file of replyFiles) assert.equal(counted.has(file), false, `${file} is a reply and must not count`);
  for (const file of paragraphFiles) assert.equal(counted.has(file), true, `${file} is a body edit and must count`);
  assert.equal(scan.createdBy, "julian");
  assert.equal(scan.truncated, false);
});

test("the cap is the shared constant, and truncated says older changes exist", () => {
  const dir = newRecord("julian");
  for (let i = 0; i < CHANGE_SCAN_CAP + 3; i += 1) append(dir, "alex", `line ${i}`);

  const { baseJson, txns } = readRecord(dir);
  const scan = scanChanges(baseJson, txns);

  assert.equal(scan.edits.length, CHANGE_SCAN_CAP);
  assert.equal(scan.truncated, true);
  // The cap keeps the NEWEST edits: the last one scanned is the last one written.
  assert.equal(scan.edits.at(-1)!.seq, scan.through);
});

test("since returns only what followed the cursor, and through round-trips", () => {
  const dir = newRecord("julian");
  append(dir, "alex", "one");
  const first = readRecord(dir);
  const cursor = scanChanges(first.baseJson, first.txns).through;

  append(dir, "nik", "two");
  const after = readRecord(dir);
  const scan = scanChanges(after.baseJson, after.txns, { since: cursor });

  assert.deepEqual([...new Set(scan.edits.map((edit) => edit.seat))], ["nik"]);
  assert.ok(scan.through > cursor, `through ${scan.through} should exceed the cursor ${cursor}`);
  assert.equal(scan.truncated, false);
});

test("a title change names its seat", () => {
  const dir = newRecord("julian");
  append(dir, "julian", "# Old title");
  append(dir, "julian", "a paragraph under it");
  const { baseJson: before, txns: txnsBefore } = readRecord(dir);
  assert.equal(scanChanges(before, txnsBefore).retitledBy, null);

  revise(dir, "nik", blockHandles(dir)[1]!, "Old title", "New title");

  const { baseJson, txns } = readRecord(dir);
  assert.equal(scanChanges(baseJson, txns).retitledBy, "nik");
});

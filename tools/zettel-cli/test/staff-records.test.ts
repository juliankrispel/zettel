import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { classifyRecord } from "@zettel/collaboration";
import { createStaffRecordReader } from "../src/staff-records.ts";

const record = (root: string, name: string): { name: string; path: string } => {
  const path = join(root, `${name}.zettel`);
  mkdirSync(join(path, "txns"), { recursive: true });
  writeFileSync(join(path, "base.json"), '{"markOps":[],"runs":[],"v":1}');
  return { name, path };
};

test("unchanged staff records reuse identity folds and a nested landing invalidates one record", () => {
  const root = mkdtempSync(join(tmpdir(), "zettel-staff-records-"));
  const changed = record(root, "changed");
  const untouched = record(root, "untouched");
  let folds = 0;
  const reader = createStaffRecordReader({
    classify: (txns) => { folds++; return classifyRecord(txns); },
  });
  try {
    const first = reader([changed, untouched]);
    const second = reader([changed, untouched]);
    assert.deepEqual(second, first);
    assert.equal(folds, 2, "the unchanged second snapshot folds no identity");
    assert.equal(reader([{ ...changed, name: "renamed" }, untouched])[0]?.name, "renamed");
    assert.equal(folds, 2, "a shelf rename does not refold record identity");

    mkdirSync(join(changed.path, "txns", "cc"), { recursive: true });
    writeFileSync(join(changed.path, "txns", "cc", "serve-snappy.0.json"), "{}");
    reader([changed, untouched]);
    assert.equal(folds, 3, "only the record whose landed state changed folds again");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

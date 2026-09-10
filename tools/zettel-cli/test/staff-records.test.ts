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

test("signed staff records project the fold's founder, historical grants, and sorted revocations", () => {
  const root = mkdtempSync(join(tmpdir(), "zettel-staff-records-signed-"));
  const signed = record(root, "signed");
  try {
    const reader = createStaffRecordReader({
      classify: () => ({
        kind: "signed", regime: "clear", salt: null,
        founder: "julian",
        authorized: new Map([["julian", ["founder-key"]], ["cc/z", ["z-key"]], ["cc/a", ["a-key"]]]),
        revoked: new Map([
          ["cc/z", { frontier: 7, by: "julian", grant: "julian.2.json" }],
          ["cc/a", { frontier: 3, by: "julian", grant: "julian.1.json" }],
        ]),
        valid: new Set(),
        quarantined: [],
      }),
    });
    assert.deepEqual(reader([signed]), [{
      name: "signed",
      signed: true,
      founder: "julian",
      granted: ["cc/a", "cc/z", "julian"],
      revoked: ["cc/a", "cc/z"],
    }]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

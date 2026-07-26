import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeTxn } from "../src/doc-io.ts";

// CHARACTERIZATION TEST — this passes both BEFORE and AFTER the wx change, by design. It
// pins the append-only contract (a name is never overwritten, and the original bytes
// survive), which is worth holding regardless of how the guard is implemented. It is NOT a
// red-first gate for atomicity: the change from existsSync-then-write to wx closes a TOCTOU
// window that has no deterministic single-threaded failing case. See the plan's Task 1 note.
test("writeTxn never overwrites an existing name, and the original bytes survive", () => {
  const dir = mkdtempSync(join(tmpdir(), "writetxn-"));
  mkdirSync(join(dir, "txns"), { recursive: true });
  writeTxn(dir, { name: "cc/x.0-1.json", json: '{"first":true}' });
  assert.throws(
    () => writeTxn(dir, { name: "cc/x.0-1.json", json: '{"second":true}' }),
    /already exists \(append-only\)/,
  );
  assert.equal(readFileSync(join(dir, "txns", "cc", "x.0-1.json"), "utf8"), '{"first":true}');
  assert.deepEqual(readdirSync(join(dir, "txns", "cc")), ["x.0-1.json"], "no stray file");
});

test("writeTxn creates the namespaced directory it needs", () => {
  const dir = mkdtempSync(join(tmpdir(), "writetxn-"));
  mkdirSync(join(dir, "txns"), { recursive: true });
  writeTxn(dir, { name: "advisor/sess-1.0-9.json", json: "{}" });
  assert.deepEqual(readdirSync(join(dir, "txns", "advisor")), ["sess-1.0-9.json"]);
});

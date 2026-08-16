import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lifecycleLogPath, recordLifecycleInvocation } from "../src/lifecycle-log.ts";

test("lifecycle invocation counts live beside discovery state and never touch the record", (t) => {
  const root = mkdtempSync(join(tmpdir(), "zettel-lifecycle-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const stateDir = join(root, "state", "zettel");
  const record = join(root, "margin.zettel");
  mkdirSync(join(record, "txns"), { recursive: true });
  writeFileSync(join(record, "base.json"), "{}\n");
  const before = readdirSync(record, { recursive: true }).map(String).sort();

  recordLifecycleInvocation("watch", { stateDir, mode: "next" });
  recordLifecycleInvocation("attend", { stateDir, mode: "resident" });

  assert.deepEqual(readdirSync(record, { recursive: true }).map(String).sort(), before);
  const path = lifecycleLogPath({ stateDir });
  assert.equal(statSync(path).mode & 0o777, 0o600);
  const rows = readFileSync(path, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(rows.map(({ door, mode }) => ({ door, mode })), [
    { door: "watch", mode: "next" },
    { door: "attend", mode: "resident" },
  ]);
  assert.ok(rows.every((row) => typeof row.at === "string" && typeof row.pid === "number"));
});

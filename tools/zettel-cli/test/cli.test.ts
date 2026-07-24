import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { doc, marker, text, pid, serialize, serializePositionId } from "@zettel/model";

// Integration tests for the advisor CLI: spawn the real binary against a tmp doc directory
// and assert its readings + that write verbs append txn files as advisor/cli.

const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const PARA = pid("import/md", 0);

const run = (args: string[]): string =>
  execFileSync("node", ["--import", "tsx", "src/index.ts", ...args], { cwd: CLI_DIR, encoding: "utf8" });

const seed = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "zettel-cli-"));
  mkdirSync(join(dir, "txns"), { recursive: true });
  writeFileSync(join(dir, "base.json"), serialize(doc(marker(PARA, "paragraph"), text(pid("import/md", 1), "Hello world"))));
  return dir;
};

test("read prints the reading", () => {
  assert.match(run(["read", seed()]), /Hello world/);
});

test("stat emits stable parseable JSON", () => {
  const s = JSON.parse(run(["stat", seed()])) as Record<string, number>;
  assert.equal(s["txnFiles"], 0);
  assert.equal(s["markOps"], 0);
  assert.ok(s["runs"]! >= 2 && s["atoms"]! >= 12);
  assert.ok(typeof s["runsPer1000Atoms"] === "number");
});

test("comment then reply append txn files and show up attributed in read --comments", () => {
  const dir = seed();
  const handle = serializePositionId(PARA);
  const out = run(["comment", dir, handle, "worth a look"]);
  assert.match(out, /thread /);
  const thread = out.match(/thread (\S+)/)![1]!;
  run(["reply", dir, thread, "agreed"]);

  const comments = run(["read", dir, "--comments"]);
  assert.match(comments, /Hello world/);
  assert.match(comments, /advisor\/cli: worth a look/);
  assert.match(comments, /advisor\/cli: agreed/);

  // files were namespaced under advisor/
  assert.ok(readdirSync(join(dir, "txns")).includes("advisor"));
});

test("resolve marks the thread resolved in the reading", () => {
  const dir = seed();
  const handle = serializePositionId(PARA);
  const thread = run(["comment", dir, handle, "x"]).match(/thread (\S+)/)![1]!;
  run(["resolve", dir, thread]);
  assert.match(run(["read", dir, "--comments"]), /\[resolved\]/);
});

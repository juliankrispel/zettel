import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(CLI_DIR, "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));
const ROOT = mkdtempSync(join(tmpdir(), "zettel-find-"));
const RECORD = join(ROOT, "record.zettel");
const ENV = { ...process.env, ZETTEL_AGENT: "agent/find-test", XDG_CONFIG_HOME: join(ROOT, "config") };

const run = (args: string[]): string => execFileSync(
  "node", ["--import", TSX_LOADER, CLI_ENTRY, ...args],
  { cwd: ROOT, env: ENV, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
);
const capture = (args: string[]) => {
  const result = spawnSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args], { cwd: ROOT, env: ENV, encoding: "utf8" });
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
};
const txnCount = (): number =>
  (readdirSync(join(RECORD, "txns"), { recursive: true }) as string[]).filter((name) => name.endsWith(".json")).length;

run(["init", RECORD]);
run(["append", RECORD, "The QUICK Brown fox.\n\nA quiet second paragraph."]);
const bodyHandle = run(["read", RECORD, "--handles"])
  .split("\n").find((line) => line.includes("QUICK Brown"))!.split(/\s+/)[0]!;
const thread = run(["comment", RECORD, bodyHandle, "Agent ERGONOMICS matters."]).match(/thread (\S+)/)![1]!;
run(["reply", RECORD, thread, "A second ergonomics observation."]);
const ergonomicsReplies = [...run(["read", RECORD, "--thread", thread]).matchAll(/reply=(\S+)/g)].map((m) => m[1]!);
const vanishing = run(["comment", RECORD, bodyHandle, "This VANISHING reply is temporary."]).match(/thread (\S+)/)![1]!;
const comments = run(["read", RECORD, "--comments"]);
const vanishingReply = comments.match(new RegExp(`VANISHING[^\n]+reply=(\\S+)`))![1]!;
run(["retract", RECORD, vanishing, vanishingReply]);

test("find is case-insensitive over live body blocks", () => {
  const out = run(["find", RECORD, "quick"]).trim().split("\t");
  assert.equal(out[0], bodyHandle);
  assert.equal(out[1], "block");
  assert.match(out[2] ?? "", /QUICK Brown/);
});

test("find searches live comment replies and emits one row per matching beat, each under its own reply handle", () => {
  const lines = run(["find", RECORD, "ErGoNoMiCs"]).trim().split("\n").filter(Boolean);
  assert.equal(lines.length, 2, `each matching beat is its own row:\n${lines.join("\n")}`);
  const handles = lines.map((line) => line.split("\t")[0]!.replace("reply=", ""));
  assert.deepEqual([...handles].sort(), [...ergonomicsReplies].sort());
  for (const line of lines) {
    const fields = line.split("\t");
    assert.match(fields[0] ?? "", /^reply=/, "the handle names the beat displayed, not its thread");
    assert.equal(fields[1], "reply");
  }
  assert.match(lines.join("\n"), /agent\/find-test: Agent ERGONOMICS matters/);
  assert.match(lines.join("\n"), /agent\/find-test: A second ergonomics observation/);
});

test("find excludes retracted replies", () => {
  assert.equal(run(["find", RECORD, "VANISHING"]), "");
});

test("find --json is JSONL and exposes no presentation coordinates", () => {
  const rows = run(["find", RECORD, "quick", "--json"]).trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0], {
    handle: bodyHandle,
    kind: "block",
    snippet: "The QUICK Brown fox.",
    blockType: "paragraph",
  });
  const forbidden = new Set(["line", "lineNumber", "offset", "from", "to", "range"]);
  for (const row of rows) for (const key of Object.keys(row)) assert.equal(forbidden.has(key), false, `forbidden positional key ${key}`);
});

test("find output has no line-number prefix and find stays a read", () => {
  const before = txnCount();
  const out = run(["find", RECORD, "quick"]);
  assert.doesNotMatch(out, /^\d+:/m);
  assert.equal(txnCount(), before);
});

test("find refuses an empty query", () => {
  for (const query of ["", "   "]) {
    const result = capture(["find", RECORD, query]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /query.*empty|empty.*query/i);
  }
});

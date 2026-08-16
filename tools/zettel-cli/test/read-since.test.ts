import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "../../collab-proto/src/client-core.ts";
import { txnFromJson } from "../../collab-proto/src/txn-io.ts";
import { readDir, writeTxn } from "../src/doc-io.ts";
import { bodyReadings } from "../src/reading.ts";

const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(CLI_DIR, "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));
const ROOT = mkdtempSync(join(tmpdir(), "zettel-read-since-"));
const RECORD = join(ROOT, "record.zettel");
const ENV = { ...process.env, ZETTEL_AGENT: "agent/since-test", XDG_CONFIG_HOME: join(ROOT, "config") };

const run = (args: string[]): string => execFileSync(
  "node", ["--import", TSX_LOADER, CLI_ENTRY, ...args],
  { cwd: ROOT, env: ENV, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
);
const capture = (args: string[]) => {
  const result = spawnSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args], { cwd: ROOT, env: ENV, encoding: "utf8" });
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
};
const ledger = () => readDir(RECORD);
const maxSeq = (): number => Math.max(0, ...ledger().txns.map((file) => txnFromJson(file.json).seq));
const handleBeside = (label: string): string => {
  const line = run(["read", RECORD, "--handles"]).split("\n").find((candidate) => candidate.includes(label));
  assert.ok(line, `missing ${label}`);
  return line!.trim().split(/\s+/)[0]!;
};

run(["init", RECORD]);
run(["append", RECORD, "change me\n\nremove me\n\nleave me alone"]);
const changed = handleBeside("change me");
const removed = handleBeside("remove me");
const unchanged = handleBeside("leave me alone");
const thread = run(["comment", RECORD, changed, "Before the cutoff."]).match(/thread (\S+)/)![1]!;
const boundary = maxSeq();

run(["revise", RECORD, changed, "changed after cutoff"]);

// Task 4's fixture removes through the existing Client primitive. Task 5 adds the CLI door; the
// since reading must describe the convergent txn, not depend on which door minted it.
{
  const { baseJson, txns } = ledger();
  const client = new Client("agent/since-delete", baseJson, txns);
  const block = bodyReadings(client.doc).find((row) => row.handle === removed)!;
  writeTxn(RECORD, client.deleteRange(block.markerOffset, block.to - block.markerOffset, "test", 10));
}
run(["reply", RECORD, thread, "After the cutoff."]);
const through = maxSeq();

test("read --since prints changed, removed and conversational readings, not unchanged blocks", () => {
  const out = run(["read", RECORD, "--since", String(boundary)]);
  assert.match(out, new RegExp(`^since=${boundary} through=${through}$`, "m"));
  assert.match(out, new RegExp(`${changed}\\s+changed after cutoff`));
  assert.match(out, new RegExp(`removed block ${removed}\\s+remove me`));
  assert.match(out, new RegExp(`changed thread=${thread}`));
  assert.match(out, /Before the cutoff/);
  assert.match(out, /After the cutoff/);
  assert.doesNotMatch(out, new RegExp(unchanged));
  assert.doesNotMatch(out, /leave me alone/);
});

test("a cutoff at the current maximum prints only its header", () => {
  assert.equal(run(["read", RECORD, "--since", String(through)]), `since=${through} through=${through}\n`);
});

test("read --since refuses invalid values and mixed readings", () => {
  const cases = [
    ["read", RECORD, "--since", "-1"],
    ["read", RECORD, "--since", "later"],
    ["read", RECORD, "--since", "1.5"],
    ["read", RECORD, "--since", String(boundary), "--comments"],
    ["read", RECORD, "--since", String(boundary), "--handles"],
    ["read", RECORD, "--since", String(boundary), "--json", "--handles"],
  ];
  for (const args of cases) {
    const result = capture(args);
    assert.notEqual(result.status, 0, `${args.join(" ")} must refuse`);
  }
});

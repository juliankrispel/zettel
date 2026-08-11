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

const fixture = () => {
  const root = mkdtempSync(join(tmpdir(), "zettel-agent-ergonomics-roundtrip-"));
  const record = join(root, "record.zettel");
  const env = { ...process.env, ZETTEL_AGENT: "agent/roundtrip", XDG_CONFIG_HOME: join(root, "config") };
  const run = (args: string[]): string => execFileSync(
    "node", ["--import", TSX_LOADER, CLI_ENTRY, ...args],
    { cwd: root, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
  const capture = (args: string[]) => {
    const result = spawnSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args], { cwd: root, env, encoding: "utf8" });
    return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
  };
  const txnCount = () =>
    (readdirSync(join(record, "txns"), { recursive: true }) as string[]).filter((name) => name.endsWith(".json")).length;
  run(["init", record]);
  return { record, run, capture, txnCount };
};

test("find -> scoped read -> comment -> find -> scoped thread -> reply runs verbatim on one real record", () => {
  const { record, run } = fixture();
  run(["append", record, "The NAMED PATH begins here."]);

  const blockResult = run(["find", record, "named path"]).trim();
  const block = blockResult.split("\t")[0]!;
  assert.ok(block.length > 0);
  assert.match(run(["read", record, "--block", block]), /NAMED PATH begins here/);

  run(["comment", record, block, "Does the round trip stay named?"]);
  const threadResult = run(["find", record, "round trip stay named"]).trim();
  // find names the beat that matched — the comment's own opening reply — not its thread.
  const reply = threadResult.split("\t")[0]!;
  assert.match(reply, /^reply=/);
  assert.match(run(["read", record, "--thread", reply]), /Does the round trip stay named/);

  run(["reply", record, reply, "Yes — no position was reconstructed."]);
  const final = run(["read", record, "--thread", reply]);
  assert.match(final, /no position was reconstructed/);
});

test("block and thread handles made stale refuse at every relevant verb without another write", () => {
  const { record, run, capture, txnCount } = fixture();
  run(["append", record, "A block that will become stale."]);
  const block = run(["find", record, "become stale"]).trim().split("\t")[0]!;
  const thread = run(["comment", record, block, "A thread that will become stale."]).match(/thread (\S+)/)![1]!;

  run(["remove", record, block]);
  let before = txnCount();
  for (const args of [
    ["read", record, "--block", block],
    ["comment", record, block, "no"],
    ["revise", record, block, "no"],
    ["remove", record, block],
  ]) {
    const result = capture(args);
    assert.notEqual(result.status, 0, `${args[0]} must refuse the stale block`);
  }
  assert.equal(txnCount(), before);
  const remainingFindHandles = run(["find", record, "become stale"])
    .split("\n").filter(Boolean).map((line) => line.split("\t")[0]);
  assert.equal(remainingFindHandles.includes(block), false, "find must not return the tombstoned block");

  run(["retract", record, thread]);
  before = txnCount();
  for (const args of [
    ["read", record, "--thread", thread],
    ["reply", record, thread, "no"],
    ["resolve", record, thread],
    ["react", record, thread, thread, "👍"],
    ["retract", record, thread],
  ]) {
    const result = capture(args);
    assert.notEqual(result.status, 0, `${args[0]} must refuse the stale thread`);
  }
  assert.equal(txnCount(), before);
});

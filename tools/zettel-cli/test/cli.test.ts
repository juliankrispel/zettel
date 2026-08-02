import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { doc, marker, text, pid, serialize, serializePositionId } from "@zettel/model";

// Integration tests for the advisor CLI: spawn the real binary against a tmp doc directory
// and assert its readings + that write verbs append txn files as advisor/cli.

const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
// Absolute paths to the entry script and the tsx loader, so both can be spawned with a cwd
// outside CLI_DIR (needed below to simulate "no derivable identity" — this test file itself
// runs from inside a git worktree, so cwd: CLI_DIR would always derive an identity, and a
// relative "--import tsx" only resolves relative to the spawned process's own cwd).
const CLI_ENTRY = join(CLI_DIR, "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));
const PARA = pid("import/md", 0);

const run = (args: string[]): string =>
  execFileSync("node", ["--import", "tsx", "src/index.ts", ...args], { cwd: CLI_DIR, encoding: "utf8" });

// Write verbs no longer have an implicit seat. Tests that exercise them say who they are.
// The agent option PRECEDES the verb. Options are legal only before a free-text verb's
// prose now — everything after a thread/block handle is content the caller typed.
const runAs = (args: string[], agent = "advisor/cli"): string => run(["--agent", agent, ...args]);

const captureAs = (args: string[], agent = "advisor/cli"): { status: number | null; stdout: string; stderr: string } => {
  const r = spawnSync("node", ["--import", "tsx", "src/index.ts", "--agent", agent, ...args], {
    cwd: CLI_DIR,
    encoding: "utf8",
  });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
};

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
  const out = runAs(["comment", dir, handle, "worth a look"]);
  assert.match(out, /thread /);
  const thread = out.match(/thread (\S+)/)![1]!;
  runAs(["reply", dir, thread, "agreed"]);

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
  const thread = runAs(["comment", dir, handle, "x"]).match(/thread (\S+)/)![1]!;
  runAs(["resolve", dir, thread]);
  assert.match(run(["read", dir, "--comments"]), /\[resolved\]/);
});

test("thread verbs diagnose a block handle as the other namespace, not as missing", () => {
  const dir = seed();
  const block = serializePositionId(PARA);
  const thread = runAs(["comment", dir, block, "x"]).match(/thread (\S+)/)![1]!;

  const cases: [string, string[]][] = [
    ["reply", ["reply", dir, block, "wrong namespace"]],
    ["resolve", ["resolve", dir, block]],
    ["retract", ["retract", dir, block]],
    ["react", ["react", dir, block, thread, "👍"]],
    ["summon", ["summon", dir, block]],
  ];

  for (const [verb, args] of cases) {
    const r = captureAs(args);
    assert.notEqual(r.status, 0, `${verb} must refuse a block handle`);
    assert.match(r.stderr, new RegExp(`${verb === "summon" ? "summon: " : ""}no thread ${block}.*names a BLOCK`, "s"), r.stderr);
    assert.match(r.stderr, /threads are printed by 'zettel read .* --comments'/s, r.stderr);
  }
});

test("comment diagnoses a thread handle as the other namespace, not as a missing block", () => {
  const dir = seed();
  const block = serializePositionId(PARA);
  const thread = runAs(["comment", dir, block, "x"]).match(/thread (\S+)/)![1]!;

  const r = captureAs(["comment", dir, thread, "wrong namespace"]);

  assert.notEqual(r.status, 0, "comment must refuse a thread handle");
  assert.match(r.stderr, new RegExp(`comment: no block ${thread}.*names a THREAD`, "s"), r.stderr);
  assert.match(r.stderr, /blocks are printed by 'zettel read .* --handles'/s, r.stderr);
});

test("a write verb with no derivable identity refuses and writes nothing", () => {
  const dir = seed();
  const env = { ...process.env };
  delete env["ZETTEL_AGENT"];
  // Run with cwd outside any git repo (os.tmpdir(), not CLI_DIR) so there is truly nothing to
  // derive from — this session's own checkout is itself a worktree, so cwd: CLI_DIR would derive
  // an identity rather than refuse.
  const noRepoDir = mkdtempSync(join(tmpdir(), "no-agent-"));
  assert.throws(
    () => execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "comment", dir, serializePositionId(PARA), "hi"],
      { cwd: noRepoDir, encoding: "utf8", env, stdio: "pipe" }),
    /no agent identity for a write/,
  );
  assert.deepEqual(readdirSync(join(dir, "txns")), [], "nothing was appended");
});

// FIX 1 (critical), end-to-end: `--agent ""` used to pass the write refusal (empty string is
// neither null nor undefined, so `??` let it through) and mint a txn file named `.<range>.json`
// that no reader could ever address by agent again. From a directory with nothing else to
// derive from, a blank --agent must refuse exactly like an absent one.
test("--agent \"\" (blank) refuses a write and writes nothing, same as no identity at all", () => {
  const dir = seed();
  const env = { ...process.env };
  delete env["ZETTEL_AGENT"];
  const noRepoDir = mkdtempSync(join(tmpdir(), "no-agent-"));
  assert.throws(
    () => execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "--agent", "", "comment", dir, serializePositionId(PARA), "hi"],
      { cwd: noRepoDir, encoding: "utf8", env, stdio: "pipe" }),
    /no agent identity for a write/,
  );
  assert.deepEqual(readdirSync(join(dir, "txns")), [], "nothing was appended");
});

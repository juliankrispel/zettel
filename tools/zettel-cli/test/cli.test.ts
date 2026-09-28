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

  // `reply`, `retract`, `resolve`, and `react` all go through the shared resolver
  // (src/handles.ts), whose refusal names both grains and the verb that takes the one the
  // caller actually has — the "other namespace, not missing" diagnosis, in one wording.
  const sharedResolverCases: [string, string[]][] = [
    ["reply", ["reply", dir, block, "wrong namespace"]],
    ["retract", ["retract", dir, block]],
    ["resolve", ["resolve", dir, block]],
    ["react", ["react", dir, block, thread, "👍"]],
  ];
  for (const [verb, args] of sharedResolverCases) {
    const r = captureAs(args);
    assert.notEqual(r.status, 0, `${verb} must refuse a block handle`);
    assert.match(r.stderr, new RegExp(`${block} names a BLOCK`), r.stderr);
    // Retargeted from `doesNotMatch(/not found/)`: the not-found branch's actual wording is
    // "no THREAD or REPLY … in this record", which never contains "not found" either — so the
    // old guard could never fire for real. This checks the thing that actually distinguishes
    // a wrong-grain refusal from a not-found one.
    assert.doesNotMatch(r.stderr, /no THREAD or REPLY .* in this record/, r.stderr);
    assert.match(r.stderr, /'zettel comment' takes a BLOCK/, r.stderr);
    // PRINTED_BY.thread and PRINTED_BY.reply (src/handles.ts) were otherwise unguarded by any
    // test in the package — nothing pinned the "where to find one" half of this refusal.
    assert.match(r.stderr, /--comments' prints them as thread=/, r.stderr);
    assert.match(r.stderr, /--comments' prints them as reply=/, r.stderr);
  }
});

test("comment diagnoses a thread handle as the other namespace, not as a missing block", () => {
  const dir = seed();
  const block = serializePositionId(PARA);
  const thread = runAs(["comment", dir, block, "x"]).match(/thread (\S+)/)![1]!;

  const r = captureAs(["comment", dir, thread, "wrong namespace"]);

  // `comment` now diagnoses through the same shared resolver (src/handles.ts) as
  // reply/retract/resolve/react above, so its wording matches theirs rather than the bespoke
  // "no block X — that names a THREAD" phrasing this test used to pin.
  assert.notEqual(r.status, 0, "comment must refuse a thread handle");
  assert.match(r.stderr, new RegExp(`comment: ${thread} names a THREAD`), r.stderr);
  // Retargeted for the same reason as above: the not-found branch here would say
  // "no BLOCK … in this record", which is what this negative assertion must actually rule out.
  assert.doesNotMatch(r.stderr, /no BLOCK .* in this record/, r.stderr);
  assert.match(r.stderr, /'zettel read .* --handles' prints one for every block/s, r.stderr);
});

test("a write verb with no derivable identity refuses and writes nothing", () => {
  const dir = seed();
  const env = { ...process.env };
  delete env["ZETTEL_AGENT"];
  // Run with cwd outside any git repo (os.tmpdir(), not CLI_DIR) and an isolated config so there
  // is truly no identity. This session's checkout would derive one, and the developer's real XDG
  // config may contain a global human seat whose distinct refusal is tested elsewhere.
  const noRepoDir = mkdtempSync(join(tmpdir(), "no-agent-"));
  assert.throws(
    () => execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "comment", dir, serializePositionId(PARA), "hi"],
      { cwd: noRepoDir, encoding: "utf8", env: { ...env, XDG_CONFIG_HOME: join(noRepoDir, "xdg") }, stdio: "pipe" }),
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
      { cwd: noRepoDir, encoding: "utf8", env: { ...env, XDG_CONFIG_HOME: join(noRepoDir, "xdg") }, stdio: "pipe" }),
    /no agent identity for a write/,
  );
  assert.deepEqual(readdirSync(join(dir, "txns")), [], "nothing was appended");
});

// --- `zettel comment` IS ONE WRITE, and its refusal is whole-write too -------------------------
//
// R-2 makes an unacceptable reply block refuse the WHOLE write, and G-4
// (tools/collab-proto/test/reply-block-parse.test.ts) verifies that at the `Client` layer -- where
// `Client.comment` takes no text at all. Bundling a thread and its first reply into one command is
// this VERB's own invention, so the verb had to establish the property for itself, and it did not:
// it wrote the thread's txn, THEN called reply, which now THROWS where it used to merely flatten.
// The command exited 1 saying "Nothing was written" having written a txn and left a permanent
// empty orphan thread -- in an APPEND-ONLY record, where nothing can be taken back.
//
// Asserted on the RECORD, the way G-4 is: the txn directory and the thread listing, never on the
// console. The message already said the right thing while the record said otherwise; that is the
// whole finding.
const commentRefusalLeavesNothing = (prose: string, expected: RegExp): void => {
  const dir = seed();
  const r = captureAs(["comment", dir, serializePositionId(PARA), prose]);
  assert.equal(r.status, 1, "the command failed");
  assert.match(r.stderr, expected, "and said why");
  assert.match(r.stderr, /Nothing was written/, "and claimed nothing was written");
  assert.deepEqual(readdirSync(join(dir, "txns")), [], "no txn file was appended");
  assert.match(runAs(["read", dir, "--comments"]), /\(no comments\)/, "no orphan thread was left behind");
};

test("a refused nested list in `comment` writes NO txn and leaves NO orphan thread", () => {
  commentRefusalLeavesNothing("- a\n  - nested\n", /nested list/);
});

test("a refused H4 heading in `comment` writes NO txn and leaves NO orphan thread", () => {
  commentRefusalLeavesNothing("#### a heading", /heading-4/);
});

// The control: the accepted path must still file BOTH txns and open a real thread carrying the
// reply. A "refuse everything" mutation passes both tests above and fails this one.
test("an accepted `comment` still files the thread AND its first reply", () => {
  const dir = seed();
  const out = runAs(["comment", dir, serializePositionId(PARA), "- a\n- b\n"]);
  assert.match(out, /thread /);
  const listing = runAs(["read", dir, "--comments"]);
  assert.match(listing, /- a/);
  assert.match(listing, /- b/);
});

// ---- THE RETIRED VERBS (board row 180) --------------------------------------
//
// `attend`, `staff`, `watch` and `sessions` were the in-app runner. They are gone, and what
// matters here is HOW they are gone: a retired verb refuses BY NAME, in one sentence naming the
// door that replaced it. Falling through to the unknown-verb front page would be the substitution
// this repository's house law forbids -- somebody who typed `zettel watch` would be handed a
// usage dump that never mentions watching, and would reasonably conclude they mistyped.
for (const verb of ["attend", "staff", "watch", "sessions"]) {
  test(`${verb} is retired and refuses by name`, () => {
    // With --help, because that is the gentlest thing a reader types when a verb surprises them:
    // even that must not dispatch, and must not print the front page as if the verb existed.
    const r = spawnSync("node", ["--import", "tsx", "src/index.ts", verb, "--help"], { cwd: CLI_DIR, encoding: "utf8" });
    assert.notEqual(r.status, 0, `${verb} must not dispatch:\n${r.stdout}${r.stderr}`);
    assert.match(r.stderr, new RegExp(`zettel ${verb} is retired`), `${verb} must refuse by name, not with an unknown-verb usage dump:\n${r.stderr}`);
    assert.match(r.stderr, /zettel_wait/, `${verb}'s refusal must name the door that replaced it:\n${r.stderr}`);
    assert.match(r.stderr, /MCP door/, `${verb}'s refusal must say where zettel_wait lives:\n${r.stderr}`);
    assert.doesNotMatch(r.stderr, /QUICK START/, `${verb} must not answer with the front page:\n${r.stderr}`);
  });
}

// The retired table must not swallow a MISTYPED verb: those still get the front page, which is
// the right answer for somebody who does not know what exists. (`toString` is the prototype-key
// case help.test.ts records -- a plain object literal would make it a "retired verb".)
for (const mistyped of ["wach", "toString"]) {
  test(`${mistyped} is not a retired verb -- a stranger still gets the front page`, () => {
    // Bare, not --help: `--help` is honoured before dispatch and answers on STDOUT with exit 0
    // for anything it does not recognise, so the discriminating form is the one a typo takes.
    const r = spawnSync("node", ["--import", "tsx", "src/index.ts", mistyped], { cwd: CLI_DIR, encoding: "utf8" });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /QUICK START/, `${mistyped} must fall back to the front page:\n${r.stderr}`);
    assert.doesNotMatch(r.stderr, /is retired/, `${mistyped} is a typo, not a retirement:\n${r.stderr}`);
  });
}

// The same refusal with no --help and with a record named, because a retired verb is refused for
// being retired -- not for its arity, and not only when the reader asks for help.
for (const argv of [["watch", "some.zettel"], ["staff", "hire", "edith"], ["sessions"], ["attend", "some.zettel", "--server", "http://127.0.0.1:1"]]) {
  test(`zettel ${argv.join(" ")} is refused by name`, () => {
    const r = spawnSync("node", ["--import", "tsx", "src/index.ts", ...argv], { cwd: CLI_DIR, encoding: "utf8" });
    assert.notEqual(r.status, 0, `must not dispatch:\n${r.stdout}${r.stderr}`);
    assert.match(r.stderr, new RegExp(`zettel ${argv[0]} is retired`), r.stderr);
    assert.match(r.stderr, /zettel_wait/, r.stderr);
  });
}

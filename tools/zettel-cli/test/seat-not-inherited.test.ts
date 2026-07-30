import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

// A NAME NOBODY CHOSE MUST NOT OUTLIVE THE SESSION THAT MADE IT UP.
//
// `.seat` is a default that outlives its writer, so only a choice ABOUT THE RECORD may enter it
// — the init prompt's answer, or an explicit `--agent`. A worktree derivation is a session's
// claim about itself. So is ZETTEL_AGENT, and that one is worse: it is the variable
// `zettel summon` prints, so it is precisely how tooling hands a one-shot session its identity.
// A summoned agent running `init` would otherwise write `cc/<adjective-animal>` in as the
// record's permanent default.
//
// The second half of the rule is that even a legitimately-stored seat must not TRAVEL. Record
// directories are made to be committed; Julian's seat is not his collaborator's seat.

const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(CLI_DIR, "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));

// NO identity is reachable unless a test supplies one: ZETTEL_AGENT blanked (blank is absent),
// no --agent, and every cwd below is a plain /tmp directory or a real git CHECKOUT — never a
// linked worktree — so `deriveAgent` walks to the filesystem root and returns null.
const cli = (args: string[], cwd: string, env: NodeJS.ProcessEnv = {}): string =>
  execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, ZETTEL_AGENT: "", ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });

const cliFails = (args: string[], cwd: string, env: NodeJS.ProcessEnv = {}): string => {
  try {
    const out = cli(args, cwd, env);
    assert.fail(`expected a refusal, but the command succeeded with:\n${out}`);
  } catch (e) {
    if (e instanceof assert.AssertionError) throw e;
    const err = e as { stderr?: Buffer; stdout?: Buffer };
    return `${err.stdout?.toString() ?? ""}${err.stderr?.toString() ?? ""}`;
  }
};

const git = (args: string[], cwd: string): string =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

const home = (): string => mkdtempSync(join(tmpdir(), "zettel-inherit-"));
const seatFile = (rec: string): string | null =>
  existsSync(join(rec, ".seat")) ? readFileSync(join(rec, ".seat"), "utf8").trim() : null;
const txnCount = (rec: string): number =>
  (readdirSync(join(rec, "txns"), { recursive: true }) as string[]).filter((f) => String(f).endsWith(".json")).length;

// ---- which sources may be persisted ----------------------------------------

test("an explicit --agent is a choice about the record, and IS stored", () => {
  const h = home();
  const rec = join(h, "r.zettel");
  try {
    const out = cli(["init", rec, "--agent", "julian"], h);
    assert.equal(seatFile(rec), "julian");
    assert.match(out, /seat stored : .*\.seat/);
  } finally {
    rmSync(h, { recursive: true, force: true });
  }
});

// The summon hop, made concrete: this is exactly the environment `zettel summon` hands a
// spawned session, and the seat in it was invented by a random name generator.
test("a ZETTEL_AGENT seat is a claim about the session, and is NOT stored", () => {
  const h = home();
  const rec = join(h, "r.zettel");
  try {
    const out = cli(["init", rec], h, { ZETTEL_AGENT: "cc/amber-otter" });

    assert.equal(seatFile(rec), null, "a summoned session's env seat must not become the record's default");
    assert.doesNotMatch(out, /seat stored : .*\.seat/);

    // PIN A: attribution is untouched. That session really did perform the birth, so the birth
    // transaction is still signed by it. Persisting and attributing are different acts.
    assert.equal(txnCount(rec), 1, "the birth txn must still exist");
    assert.match(out, /seat\s+: cc\/amber-otter/, `the birth must still be attributed, got: ${out}`);
  } finally {
    rmSync(h, { recursive: true, force: true });
  }
});

test("a worktree-derived seat is a claim about the session, and is NOT stored", () => {
  const h = home();
  try {
    // A LINKED worktree is the only thing deriveAgent names (its .git is a FILE, not a dir).
    const origin = join(h, "origin");
    execFileSync("git", ["init", "-q", "-b", "main", origin], { stdio: "pipe" });
    git(["config", "user.email", "t@example.invalid"], origin);
    git(["config", "user.name", "T"], origin);
    git(["commit", "-q", "--allow-empty", "-m", "root"], origin);
    const wt = join(h, "my-session");
    git(["worktree", "add", "-q", wt, "-b", "side"], origin);
    assert.ok(existsSync(join(wt, ".git")), "the fixture must be a linked worktree");

    const rec = join(wt, "r.zettel");
    const out = cli(["init", rec], wt);

    assert.match(out, /seat\s+: cc\/my-session/, `the fixture must actually derive a seat, got: ${out}`);
    assert.equal(seatFile(rec), null, "a derived name must not become the record's default");
    assert.equal(txnCount(rec), 1, "the birth txn must still exist");
  } finally {
    rmSync(h, { recursive: true, force: true });
  }
});

// ---- THE CLONE GATE --------------------------------------------------------
//
// The specified gate, verbatim: clone a record whose origin had a `.seat`, run a write verb with
// no identity, and get the refusal — never the inherited name.
test("a cloned record does not carry its origin's seat: a write with no identity REFUSES", () => {
  const h = home();
  try {
    const origin = join(h, "origin");
    execFileSync("git", ["init", "-q", "-b", "main", origin], { stdio: "pipe" });
    git(["config", "user.email", "t@example.invalid"], origin);
    git(["config", "user.name", "T"], origin);

    // A record born under a HUMAN-CHOSEN seat, so `.seat` is legitimately written. Even this —
    // the allowed case — must not travel.
    const rec = join(origin, "r.zettel");
    cli(["init", rec, "--agent", "julian"], h);
    cli(["append", rec, "the argument begins here", "--agent", "julian"], h);
    assert.equal(seatFile(rec), "julian", "the fixture must have a seat to leak in the first place");

    git(["add", "-A"], origin);
    git(["commit", "-q", "-m", "share the record"], origin);

    // What a colleague actually does.
    const clone = join(h, "clone");
    execFileSync("git", ["clone", "-q", origin, clone], { stdio: "pipe" });
    const cloned = join(clone, "r.zettel");
    assert.ok(existsSync(join(cloned, "base.json")), "the record itself must have travelled");
    assert.ok(txnCount(cloned) >= 1, "the transactions must have travelled");

    // THE GATE, asserted as BEHAVIOUR first. cwd is the clone, whose .git is a DIRECTORY, so
    // nothing derives; the only identity anywhere near this command is the one that must not
    // have travelled. Checking the observable outcome before the file means a regression fails
    // here — at "the colleague wrote as Julian" — rather than at a filesystem detail that only
    // implies it.
    const err = cliFails(["append", cloned, "a line from the colleague"], clone);
    assert.match(err, /no agent identity for a write/, `must refuse, got: ${err}`);
    assert.doesNotMatch(err, /julian/, "the refusal must not name the origin's seat");

    // Nothing was written under the inherited name.
    assert.equal(txnCount(cloned), txnCount(rec), "a refused write must append nothing");
    // ...and the mechanism that produced that outcome.
    assert.equal(seatFile(cloned), null, "the origin's .seat must not be in the clone");
  } finally {
    rmSync(h, { recursive: true, force: true });
  }
});

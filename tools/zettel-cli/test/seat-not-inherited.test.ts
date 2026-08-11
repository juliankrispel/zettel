import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync, rmSync, renameSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { GLOBAL_SEAT_CONDITION, SCRIPTED_SEAT_ESCAPES } from "../src/seat.ts";

// A NAME NOBODY CHOSE MUST NOT OUTLIVE THE SESSION THAT MADE IT UP,
// AND A NAME SOMEBODY DID CHOOSE MUST NOT TRAVEL WITH THE RECORD.
//
// Half one — what may be STORED. Only a choice made where a human is demonstrably present: the
// init prompt's answer, or an explicit `--agent` while stdin is a TTY. A headless `--agent`
// still names the transaction author, but its spelling cannot prove a human supplied it: a name
// is not self-describing. Worktree derivations and ZETTEL_AGENT are likewise session claims, not
// permission to replace the machine's global human default.
//
// Half two — WHERE it is stored. Not in the record. A seat inside the record directory travelled
// by every transport: git carried it until a .gitignore was added, then `cp -r` and `tar` carried
// it anyway, because .gitignore is a git mechanism and this project's collaboration model is
// sneakernet. The seat now lives in per-user config keyed by the record's realpath, so there is
// nothing in the record to carry. These tests pin the consequences, including the ones that look
// like losses (a moved record forgets its seat) and are not.

const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(CLI_DIR, "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));

const home = (): string => mkdtempSync(join(tmpdir(), "zettel-inherit-"));

// NO identity is reachable unless a test supplies one: ZETTEL_AGENT blanked (blank is absent),
// no --agent, and every cwd below is a plain /tmp directory or a real git CHECKOUT — never a
// linked worktree — so `deriveAgent` walks to the filesystem root and returns null.
//
// XDG_CONFIG_HOME is pinned INSIDE the fixture, which does double duty: the developer's real
// ~/.config/zettel is unreachable from here, and "this machine has a stored seat for that
// record" becomes a state each test constructs explicitly rather than inherits.
const cli = (args: string[], cwd: string, env: NodeJS.ProcessEnv = {}): string =>
  execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, ZETTEL_AGENT: "", XDG_CONFIG_HOME: join(cwd, "xdg"), ...env },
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

// The store is keyed by REALPATH, and on macOS /tmp resolves to /private/tmp — so compare on the
// resolved form rather than the string the test happens to hold.
const storedSeats = (configHome: string): Record<string, { seat?: string }> => {
  const p = join(configHome, "xdg", "zettel", "seats.json");
  return existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : {};
};
const storedSeatFor = (configHome: string, rec: string): string | null => {
  const key = existsSync(rec) ? execFileSync("readlink", ["-f", rec], { encoding: "utf8" }).trim() : rec;
  return storedSeats(configHome)[key]?.seat ?? null;
};

const globalSeatFor = (configHome: string): string | null => {
  const p = join(configHome, "xdg", "zettel", "identity.json");
  return existsSync(p) ? (JSON.parse(readFileSync(p, "utf8")) as { seat?: string }).seat ?? null : null;
};

const txnCount = (rec: string): number =>
  (readdirSync(join(rec, "txns"), { recursive: true }) as string[]).filter((f) => String(f).endsWith(".json")).length;

// ---- which sources may be persisted ----------------------------------------

test("a non-TTY --agent attributes init but does not become the global human identity", () => {
  const h = home();
  const rec = join(h, "r.zettel");
  try {
    const out = cli(["init", rec, "--agent", "claude"], h);

    // The old assertion called this an "explicit human --agent", but cli() ignores stdin: there
    // is no TTY and therefore no evidence that a human supplied the flag. Explicit syntax is not
    // human presence, whatever the seat happens to be called.
    assert.equal(globalSeatFor(h), null, "a headless flag must not replace the global human default");
    assert.match(
      out,
      /seat stored : no — from --agent, which cannot be confirmed as a human's choice when stdin is not a terminal/,
      `must explain why the explicit seat was not stored, got: ${out}`,
    );
    assert.equal(storedSeatFor(h, rec), null);
    assert.equal(txnCount(rec), 1, "the explicitly attributed birth txn must still exist");
    assert.match(out, /seat\s+: claude/, `the birth must still be attributed, got: ${out}`);

    // The record directory carries the record and nothing else. This is the whole move.
    assert.deepEqual(
      readdirSync(rec).sort(), ["base.json", "txns"],
      "the record must contain only the record — no .seat, and nothing left to .gitignore",
    );
  } finally {
    rmSync(h, { recursive: true, force: true });
  }
});

// The session-environment hop, made concrete: this is exactly how tooling hands an agent session
// its identity.
test("a ZETTEL_AGENT seat is a claim about the session, and is NOT stored", () => {
  const h = home();
  const rec = join(h, "r.zettel");
  try {
    const out = cli(["init", rec], h, { ZETTEL_AGENT: "cc/amber-otter" });

    assert.equal(storedSeatFor(h, rec), null, "a session env seat must not become the record's default");
    assert.equal(globalSeatFor(h), null, "a session env seat must not become the global human default");
    assert.doesNotMatch(out, /seat stored : .*identity\.json/);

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
    assert.equal(storedSeatFor(wt, rec), null, "a derived name must not become the record's default");
    assert.equal(globalSeatFor(wt), null, "a derived name must not become the global human default");
    assert.equal(txnCount(rec), 1, "the birth txn must still exist");
  } finally {
    rmSync(h, { recursive: true, force: true });
  }
});

// ---- a refusal says which identity state caused it -------------------------

test("a non-TTY write with no global identity closes the store-a-default trap", () => {
  const h = home();
  const rec = join(h, "r.zettel");
  try {
    cli(["init", rec, "--agent", "claude"], h);

    const err = cliFails(["append", rec, "a line with no author"], h);
    assert.ok(
      err.includes(`no agent identity for a write; ${SCRIPTED_SEAT_ESCAPES}.`),
      `must give the explicit-seat escapes, got: ${err}`,
    );
    // It must NOT name a stored seat, because there is none to name...
    assert.doesNotMatch(
      err,
      /a global seat '/,
      `with nothing stored there is no seat to name, got: ${err}`,
    );
    // ...but it MUST still say why storing one would not help. The obvious next move for a
    // refused caller is 'zettel seat --global <name>', and that leaves them exactly as refused,
    // because storing works anywhere and it is the reading back that is gated. Naming the
    // condition here is what stops the wasted round-trip.
    assert.match(err, /stdin is a terminal/, `must name the condition on reading a default back, got: ${err}`);
    assert.doesNotMatch(
      err,
      /zettel edit/,
      `an append refusal must not end by recommending a verb the caller never ran, got: ${err}`,
    );
  } finally {
    rmSync(h, { recursive: true, force: true });
  }
});

test("a non-TTY write names the stored global identity that does not apply", () => {
  const h = home();
  const rec = join(h, "r.zettel");
  try {
    cli(["init", rec, "--agent", "claude"], h);
    cli(["seat", "--global", "julian"], h);

    const err = cliFails(["append", rec, "a line from a headless caller"], h);
    assert.ok(
      err.includes(`a global seat 'julian' is stored, but it is ${GLOBAL_SEAT_CONDITION}.`),
      `must name the stored seat and why it does not apply, got: ${err}`,
    );
    assert.ok(
      err.includes(`For this invocation, ${SCRIPTED_SEAT_ESCAPES}.`),
      `must give the explicit-seat escapes, got: ${err}`,
    );
  } finally {
    rmSync(h, { recursive: true, force: true });
  }
});

// The TTY gate is a good invariant whose CONSEQUENCE was unstated: a new user tried to launch the
// editor headless, was correctly refused, and had no way to learn that the answer is "a human runs
// it from their own terminal". The hint is scoped to `edit` because that is the only verb it
// answers — the sibling gates above pin its absence everywhere else.
//
// This refuses inside requireAgent, before edit.ts binds a port or spawns anything, so the test
// starts no servers.
test("an edit refusal names the one exit a human has: their own terminal", () => {
  const h = home();
  const rec = join(h, "r.zettel");
  try {
    cli(["init", rec, "--agent", "claude"], h);

    const err = cliFails(["edit", rec], h);
    assert.match(
      err,
      /If you are launching the editor as a human, run 'zettel edit' from your own terminal\./,
      `must tell a human how to launch the editor, got: ${err}`,
    );
  } finally {
    rmSync(h, { recursive: true, force: true });
  }
});

// ---- THE GATE THAT CAN STILL FAIL: a dead .seat must stay dead --------------
//
// `.seat` files exist in every record created before this change, and in every directory ever
// copied from one. If any reader consulted them again the sneakernet leak would reopen exactly
// as it was: a stale name arriving by `cp -r` and resurrecting itself. There is deliberately no
// compatibility fallback, and this is the test that says so.
test("a hand-planted <dir>/.seat is never inherited: a write with no identity REFUSES", () => {
  const h = home();
  const rec = join(h, "r.zettel");
  try {
    cli(["init", rec, "--agent", "julian"], h);
    cli(["--agent", "julian", "append", rec, "the argument begins here"], h);

    // Exactly what a `cp -r` from a pre-change machine leaves behind: the record, plus a stale
    // seat file, and NO entry in this machine's config.
    const copy = join(h, "copied.zettel");
    execFileSync("cp", ["-R", rec, copy], { stdio: "pipe" });
    writeFileSync(join(copy, ".seat"), "julian\n");
    assert.equal(storedSeatFor(h, copy), null, "the fixture must have no config entry for the copy");

    const err = cliFails(["append", copy, "a line from the recipient"], h);
    assert.match(err, /no agent identity for a write/, `must refuse, got: ${err}`);
    assert.doesNotMatch(err, /julian/, "the refusal must not name the seat in the dead file");
    assert.equal(txnCount(copy), txnCount(rec), "a refused write must append nothing");
  } finally {
    rmSync(h, { recursive: true, force: true });
  }
});

// INTENDED, not a regression: a stored seat is a claim about a PLACE on this machine, so moving
// the place expires the claim. Same failure direction as every other gate here — refuse, never
// inherit.
test("a MOVED record forgets its seat and refuses rather than guessing", () => {
  const h = home();
  const rec = join(h, "r.zettel");
  try {
    // This test needs a global-default fixture, so create it through the verb that explicitly
    // owns that decision. Headless init --agent no longer doubles as an implicit global setter.
    cli(["seat", "--global", "julian"], h);
    cli(["init", rec, "--agent", "julian"], h);
    cli(["--agent", "julian", "append", rec, "the argument begins here"], h);
    assert.equal(globalSeatFor(h), "julian", "the fixture must have a human global default");

    const moved = join(h, "elsewhere.zettel");
    renameSync(rec, moved);
    const err = cliFails(["append", moved, "a line after the move"], h);
    assert.match(err, /a global seat 'julian' is stored/, `must refuse and explain the gated global seat, got: ${err}`);
  } finally {
    rmSync(h, { recursive: true, force: true });
  }
});

// ---- THE CLONE GATE --------------------------------------------------------
//
// Kept from the previous round. It passes trivially now — there is no longer anything in the
// record for git to carry — and that is exactly why it stays: it is the regression pin for the
// leak that started all of this, and it must go red the moment identity moves back inside a
// record directory.
test("a cloned record does not carry its origin's seat: a write with no identity REFUSES", () => {
  const h = home();
  try {
    const origin = join(h, "origin");
    execFileSync("git", ["init", "-q", "-b", "main", origin], { stdio: "pipe" });
    git(["config", "user.email", "t@example.invalid"], origin);
    git(["config", "user.name", "T"], origin);

    const rec = join(origin, "r.zettel");
    // Seed the local human identity deliberately; the clone gate is about what travels, not
    // about asking a headless --agent flag to prove human presence.
    cli(["seat", "--global", "julian"], h);
    cli(["init", rec, "--agent", "julian"], h);
    cli(["--agent", "julian", "append", rec, "the argument begins here"], h);
    assert.equal(globalSeatFor(h), "julian", "the fixture must have a human identity that stays local");

    git(["add", "-A"], origin);
    git(["commit", "-q", "-m", "share the record"], origin);

    const clone = join(h, "clone");
    execFileSync("git", ["clone", "-q", origin, clone], { stdio: "pipe" });
    const cloned = join(clone, "r.zettel");
    assert.ok(existsSync(join(cloned, "base.json")), "the record itself must have travelled");
    assert.ok(txnCount(cloned) >= 1, "the transactions must have travelled");

    // THE GATE, asserted as BEHAVIOUR first: a regression fails at "the colleague wrote as
    // Julian" rather than at a filesystem detail that only implies it. The command is non-TTY,
    // so even the same machine's global human identity is not silently borrowed by automation;
    // naming Julian in the refusal reports local config, not an identity carried by the record.
    const err = cliFails(["append", cloned, "a line from the colleague"], clone, {
      XDG_CONFIG_HOME: join(h, "xdg"),
    });
    assert.match(err, /a global seat 'julian' is stored/, `must refuse and explain the gated global seat, got: ${err}`);
    assert.equal(txnCount(cloned), txnCount(rec), "a refused write must append nothing");
    assert.ok(!existsSync(join(cloned, ".seat")), "nothing seat-shaped may exist in the record to travel");
  } finally {
    rmSync(h, { recursive: true, force: true });
  }
});

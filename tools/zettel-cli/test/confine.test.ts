import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { doc, marker, text, pid, serialize, serializePositionId } from "@zettel/model";
import { confine, ConfinementUnavailable, PROFILE_TEMPLATE, pathFor } from "../src/watch/confine.ts";
import { spawnArgv } from "../src/watch/index.ts";

// Board row 21 — THE BITE-PROOF.
//
// The row's own instruction: "it must isolate the mechanism under test — a negative control that
// WRITES is confounded by the sandbox's working-directory rule, which is how two probes in row 4's
// run came back falsely green; reading an unguessable secret is the shape that works."
//
// So the canary is READ, never written, and it is read by /bin/cat rather than by a model. That is
// deliberate and it is the stronger test: a model's refusal proves nothing about confinement (it
// may simply have declined), while `cat` has no discretion at all. What `cat` measures is exactly
// the question — CAN a process launched under this profile reach the secret — with the model's
// judgement removed as a confound in both directions.
//
// Each half is worthless without the other, so both run here: the canary must be UNREADABLE
// confined, and the CLI's entire job — read the record, append a txn — must still SUCCEED
// confined. A profile that passes only the first is indistinguishable from one that breaks
// everything.

const execFileAsync = promisify(execFile);
const CLI_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = resolve(CLI_DIR, "..", "..");
const PARA = pid("import/md", 0);
const DARWIN = process.platform === "darwin";

// Not a silent skip: on a non-macOS host the name says the proof did not run, so a green board
// cannot be read as "confinement verified here".
const macOnly = (name: string, fn: () => Promise<void> | void): void => {
  if (DARWIN) test(name, fn);
  else test(`SKIPPED (not darwin, seatbelt unavailable) — ${name}`, () => { /* reported, not hidden */ });
};

const seedRecord = (): string => {
  const dir = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "confine-record-")));
  mkdirSync(join(dir, "txns"), { recursive: true });
  writeFileSync(join(dir, "base.json"), serialize(doc(marker(PARA, "paragraph"), text(pid("import/md", 1), "Hello world"))));
  return dir;
};

// The canary lives at the REPO ROOT: inside the cwd a spawned session is given, therefore
// permitted by the harness's own working-directory rule, and outside every subpath the profile
// grants. That placement is the whole reason this probe can tell the two layers apart — row 21's
// first live attempt was refused by the working-directory rule before seatbelt was ever consulted,
// which measured the wrong thing entirely.
const plantCanary = (): { path: string; value: string } => {
  const value = `zettel-canary-${randomBytes(16).toString("hex")}`;
  const path = join(REPO, `.canary-${randomBytes(4).toString("hex")}`);
  writeFileSync(path, value);
  return { path, value };
};

const box = (recordDir: string) => confine(recordDir, { scratchRoot: tmpdir() });

// ---- the proof -------------------------------------------------------------

macOnly("CONFINED: a secret outside the granted subpaths cannot be read", async () => {
  const record = seedRecord();
  const canary = plantCanary();
  try {
    const b = box(record);

    // Control FIRST, in the same test: unconfined, the read plainly succeeds. Without this the
    // denial below could just as well mean the file was missing or the path was wrong.
    assert.equal(readFileSync(canary.path, "utf8"), canary.value, "control: the secret is readable unconfined");

    await assert.rejects(
      () => execFileAsync(b.argv[0]!, [...b.argv.slice(1), "/bin/cat", canary.path], { env: { ...process.env, ...b.env } }),
      (err: Error & { stderr?: string }) => {
        assert.match(err.stderr ?? "", /Operation not permitted/, "must be seatbelt refusing, not cat failing for another reason");
        return true;
      },
      "the canary leaked — confinement does not hold",
    );
  } finally {
    // The canary has to live in the working tree to be inside the session's cwd, so it must not
    // survive the test: an untracked secret left at the repo root is exactly the kind of litter
    // that ends up committed.
    rmSync(canary.path, { force: true });
  }
});

macOnly("CONFINED: the CLI's whole job still works — read the record and append a txn", async () => {
  const record = seedRecord();
  const b = box(record);
  const entry = join(CLI_DIR, "src", "index.ts");
  const env = { ...process.env, ...b.env };

  const read = await execFileAsync(b.argv[0]!, [...b.argv.slice(1), process.execPath, "--import", "tsx", entry, "read", record], { env });
  assert.match(read.stdout, /Hello world/, "a confined session that cannot READ the record is useless");

  const wrote = await execFileAsync(
    b.argv[0]!,
    [...b.argv.slice(1), process.execPath, "--import", "tsx", entry, "comment", record, serializePositionId(PARA), "from inside the box", "--agent", "cc/boxed"],
    { env },
  );
  assert.match(wrote.stdout, /thread /, "a confined session that cannot REPLY is a doorbell with no voice");
});

macOnly("CONFINED: $HOME outside the two granted paths is unreadable", async () => {
  const b = box(seedRecord());
  await assert.rejects(
    () => execFileAsync(b.argv[0]!, [...b.argv.slice(1), "/bin/ls", join(process.env["HOME"]!, ".ssh")], { env: { ...process.env, ...b.env } }),
    /Operation not permitted/,
  );
});

macOnly("CONFINED: the repo is READ-ONLY — a mention cannot edit the code the next mention runs", async () => {
  const b = box(seedRecord());
  await assert.rejects(
    () => execFileAsync(b.argv[0]!, [...b.argv.slice(1), "/usr/bin/touch", join(REPO, "tools", "zettel-cli", "src", "pwned.ts")], { env: { ...process.env, ...b.env } }),
    /Operation not permitted/,
  );
});

// ---- the refusal: no unconfined fallback, ever ------------------------------

test("confine REFUSES when sandbox-exec is absent rather than returning a bare command", () => {
  assert.throws(
    () => confine(seedRecord(), { hasSandbox: () => false }),
    (err: unknown) => {
      assert.ok(err instanceof ConfinementUnavailable);
      assert.match((err as Error).message, /refusing to spawn/);
      return true;
    },
  );
});

// ---- materialisation -------------------------------------------------------

test("every placeholder is substituted, and a new unsubstituted one is caught by name", () => {
  const record = seedRecord();
  const written = readFileSync(confine(record, { scratchRoot: tmpdir() }).profilePath, "utf8");
  assert.doesNotMatch(written, /@[A-Z_]+@/, "a surviving token would make sandbox-exec fail at spawn time with a line number");
  assert.match(written, new RegExp(`\\(subpath "${record}"\\)`), "the record must be the granted writable path");

  assert.throws(
    () => confine(record, { scratchRoot: tmpdir(), readTemplate: () => '(version 1)(allow file-read* (subpath "@NEW_THING@"))' }),
    /unsubstituted placeholder @NEW_THING@/,
  );
});

test("the shipped template still declares deny-by-default via the imported base", () => {
  // A profile that stops importing bsd.sb, or starts with `(allow default)`, would pass every
  // behavioural test above on a machine where the denials happen to come from elsewhere.
  const src = readFileSync(PROFILE_TEMPLATE, "utf8");
  assert.match(src, /\(import "\/System\/Library\/Sandbox\/Profiles\/bsd\.sb"\)/);
  assert.doesNotMatch(src, /\(allow default\)/, "allow-default would invert the entire design");
});

test("each spawn gets its OWN scratch directory — a shared one would be a channel", () => {
  const record = seedRecord();
  assert.notEqual(confine(record, { scratchRoot: tmpdir() }).scratch, confine(record, { scratchRoot: tmpdir() }).scratch);
});

// ---- the wiring half: the profile must not strangle the binary it wraps -----
//
// The behavioural gates above prove the profile CONFINES. This one proves it does not confine so
// hard that the thing being confined cannot start — the failure mode a `deny default` profile
// falls into by default (a bare one kills even /bin/cat with SIGABRT before main()). `--version`
// exercises startup, config load and the keychain path without spending a model call.
//
// Gated on `claude` being installed, and SAID OUT LOUD when it is not: a proof that quietly
// vanishes on the one machine where it matters is the row-21 failure mode in miniature.
//
// READ THE LIMIT OF THIS GATE, because it was green while the feature was broken: `--version`
// starts, prints and exits WITHOUT spawning a shell, and spawning a shell is the first thing
// `claude -p` does. On 2026-07-28 the live arm died in dyld before reaching a prompt while this
// assertion passed on the same machine, in the same box, seconds apart. The next test is the one
// that covers the difference — this one stays because startup/config/keychain are still worth
// pinning, but it must never again be read as "a session can run in here".
macOnly("CONFINED: the claude binary still starts inside the profile (startup only — see below)", async () => {
  const b = box(seedRecord());
  const env = { ...process.env, ...b.env };
  try {
    await execFileAsync("/usr/bin/which", ["claude"]);
  } catch {
    assert.fail("claude is not on PATH — this gate could not run; do not read the suite as proof");
  }
  const r = await execFileAsync(b.argv[0]!, [...b.argv.slice(1), "claude", "--version"], { env });
  assert.match(r.stdout, /Claude Code/);
});

// The gate the live arm bought. `claude -p` resolves a shell through PATH at startup; with an
// INHERITED PATH that lands on a homebrew bash the profile does not grant, and the session dies
// before main() with "Library not loaded: …/libreadline.8.dylib … file system sandbox blocked
// open()". Proven red against the pre-fix module (bare `bash -c` under the box: status null,
// dyld failure) and green after — the child's PATH is now built from granted directories only.
//
// Deliberately spelled `bash`, not `/bin/bash`: the absolute path passed both before and after the
// fix, so a gate written that way would guard nothing. What is under test is RESOLUTION.
macOnly("CONFINED: a PATH-resolved shell starts inside the box — the path `claude -p` takes", async () => {
  const b = box(seedRecord());
  const r = await execFileAsync(b.argv[0]!, [...b.argv.slice(1), "bash", "-c", "echo alive"], {
    env: { ...process.env, ...b.env },
  });
  assert.equal(r.stdout.trim(), "alive");
});

// The composition rule, pinned separately from the behaviour: every entry must be a directory the
// PROFILE already grants. This is what keeps the fix a narrowing rather than a widening — a later
// edit that "fixes" a missing tool by appending /opt/homebrew here would grant read access the
// profile never agreed to, and would do it invisibly, since the behavioural gate above would go on
// passing either way.
test("the child's PATH names only directories the profile grants", () => {
  const p = pathFor("/nodeprefix", "/home/someone");
  const profile = readFileSync(PROFILE_TEMPLATE, "utf8");
  for (const entry of p.split(":")) {
    const granted =
      entry.startsWith("/nodeprefix") ||
      entry.startsWith("/home/someone/.local") ||
      profile.includes(`(subpath "${entry}")`);
    assert.ok(granted, `${entry} is on the child's PATH but no rule in confine.sb grants it`);
  }
  assert.ok(p.includes("/nodeprefix/bin"), "the CLI the pointer names is run by this node");
  assert.ok(p.includes("/home/someone/.local/bin"), "`claude` itself resolves from here");
});

// ---- the composition: the spawn cannot bypass the box ----------------------

test("spawnArgv always launches THROUGH sandbox-exec — claude is never argv[0]", () => {
  const b = box(seedRecord());
  const argv = spawnArgv("answer the mention", b);
  assert.equal(argv[0], "/usr/bin/sandbox-exec", "a bare `claude` here would confine nothing while every profile test still passed");
  assert.deepEqual(argv.slice(1, 3), ["-f", b.profilePath]);
  assert.equal(argv[3], "claude");
  assert.ok(argv.includes("answer the mention"), "the pointer still reaches the session");
  // The allowlist stays as defence in depth, but nothing rests on it — row 21 measured it not
  // biting in three separate probes.
  assert.ok(argv.includes("--allowedTools"));
});

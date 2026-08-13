import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { stalenessWarning, versionLine } from "../src/version.ts";

// Task-board row 42. The installed CLI predated `main`, `package.json` said 0.1.0 in both
// places, and `zettel --version` did not exist — so the one question that would have caught it
// was answered with the front page and exit 0.

const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(CLI_DIR, "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));

const cli = (args: string[], cwd: string = CLI_DIR) =>
  spawnSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args], { cwd, encoding: "utf8" });

/**
 * A throwaway git repo with a `tools/` path, so commits can be made to land in scope.
 *
 * It carries Zettel's own identity marker by default, because every staleness claim below is
 * about a ZETTEL SOURCE CHECKOUT being behind — that is the only place the warning is addressed
 * to anyone (row 54). Pass `zettelSource: false` for a checkout that merely holds a record.
 */
const repo = (label: string, { zettelSource = true }: { zettelSource?: boolean } = {}): { dir: string; git: (args: string[]) => string; commit: (file: string, body: string) => string } => {
  const dir = mkdtempSync(join(tmpdir(), `zettel-version-${label}-`));
  const git = (args: string[]): string =>
    execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  git(["init", "-q", "-b", "main"]);
  git(["config", "user.email", "test@example.com"]);
  git(["config", "user.name", "test"]);
  if (zettelSource) {
    // COMMITTED, not just written: an untracked file would make every tree dirty and quietly
    // rewrite what the dirty-build gates below are measuring.
    mkdirSync(join(dir, "tools", "zettel-cli"), { recursive: true });
    writeFileSync(join(dir, "tools", "zettel-cli", "package.json"), JSON.stringify({ name: "zettel" }));
    git(["add", "tools/zettel-cli/package.json"]);
    git(["commit", "-q", "-m", "identity"]);
  }
  const commit = (file: string, body: string): string => {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), body);
    git(["add", file]);
    git(["commit", "-q", "-m", `add ${file}`]);
    return git(["rev-parse", "--short", "HEAD"]);
  };
  return { dir, git, commit };
};

test("--version answers with a build, and is NOT the front page", () => {
  const result = cli(["--version"]);
  assert.equal(result.status, 0, result.stderr);
  // The exact defect: this used to print the QUICK START screen and exit 0.
  assert.doesNotMatch(result.stdout, /QUICK START/, "--version must not fall through to the front page");
  assert.match(result.stdout.trim(), /^zettel \d+\.\d+\.\d+ \(.+\)$/, result.stdout);
});

test("-v is the same question", () => {
  assert.equal(cli(["-v"]).stdout, cli(["--version"]).stdout);
});

test("versionLine names `source` when there is no build to name", () => {
  // Running from source, so this is the honest answer rather than a fallback.
  assert.match(versionLine(), /\(source\)$/);
});

test("source mode warns about nothing — there is no build to be stale", () => {
  assert.equal(stalenessWarning(CLI_DIR), null);
});

test("a real verb prints no staleness line on stdout, ever", () => {
  // STDERR is the only acceptable channel: `remove` echoes removed bytes on stdout and the
  // payload owns EOF, so a warning there would turn an exact echo into a near-copy.
  const record = join(mkdtempSync(join(tmpdir(), "zettel-version-record-")), "r.zettel");
  const env = { ...process.env, ZETTEL_AGENT: "agent/version-test" };
  const init = spawnSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "init", record], { env, encoding: "utf8" });
  assert.equal(init.status, 0, init.stderr);
  const read = spawnSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "read", record], { env, encoding: "utf8" });
  assert.equal(read.status, 0, read.stderr);
  assert.doesNotMatch(read.stdout, /^zettel: /m, "no diagnostic may reach stdout");
});

test("outside any checkout there is nothing to be behind", () => {
  const nowhere = mkdtempSync(join(tmpdir(), "zettel-version-nowhere-"));
  assert.equal(stalenessWarning(nowhere, "abc1234"), null);
});

test("a checkout that is not Zettel's own source says nothing, however unfamiliar the build", () => {
  // Row 54, from the Terradon field report. A consumer repository that merely HOLDS a record —
  // the intended use — printed "this binary was built from commit fd3eff9, which this checkout
  // does not contain … Reinstall before trusting --help or verifying a fix" on every single
  // command. Row 42 built that warning for a real hazard: an agent reading help older than the
  // fix it is verifying. That hazard exists only where the checkout is the one that BUILDS the
  // binary. Everywhere else the warning teaches people to distrust a correct install, which is
  // how a loud signal becomes noise and then gets ignored in the one place it was addressed to.
  const r = repo("consumer", { zettelSource: false });
  r.commit("docs/thesis.zettel/base.json", "{}");
  assert.equal(stalenessWarning(r.dir, "0000000"), null);
});

test("a build from a commit this checkout has never seen is named as unrelated, not as behind", () => {
  const r = repo("unknown");
  r.commit("tools/a.ts", "one");
  const warning = stalenessWarning(r.dir, "0000000");
  assert.ok(warning, "an unknown stamp must say something");
  assert.match(warning, /does not contain/);
  assert.doesNotMatch(warning, /behind/, "unrelated is not the same claim as behind");
});

test("a build level with the checkout says nothing at all", () => {
  const r = repo("level");
  const head = r.commit("tools/a.ts", "one");
  assert.equal(stalenessWarning(r.dir, head), null);
});

test("commits touching tools/ or packages/ count as behind; commits elsewhere do not", () => {
  const r = repo("scope");
  const base = r.commit("tools/a.ts", "one");

  // A commit that cannot change what the binary does must not nag.
  r.commit("docs/note.md", "just prose");
  assert.equal(stalenessWarning(r.dir, base), null, "a docs-only commit must not read as behind");

  // A commit that can.
  r.commit("tools/b.ts", "two");
  const one = stalenessWarning(r.dir, base);
  assert.ok(one);
  assert.match(one, /1 commit behind/);

  r.commit("packages/c.ts", "three");
  const two = stalenessWarning(r.dir, base);
  assert.ok(two);
  assert.match(two, /2 commits behind/, "packages/ counts too, and the plural is right");
});

test("a dirty build says so even when it is level with the checkout", () => {
  // Its sha names a commit whose contents are not what was actually built.
  const r = repo("dirty");
  const head = r.commit("tools/a.ts", "one");
  const warning = stalenessWarning(r.dir, `${head}-dirty`);
  assert.ok(warning);
  assert.match(warning, /DIRTY/);
});

test("a tree dirty with only records is NOT a dirty build", async () => {
  // AGENTS.md: a tree dirty with only *.zettel transaction files is normal and never a signal.
  // The first version of buildSha asked git repo-wide, so in this repository every build was
  // stamped dirty and the warning fired on every invocation — a warning that always fires is
  // one nobody reads, which is the failure this whole change exists to prevent.
  // build.mjs is plain JS with no declarations — the import is deliberate, the cast is the price.
  const { buildSha } = await import("../build.mjs") as { buildSha: (cwd?: string) => string };
  const r = repo("record-dirt");
  const clean = r.commit("tools/a.ts", "one");
  assert.equal(buildSha(r.dir), clean, "a clean source tree stamps a bare sha");

  mkdirSync(join(r.dir, "docs/x.zettel/txns"), { recursive: true });
  writeFileSync(join(r.dir, "docs/x.zettel/txns/seat.0-1.json"), "{}");
  assert.equal(buildSha(r.dir), clean, "untracked records must not stamp -dirty");

  writeFileSync(join(r.dir, "tools/a.ts"), "changed");
  assert.equal(buildSha(r.dir), `${clean}-dirty`, "a changed source file must stamp -dirty");
});

  // The whole point of a hand-written version is that it says something a derived sha cannot:
  // what changed, and whether it breaks you. That only holds while the two agree — a bump with
  // no entry documents nothing, and an entry with no bump ships under the previous version's
  // name. Neither is caught by anything else, because both leave a green suite.
const readChangelog = (): string =>
    readFileSync(join(CLI_DIR, "CHANGELOG.md"), "utf8");
const manifestVersion = (): string =>
    (JSON.parse(readFileSync(join(CLI_DIR, "package.json"), "utf8")) as { version: string }).version;

const topEntry = (): { version: string; body: string } => {
    const m = /^## (\d+\.\d+\.\d+)[^\n]*\n([\s\S]*?)(?=^## |\Z)/m.exec(readChangelog());
    assert.ok(m, "CHANGELOG.md has no `## <semver>` entry");
    return { version: m[1]!, body: m[2]! };
  };

test("the newest changelog entry is the version being shipped", () => {
    assert.equal(topEntry().version, manifestVersion());
  });

test("that entry actually says something", () => {
    // A bump with an empty section is a bump nobody can act on.
    const bullets = topEntry().body.split("\n").filter((l) => l.trimStart().startsWith("- "));
    assert.ok(bullets.length > 0, "the newest entry has no bullets");
  });

test("--version reports the same version the manifest declares", () => {
    const printed = cli(["--version"]).stdout.trim();
    assert.match(printed, new RegExp(`^zettel ${manifestVersion().replace(/\./g, "\\.")} \\(`), printed);
  });

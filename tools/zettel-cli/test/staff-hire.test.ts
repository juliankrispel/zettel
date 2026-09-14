// THE COMPOSED ENTRY MUST PARSE. Every assertion here that matters is a ROUND TRIP — compose,
// write, read back through `readRunnersChecked` — because that checker is the only reader the
// file ever has, and it refuses a whole entry for any one bad field without saying which. A
// per-field test would pass while the entry this door writes is unusable.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readRunnersChecked, runnersPath } from "../src/runners-config.ts";
import {
  ALLOWED_TOOLS, DEFAULT_TIMEOUT_MS, MCP_CONFIG_NAME, RUNNERS, composeEntry, detectRunners,
  accountNamed, discoverAccounts, findRunner, mcpConfigFor, runnerFacts, searchDirs, seatFor,
} from "../src/staff-hire.ts";

const HELD = "/Users/someone/.local/share/zettel/held";
const BIN = "/Users/someone/.local/bin/claude";

const composed = (over: Partial<Parameters<typeof composeEntry>[0]> = {}) => {
  const result = composeEntry({ seat: "archivist/claude", binary: BIN, heldRoot: HELD, configDir: "/cfg", ...over });
  assert.equal(result.kind, "ok", result.kind === "refused" ? result.reason : "");
  return result.kind === "ok" ? result.entry : null!;
};

/** Write the entry where the checker looks, and read it back the way the host does. */
const roundTrip = (entry: unknown) => {
  const dir = mkdtempSync(join(tmpdir(), "staff-hire-"));
  writeFileSync(runnersPath({ configDir: dir }), JSON.stringify([entry]));
  return readRunnersChecked({ configDir: dir });
};

test("the composed entry survives the only reader it has", () => {
  const read = roundTrip(composed());
  assert.equal(read.kind, "ok", read.kind === "unreadable" ? read.reason : "");
  assert.equal(read.kind === "ok" ? read.entries.length : 0, 1);
  assert.deepEqual(read.kind === "ok" ? read.entries[0] : null, composed());
});

test("seatFor derives <name>/<runner> through the one seat grammar", () => {
  assert.equal(seatFor("Archivist", "claude"), "archivist/claude");
  assert.equal(seatFor("The Archivist", "claude"), "the-archivist/claude");
  assert.equal(seatFor("../../evil", "claude"), "evil/claude");
  assert.equal(seatFor("  ", "claude"), null, "a name with nothing mintable in it must refuse, not invent");
  // A bare seat would sort above every namespaced one, which under this repo's liveness ordering
  // decides who may repair whose text. Never derivable from a name.
  assert.equal(seatFor("claude", "claude"), "claude/claude");
  // A slash the person typed is not a namespace they chose: the runner keeps the last segment.
  assert.equal(seatFor("a/b", "claude"), "a-b/claude");
  for (const name of ["Archivist", "The Archivist", "../../evil", "a/b", "claude"]) {
    const seat = seatFor(name, "claude");
    assert.ok(seat !== null && seat.endsWith("/claude"), `${name} -> ${seat} must end in its runner`);
  }
});

// THE VARIADIC TRAP, GATED. `--allowedTools` swallows following bare arguments; a `{prompt}`
// placed directly after the tool list becomes a fourteenth tool name and the runner starts with
// no prompt at all. This asserts the separation rather than the comment.
test("{prompt} is last and never adjacent to the variadic tool list", () => {
  for (const argv of [composed().argv, composed().resumeArgv!]) {
    assert.equal(argv.at(-1), "{prompt}", `argv must end with the prompt: ${argv.join(" ")}`);
    const afterTools = argv[argv.indexOf("--allowedTools") + 1 + ALLOWED_TOOLS.length];
    assert.equal(afterTools, "--output-format",
      "a flag must follow the tool list, or --allowedTools eats what comes next");
  }
});

test("the entry names the tools it permits, verbatim and in order", () => {
  const argv = composed().argv;
  const from = argv.indexOf("--allowedTools") + 1;
  assert.deepEqual(argv.slice(from, from + ALLOWED_TOOLS.length), ALLOWED_TOOLS);
  assert.ok(!ALLOWED_TOOLS.includes("Bash"), "a staff changes records through the door, never by shelling out");
  assert.ok(!ALLOWED_TOOLS.some((t) => t === "Write" || t === "Edit"),
    "a staff has no direct writer: the append-only covenant lives behind the MCP door");
});

test("resume carries the session token and the plain argv must not", () => {
  assert.ok(composed().resumeArgv!.includes("{session}"));
  assert.ok(!composed().argv.includes("--resume"), "readRunnersChecked refuses a plain argv that can resume");
});

test("the runner is pointed at the MCP config beside runners.json", () => {
  const argv = composed({ configDir: "/some/config" }).argv;
  assert.equal(argv[argv.indexOf("--mcp-config") + 1], join("/some/config", MCP_CONFIG_NAME));
  assert.ok(argv.includes("--strict-mcp-config"), "without this the runner would inherit the user's own servers");
});

test("the held root is the only directory opened, and the only repository declared", () => {
  const entry = composed();
  assert.ok(entry.argv.includes(`--add-dir=${HELD}`));
  assert.deepEqual(entry.machine, { repos: [HELD], egress: "none" });
});

test("defaults: five minutes a turn, thirty minutes of resume", () => {
  assert.equal(composed().timeoutMs, DEFAULT_TIMEOUT_MS);
  assert.equal(composed().resumeWithinMs, 30 * 60_000);
});

test("a relative runner path is refused rather than written", () => {
  const result = composeEntry({ seat: "a/claude", binary: "claude", heldRoot: HELD, configDir: "/cfg" });
  assert.equal(result.kind, "refused");
  assert.match(result.kind === "refused" ? result.reason : "", /absolute/);
});

test("the MCP config names the door it was given, verbatim", () => {
  const door = "http://127.0.0.1:9388/.well-known/zettel/mcp";
  assert.deepEqual(JSON.parse(mcpConfigFor(door)), { mcpServers: { zettel: { type: "http", url: door } } });
  assert.match(mcpConfigFor(door), /\n$/, "a config file ends in a newline");
});

// Codex is real on this machine and hosted a different way. The door must say so by name rather
// than write a plausible argv that could never carry a prompt.
test("a runner this door cannot configure says so, and offers no entry", () => {
  const codex = runnerFacts("codex");
  assert.equal(codex.hireable, false);
  assert.match(codex.instead ?? "", /zettel attend/);
  assert.equal(RUNNERS.filter((r) => r.hireable).length, 1, "only Claude Code has a proven runner template");
});

// ---- detection --------------------------------------------------------------------------

test("a runner is found in the search path, as an absolute path", () => {
  const dir = mkdtempSync(join(tmpdir(), "staff-bin-"));
  writeFileSync(join(dir, "claude"), "#!/bin/sh\n", { mode: 0o755 });
  assert.deepEqual(findRunner(runnerFacts("claude"), [dir]), { kind: "found", binary: join(dir, "claude") });
});

test("a runner that is not there says not-installed rather than guessing a path", () => {
  assert.deepEqual(findRunner(runnerFacts("claude"), []), { kind: "not-installed" });
});

test("a file of the right name that cannot be executed is not a runner", () => {
  const dir = mkdtempSync(join(tmpdir(), "staff-bin-"));
  writeFileSync(join(dir, "claude"), "not executable", { mode: 0o644 });
  assert.deepEqual(findRunner(runnerFacts("claude"), [dir]), { kind: "not-installed" });
});

test("the earlier directory wins, so PATH beats the fallbacks", () => {
  const first = mkdtempSync(join(tmpdir(), "staff-bin-a-"));
  const second = mkdtempSync(join(tmpdir(), "staff-bin-b-"));
  for (const dir of [first, second]) writeFileSync(join(dir, "claude"), "#!/bin/sh\n", { mode: 0o755 });
  assert.deepEqual(findRunner(runnerFacts("claude"), [first, second]),
    { kind: "found", binary: join(first, "claude") });
});

test("detectRunners reports every known runner, found or not", () => {
  const seen = detectRunners([]);
  assert.deepEqual(seen.map((r) => r.kind), ["claude", "codex"]);
  assert.ok(seen.every((r) => r.found.kind === "not-installed"));
});

// THE LAUNCHD GAP, GATED AS COMPOSITION. The desktop app invokes this CLI with
// PATH=/usr/bin:/bin:/usr/sbin:/sbin (apps/desktop/src/main.rs baseline), so a search that were
// PATH-only would report "not installed" on a machine where the person uses Claude Code daily.
// ~/.local/bin is where it actually lands, and it must be searched even when PATH omits it.
test("the search path covers where these tools install, not only PATH", () => {
  const dirs = searchDirs({ PATH: "/usr/bin:/bin:/usr/sbin:/sbin" }, "/Users/someone");
  assert.deepEqual(dirs.slice(0, 4), ["/usr/bin", "/bin", "/usr/sbin", "/sbin"], "PATH is asked first");
  assert.ok(dirs.includes("/Users/someone/.local/bin"), "the launchd PATH omits it; the search must not");
  assert.ok(dirs.includes("/opt/homebrew/bin"));
  assert.ok(dirs.indexOf("/Users/someone/.local/bin") < dirs.indexOf("/opt/homebrew/bin"),
    "the person's own install beats a machine-wide one");
});

test("a relative PATH entry is never searched", () => {
  assert.ok(!searchDirs({ PATH: ".:relative/bin" }, "/Users/someone").some((d) => !d.startsWith("/")));
});

// ---- the account a staff answers from (2026-09-14) --------------------------------------------
//
// Julian runs a second Claude account for another organisation through `CLAUDE_CONFIG_DIR`. A
// hired staff used to inherit the host's environment and so always answered from the default
// account. The account is an ENV block on the entry; the argv is untouched, because "the sheet
// never edits argv" is row 115's sentence and an account is not a command line.

test("composeEntry with a non-default account carries CLAUDE_CONFIG_DIR and leaves the argv alone", () => {
  const plain = composed();
  const work = composed({ account: { label: "work", dir: "/Users/someone/.claude-work", default: false } });
  assert.deepEqual(work.env, { CLAUDE_CONFIG_DIR: "/Users/someone/.claude-work" });
  assert.deepEqual(work.argv, plain.argv, "the account never edits argv");
  assert.deepEqual(work.resumeArgv, plain.resumeArgv);
  const read = roundTrip(work);
  assert.equal(read.kind, "ok", read.kind === "unreadable" ? read.reason : "");
  assert.deepEqual(read.kind === "ok" ? read.entries[0] : null, work, "the env block survives the only reader it has");
});

test("composeEntry with the default account writes no env block at all", () => {
  const entry = composed({ account: { label: "default", dir: "/Users/someone/.claude", default: true } });
  assert.equal("env" in entry, false);
  assert.deepEqual(entry, composed());
});

test("composeEntry refuses a relative account directory rather than writing it", () => {
  const result = composeEntry({
    seat: "archivist/claude", binary: BIN, heldRoot: HELD, configDir: "/cfg",
    account: { label: "work", dir: ".claude-work", default: false },
  });
  assert.equal(result.kind, "refused");
  assert.match(result.kind === "refused" ? result.reason : "", /account directory must be absolute/);
});

test("discoverAccounts lists the default first, then every ~/.claude-* directory that is a Claude config dir", () => {
  const home = mkdtempSync(join(tmpdir(), "staff-accounts-home-"));
  for (const dir of [".claude", ".claude-work", ".claude-empty"]) mkdirSync(join(home, dir));
  writeFileSync(join(home, ".claude", ".claude.json"), "{}");
  writeFileSync(join(home, ".claude-work", ".claude.json"), "{}");
  // `.claude-empty` has no marker: a directory that merely starts with the name is not an account.
  writeFileSync(join(home, ".claude-notes.txt"), "not a directory");
  const accounts = discoverAccounts(home, {});
  assert.deepEqual(accounts, [
    { label: "default", dir: join(home, ".claude"), default: true },
    { label: "work", dir: join(home, ".claude-work"), default: false },
  ]);
});

test("discoverAccounts honours CLAUDE_CONFIG_DIR as the default and still lists the others", () => {
  const home = mkdtempSync(join(tmpdir(), "staff-accounts-home-"));
  for (const dir of [".claude", ".claude-work"]) {
    mkdirSync(join(home, dir));
    writeFileSync(join(home, dir, ".claude.json"), "{}");
  }
  const accounts = discoverAccounts(home, { CLAUDE_CONFIG_DIR: join(home, ".claude-work") });
  assert.deepEqual(accounts.map((a) => [a.label, a.default]), [["default", true], ["claude", false]]);
  assert.equal(accounts[0]!.dir, join(home, ".claude-work"));
});

test("discoverAccounts on a home with nothing lists only the default, which need not exist yet", () => {
  const home = mkdtempSync(join(tmpdir(), "staff-accounts-home-"));
  assert.deepEqual(discoverAccounts(home, {}), [{ label: "default", dir: join(home, ".claude"), default: true }]);
});

test("accountNamed resolves a label or an absolute directory, and refuses anything else by name", () => {
  const accounts = [
    { label: "default", dir: "/h/.claude", default: true },
    { label: "work", dir: "/h/.claude-work", default: false },
  ];
  assert.deepEqual(accountNamed("work", accounts), accounts[1]);
  assert.deepEqual(accountNamed("/h/.claude-work", accounts), accounts[1]);
  assert.deepEqual(accountNamed(undefined, accounts), accounts[0]);
  assert.equal(accountNamed("play", accounts), null);
});

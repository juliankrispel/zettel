import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { registerSession, sessionsPath } from "../src/sessions-state.ts";

// `zettel sessions` (renudge design, docs/superpowers/specs/2026-08-30-renudge-design.md §2) is
// the trivial reader over sessions-state.ts's registry -- "a registry nobody can inspect is a
// registry nobody trusts". This is a CLI-level test, not a sessions-state.ts test (that file's
// own round-trip is covered by test/sessions-state.test.ts): what is under test here is the VERB
// -- dispatch, output shape, sort order, and the stderr/stdout split on a malformed row -- so it
// spawns the real binary the way watch-session.test.ts does, rather than importing an internal
// function nothing else names.

const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(CLI_DIR, "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));

// Every test injects its own XDG_STATE_HOME, so no run can touch the developer's real
// ~/.local/state/zettel -- same discipline as sessions-state.test.ts and watch-session.test.ts.
const sandboxEnv = (): NodeJS.ProcessEnv => {
  const stateDir = realpathSync(mkdtempSync(join(tmpdir(), "sessions-verb-")));
  return { ...process.env, XDG_STATE_HOME: stateDir } as NodeJS.ProcessEnv;
};

const cli = (args: string[], env: NodeJS.ProcessEnv) =>
  spawnSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args], { env, encoding: "utf8" });

test("an empty registry prints 'no sessions registered.' and exits 0", () => {
  const env = sandboxEnv();
  const result = cli(["sessions"], env);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), "no sessions registered.");
});

test("one row prints '<seat>  <url>  (registered <iso>)'", () => {
  const env = sandboxEnv();
  registerSession("cc/foo", "https://claude.ai/code/session_abc", 1_700_000_000_000, env);
  const result = cli(["sessions"], env);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(
    result.stdout.trim(),
    `cc/foo  https://claude.ai/code/session_abc  (registered ${new Date(1_700_000_000_000).toISOString()})`,
  );
});

test("rows print sorted by seat, not by registration order", () => {
  const env = sandboxEnv();
  registerSession("cc/zed", "https://claude.ai/code/session_z", 1000, env);
  registerSession("cc/alpha", "https://claude.ai/code/session_a", 2000, env);
  registerSession("cc/mid", "https://claude.ai/code/session_m", 3000, env);
  const result = cli(["sessions"], env);
  assert.equal(result.status, 0, result.stderr);
  const seats = result.stdout.trim().split("\n").map((line) => line.split("  ")[0]);
  assert.deepEqual(seats, ["cc/alpha", "cc/mid", "cc/zed"]);
});

test("one malformed row warns on stderr, and the valid row still prints on stdout", () => {
  const env = sandboxEnv();
  const path = sessionsPath(env);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify([
    { seat: "cc/bad", at: 1000 }, // missing url -- malformed
    { seat: "cc/good", url: "https://claude.ai/code/session_good", at: 2000 },
  ]));
  const result = cli(["sessions"], env);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(
    result.stdout.trim(),
    `cc/good  https://claude.ai/code/session_good  (registered ${new Date(2000).toISOString()})`,
  );
  assert.match(result.stderr, /malformed row/, `expected a warning on stderr, got: ${result.stderr}`);
});

test("an unreadable (non-JSON) registry warns on stderr and prints the empty-registry line, not a crash", () => {
  const env = sandboxEnv();
  const path = sessionsPath(env);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "{ not json at all");
  const result = cli(["sessions"], env);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), "no sessions registered.");
  assert.match(result.stderr, /not valid JSON/);
});

test("'sessions' takes no positional arguments -- an extra one refuses with usage", () => {
  const env = sandboxEnv();
  const result = cli(["sessions", "something.zettel"], env);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /usage: zettel sessions/);
});

test("'zettel sessions --help' names the verb's usage and an Example", () => {
  const env = sandboxEnv();
  const result = cli(["sessions", "--help"], env);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /usage: zettel sessions/);
  assert.match(result.stdout, /Example:/);
});

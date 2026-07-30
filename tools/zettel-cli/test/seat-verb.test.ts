import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { cmdSeat, writeStoredSeat, readStoredSeat } from "../src/seat.ts";

const tmp = () => {
  const d = `/tmp/zettel-seatverb-test-${Math.random().toString(36).slice(2)}`;
  mkdirSync(d, { recursive: true });
  return d;
};

// An INJECTED config directory per test: the seat store is per-user config, and no suite may
// write to the developer's real ~/.config/zettel.
const cfg = () => ({ configDir: mkdtempSync(join(tmpdir(), "zettel-seatverb-cfg-")) });

// Capture both streams: the verb's whole job is what it PRINTS.
const capture = (fn: () => void): { out: string; err: string } => {
  const out: string[] = [];
  const err: string[] = [];
  const o = console.log;
  const e = console.error;
  console.log = (...a: unknown[]) => { out.push(a.join(" ")); };
  console.error = (...a: unknown[]) => { err.push(a.join(" ")); };
  try { fn(); } finally { console.log = o; console.error = e; }
  return { out: out.join("\n"), err: err.join("\n") };
};

test("reading prints the seat AND where it came from", () => {
  const d = tmp();
  const c = cfg();
  writeStoredSeat(d, "julian", c);
  const { out } = capture(() => cmdSeat(d, undefined, null, { ...c, env: null, derived: null }));
  assert.match(out, /julian/);
  assert.match(out, /seats\.json/, `must name the source, got: ${out}`);
  rmSync(d, { recursive: true, force: true });
  rmSync(c.configDir, { recursive: true, force: true });
});

test("writing rewrites the stored seat and reports both the old and the new name", () => {
  const d = tmp();
  const c = cfg();
  writeStoredSeat(d, "julian", c);
  const { out } = capture(() => cmdSeat(d, "julian-laptop", null, { ...c, env: null, derived: null }));
  assert.equal(readStoredSeat(d, c)?.seat, "julian-laptop");
  assert.match(out, /julian-laptop/);
  assert.match(out, /was julian/);
  rmSync(d, { recursive: true, force: true });
  rmSync(c.configDir, { recursive: true, force: true });
});

test("writing a first seat where none existed does not claim a previous one", () => {
  const d = tmp();
  const c = cfg();
  const { out } = capture(() => cmdSeat(d, "julian", null, { ...c, env: null, derived: null }));
  assert.equal(readStoredSeat(d, c)?.seat, "julian");
  assert.doesNotMatch(out, /was /);
  rmSync(d, { recursive: true, force: true });
  rmSync(c.configDir, { recursive: true, force: true });
});

// Storing a seat while a higher-priority source wins would otherwise look like a no-op: the
// config changes, the next command ignores it, and nothing said so.
test("writing under a shadowing override warns on stderr, and still writes", () => {
  const d = tmp();
  const c = cfg();
  const { err } = capture(() => cmdSeat(d, "julian", null, { ...c, env: "cc/env-wins", derived: null }));
  assert.equal(readStoredSeat(d, c)?.seat, "julian");
  assert.match(err, /ZETTEL_AGENT/);
  rmSync(d, { recursive: true, force: true });
  rmSync(c.configDir, { recursive: true, force: true });
});

test("reading with no seat anywhere says so instead of printing an empty name", () => {
  const d = tmp();
  const c = cfg();
  const { out, err } = capture(() => cmdSeat(d, undefined, null, { ...c, env: null, derived: null }));
  assert.doesNotMatch(out, /^\s*$/);
  assert.match(`${out}${err}`, /no seat|not set|zettel init/i);
  rmSync(d, { recursive: true, force: true });
  rmSync(c.configDir, { recursive: true, force: true });
});

// ---- the dispatch spine, end to end ----------------------------------------
//
// Absolute paths for BOTH the entry and the tsx loader (the init-cli.test.ts pattern): these
// tests are run from the repo root as often as from tools/zettel-cli, and a relative loader
// specifier only resolves from one of those. `cwd` is always the fixture's own /tmp directory,
// which has no `.git` anywhere above it, so `deriveAgent` genuinely returns null and the
// resolution chain under test is the one being asserted rather than the harness's worktree.
const CLI_ENTRY = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));

// A child process cannot take an injected configDir, so it gets the env the resolver honours,
// pointed INSIDE the fixture. Config isolation then follows the fixture's lifetime: no test can
// reach the developer's real ~/.config/zettel, and none can see another's stored seats.
const cli = (args: string[], cwd: string, env: NodeJS.ProcessEnv = {}): string =>
  execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, ZETTEL_AGENT: "", XDG_CONFIG_HOME: join(cwd, "xdg"), ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });

test("a record with a stored seat lets init'd verbs write without --agent or env", () => {
  const d = tmp();
  const rec = `${d}/r.zettel`;
  // `init --agent` is a choice about the record, so it stores — this is the prompt's path too.
  const init = cli(["init", rec, "--agent", "julian"], d);
  assert.match(init, /seat stored : .*seats\.json/, `init must store a chosen seat, got: ${init}`);
  const out = cli(["append", rec, "a line from the stored seat"], d);
  assert.match(out, /as julian/, `append must echo its seat, got: ${out}`);
  rmSync(d, { recursive: true, force: true });
});

test("--help prints the front page and runs no verb", () => {
  const d = tmp();
  const out = cli(["--help"], d);
  assert.match(out, /QUICK START/);
  assert.match(out, /append-only/i);
  rmSync(d, { recursive: true, force: true });
});

test("<verb> --help prints that verb's page, not the front page", () => {
  const d = tmp();
  const out = cli(["reply", "--help"], d);
  assert.match(out, /usage: zettel reply/);
  assert.match(out, /Example:/);
  rmSync(d, { recursive: true, force: true });
});

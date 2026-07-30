import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { cmdSeat, writeSeatFile, readSeatFile } from "../src/seat.ts";

const tmp = () => {
  const d = `/tmp/zettel-seatverb-test-${Math.random().toString(36).slice(2)}`;
  mkdirSync(d, { recursive: true });
  return d;
};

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
  writeSeatFile(d, "julian");
  const { out } = capture(() => cmdSeat(d, undefined, null, { env: null, derived: null }));
  assert.match(out, /julian/);
  assert.match(out, /\.seat/, `must name the source, got: ${out}`);
  rmSync(d, { recursive: true, force: true });
});

test("writing rewrites .seat and reports both the old and the new name", () => {
  const d = tmp();
  writeSeatFile(d, "julian");
  const { out } = capture(() => cmdSeat(d, "julian-laptop", null, { env: null, derived: null }));
  assert.equal(readSeatFile(d), "julian-laptop");
  assert.match(out, /julian-laptop/);
  assert.match(out, /was julian/);
  rmSync(d, { recursive: true, force: true });
});

test("writing a first seat where none existed does not claim a previous one", () => {
  const d = tmp();
  const { out } = capture(() => cmdSeat(d, "julian", null, { env: null, derived: null }));
  assert.equal(readSeatFile(d), "julian");
  assert.doesNotMatch(out, /was /);
  rmSync(d, { recursive: true, force: true });
});

// Writing .seat while a higher-priority source wins would otherwise look like a no-op: the
// file changes, the next command ignores it, and nothing said so.
test("writing under a shadowing override warns on stderr, and still writes", () => {
  const d = tmp();
  const { err } = capture(() => cmdSeat(d, "julian", null, { env: "cc/env-wins", derived: null }));
  assert.equal(readSeatFile(d), "julian");
  assert.match(err, /ZETTEL_AGENT/);
  rmSync(d, { recursive: true, force: true });
});

test("reading with no seat anywhere says so instead of printing an empty name", () => {
  const d = tmp();
  const { out, err } = capture(() => cmdSeat(d, undefined, null, { env: null, derived: null }));
  assert.doesNotMatch(out, /^\s*$/);
  assert.match(`${out}${err}`, /no seat|not set|zettel init/i);
  rmSync(d, { recursive: true, force: true });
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

const cli = (args: string[], cwd: string, env: NodeJS.ProcessEnv = {}): string =>
  execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, ZETTEL_AGENT: "", ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });

test("a record with a .seat lets init'd verbs write without --agent or env", () => {
  const d = tmp();
  const rec = `${d}/r.zettel`;
  cli(["init", rec, "--agent", "cc/bootstrap"], d);
  // Simulate what the prompt would have stored.
  writeSeatFile(rec, "julian");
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

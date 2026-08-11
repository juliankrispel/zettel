import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { cmdSeat, cmdGlobalSeat, writeStoredSeat, readStoredSeat, readGlobalSeat, writeGlobalSeat } from "../src/seat.ts";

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

test("global seat can be shown and changed without a record path", () => {
  const c = cfg();
  const first = capture(() => cmdGlobalSeat("julian", c));
  assert.equal(readGlobalSeat(c)?.seat, "julian");
  assert.match(first.out, /global seat is now julian/);

  const shown = capture(() => cmdGlobalSeat(undefined, c));
  assert.match(shown.out, /julian/);
  assert.match(shown.out, /identity\.json/, `must name the source, got: ${shown.out}`);
  rmSync(c.configDir, { recursive: true, force: true });
});

test("global seat refuses an agent-shaped session name", () => {
  const c = cfg();
  assert.throws(() => cmdGlobalSeat("cc/codex", c), /agent\/session seat/);
  assert.equal(readGlobalSeat(c), null);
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

test("a stored human default is global, not a record override", () => {
  const d = tmp();
  const rec = `${d}/r.zettel`;
  // This test used to establish its state with `init --agent julian`, on the premise that an
  // explicit flag is a human's choice. It is not: `cli()` spawns with a piped stdin, so no human
  // was present to type it, and a name cannot prove its own provenance -- `claude` is as
  // human-shaped as `julian`. That door now refuses, so the state comes from the verb a person
  // actually uses to make this decision.
  cli(["init", rec, "--agent", "julian"], d);
  assert.equal(
    readGlobalSeat({ configDir: join(d, "xdg", "zettel") }),
    null,
    "a headless --agent must not install a machine-wide human default",
  );

  const stored = cli(["seat", "--global", "julian"], d);
  assert.match(stored, /global seat is now julian/, stored);
  // The subject this test has always had: a human default is keyed to the PERSON, not to one
  // record path, so it lands in identity.json and leaves the record override empty.
  assert.equal(readGlobalSeat({ configDir: join(d, "xdg", "zettel") })?.seat, "julian");
  assert.equal(readStoredSeat(rec, { configDir: join(d, "xdg", "zettel") }), null);
  rmSync(d, { recursive: true, force: true });
});

test("zettel seat --global works through the CLI", () => {
  const d = tmp();
  const out = cli(["seat", "--global", "julian-krispel"], d);
  assert.match(out, /global seat is now julian-krispel/, out);
  assert.equal(readGlobalSeat({ configDir: join(d, "xdg", "zettel") })?.seat, "julian-krispel");
  const shown = cli(["seat", "--global"], d);
  assert.match(shown, /julian-krispel/);
  assert.match(shown, /identity\.json/);
  rmSync(d, { recursive: true, force: true });
});

// This test used to assert init's STORED branch. That branch is now unreachable from any spawned
// process: every source permitted into the human default requires a TTY (`prompt` by
// construction, `flag` by the gate this slice added, `global` because reading it back is gated
// too). So a spawn harness can no longer produce it, and the promise it made is asserted instead
// on `seat --global` -- the twin gate below, which a person reaches from a real terminal.
//
// What is asserted here is the branch a non-TTY caller DOES reach, entered through `--agent`.
// That is a different door from the session-seat test further down (ZETTEL_AGENT), and the doors
// have drifted apart before: the condition belongs on every one of them, not on the ones someone
// remembered.
test("init's refusal to store an unconfirmable seat carries the condition and both escapes", () => {
  const d = tmp();
  const rec = `${d}/r.zettel`;
  const born = cliRaw(["init", rec, "--agent", "julian"], d);
  const init = `${born.stdout}${born.stderr}`;
  assert.equal(born.status, 0, `the record is still born and attributed, got: ${init}`);
  assert.match(init, /seat stored : no/, init);
  assert.match(init, /stdin is not a terminal/, `init must say why the explicit seat could not be confirmed, got: ${init}`);
  assert.match(init, /zettel seat --global/, `init must name the verb that does store a default, got: ${init}`);
  assert.match(init, /stdin is a terminal/, `the advice must carry its own condition, got: ${init}`);
  assert.match(init, /--agent/, `init must name the --agent escape, got: ${init}`);
  assert.match(init, /ZETTEL_AGENT/, `init must name the ZETTEL_AGENT escape, got: ${init}`);
  rmSync(d, { recursive: true, force: true });
});

test("seat --global makes the same promise, with the same condition attached", () => {
  const d = tmp();
  const out = cli(["seat", "--global", "julian-krispel"], d);
  assert.match(out, /global seat is now julian-krispel/, out);
  assert.match(out, /stdin is a terminal/, `seat --global must say the default is read back only when stdin is a terminal, got: ${out}`);
  assert.match(out, /--agent/, `seat --global must name the --agent escape, got: ${out}`);
  assert.match(out, /ZETTEL_AGENT/, `seat --global must name the ZETTEL_AGENT escape, got: ${out}`);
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

// A MISTYPED VERB GETS THE FRONT PAGE — including a verb that happens to name an
// Object.prototype member. `VERBS` is a plain object, so `VERBS["toString"]` was a truthy hit:
// measured, `zettel toString <dir>` printed `usage: undefined` / `Example: undefined` to stderr.
// The front page's whole job is to be there at exactly this moment, and it was not.
test("a verb that names an Object.prototype member gets the front page, not 'undefined'", () => {
  const d = tmp();
  try {
    for (const key of ["toString", "constructor", "valueOf"]) {
      const r = spawnSync("node", ["--import", TSX_LOADER, CLI_ENTRY, key, `${d}/r.zettel`], {
        cwd: d, encoding: "utf8",
        env: { ...process.env, ZETTEL_AGENT: "", XDG_CONFIG_HOME: join(d, "xdg") },
      });
      const both = `${r.stdout}${r.stderr}`;
      assert.strictEqual(r.status, 1, `'${key}' is not a verb and must exit 1:\n${both}`);
      assert.match(both, /QUICK START/, `'${key}' must fall back to the front page:\n${both}`);
      assert.doesNotMatch(both, /undefined/, `'${key}' resolved to a prototype member:\n${both}`);
    }
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

// A SEAT NAME IS ONE ARGUMENT, AND EXTRA TOKENS REFUSE.
//
// Measured on the shipped code: `zettel seat <dir> Julian Krispel` stored `Julian`, dropped
// `Krispel`, and exited 0. That is not a cosmetic truncation — the stored seat then signs every
// future transaction in a record where attribution can be annotated but never corrected, so a
// name silently other than the one a person typed is exactly the failure `--agent`'s whole
// resolution chain exists to prevent, arriving through the verb that sets it.
test("a multi-token seat name refuses and stores nothing", () => {
  const d = tmp();
  try {
    // `writeStoredSeat` keys the store by the record's realpath, so the directory must exist for
    // the control case below to be a real store-or-not question rather than a missing-dir error.
    mkdirSync(`${d}/r.zettel`, { recursive: true });
    const before = readStoredSeat(`${d}/r.zettel`, { configDir: join(d, "xdg", "zettel") });
    const r = spawnSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "seat", `${d}/r.zettel`, "Julian", "Krispel"], {
      cwd: d, encoding: "utf8",
      env: { ...process.env, ZETTEL_AGENT: "", XDG_CONFIG_HOME: join(d, "xdg") },
    });
    const both = `${r.stdout}${r.stderr}`;
    assert.strictEqual(r.status, 1, `a two-token seat name must refuse, got exit ${r.status}:\n${both}`);
    assert.match(r.stderr, /^zettel: zettel seat: a seat name is a single argument/m, both);
    // The message must name what was dropped — a refusal the caller cannot act on is a dead end.
    assert.match(r.stderr, /Julian Krispel/, `the refusal must quote what was given:\n${both}`);
    assert.doesNotMatch(r.stdout, /is now/, `nothing may be reported as stored:\n${both}`);

    const after = readStoredSeat(`${d}/r.zettel`, { configDir: join(d, "xdg", "zettel") });
    assert.deepEqual(after, before, "a refused 'seat' must not have written a truncated name");

    // The single-argument form still works — the guard rejects arity, not names.
    const ok = cli(["seat", `${d}/r.zettel`, "julian-krispel"], d);
    assert.match(ok, /is now julian-krispel/, ok);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

// A raw spawn, because the cases below are about commands that REFUSE: `cli` throws on a
// non-zero exit and would swallow the very output under test.
const cliRaw = (args: string[], cwd: string, env: NodeJS.ProcessEnv = {}) =>
  spawnSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, ZETTEL_AGENT: "", XDG_CONFIG_HOME: join(cwd, "xdg"), ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });

// ---- the seat verb answers for the NEXT write, not for the store --------------------------
//
// `zettel seat` is the one verb whose whole job is "who will I write as?", so it is the door a
// scripted caller consults first. Resolving it with `allowGlobal: true` while every write
// resolves with `allowGlobal: process.stdin.isTTY` makes it answer a question nobody asked: what
// a DIFFERENT process, at a terminal, would write as. That is ADR 021's shape — a promise at one
// boundary the next command breaks at another — which is the defect this branch exists to close
// at `init`, still standing at the door most likely to be asked.
test("zettel seat does not name a seat the very next write refuses", () => {
  const d = tmp();
  const rec = `${d}/r.zettel`;
  cli(["init", rec, "--agent", "julian"], d);
  // The stored default now comes from the verb a person uses to decide it. `init --agent` no
  // longer installs one (a piped stdin is not a human), and this test needs a seat that IS on
  // disk to have anything to say about the gap between showing it and writing as it.
  cli(["seat", "--global", "julian"], d);

  const shown = cliRaw(["seat", rec], d);
  const wrote = cliRaw(["append", rec, "hello"], d);
  const said = `${shown.stdout}${shown.stderr}`;

  // The precondition, asserted rather than assumed: this harness is non-TTY, so the write really
  // does refuse. If this ever passes, the pairing below is measuring nothing.
  assert.notEqual(wrote.status, 0, `precondition: a non-TTY write must refuse, got: ${wrote.stdout}${wrote.stderr}`);
  // It must still SHOW the stored default -- hiding it would trade one wrong answer for another,
  // and `seat` is also how you find out what is on disk.
  assert.match(said, /julian/, said);
  assert.match(said, /stdin is a terminal/, `seat must say the name it printed is not what this context writes as, got: ${said}`);
  assert.match(said, /--agent/, `seat must name the --agent escape, got: ${said}`);
  assert.match(said, /ZETTEL_AGENT/, `seat must name the ZETTEL_AGENT escape, got: ${said}`);
  rmSync(d, { recursive: true, force: true });
});

test("zettel seat --global carries the condition when it SHOWS the default, not only when it sets one", () => {
  const d = tmp();
  cli(["seat", "--global", "julian-krispel"], d);
  const shown = cliRaw(["seat", "--global"], d);
  const said = `${shown.stdout}${shown.stderr}`;
  assert.match(said, /julian-krispel/, said);
  assert.match(said, /stdin is a terminal/, `the show branch must carry the same condition as the set branch, got: ${said}`);
  rmSync(d, { recursive: true, force: true });
});

// The sibling branch of the function this branch fixed. A session seat is never stored, so init
// advises `zettel seat --global` -- to a caller that, being a session, is non-TTY by
// construction and will never be allowed to read the result back.
test("init's advice to a session seat carries the condition on reading it back", () => {
  const d = tmp();
  const rec = `${d}/r.zettel`;
  const born = cliRaw(["init", rec], d, { ZETTEL_AGENT: "agent/session-abc" });
  const said = `${born.stdout}${born.stderr}`;
  assert.equal(born.status, 0, said);
  assert.match(said, /seat stored : no/, said);
  assert.match(said, /zettel seat --global/, said);
  assert.match(said, /stdin is a terminal/, `advice a script cannot use must say so where it is given, got: ${said}`);
  rmSync(d, { recursive: true, force: true });
});

// The gate is `process.stdin.isTTY`, so "from a terminal" is only approximately true: a human at
// a real terminal, piping handles into a loop, has a non-TTY stdin and is refused despite
// satisfying every word of the message. The whole point of these lines is that a reader can
// predict the next write, so they are worded against the thing actually tested.
test("the write refusal names the condition the gate actually applies", () => {
  const d = tmp();
  const rec = `${d}/r.zettel`;
  cli(["init", rec, "--agent", "julian"], d);
  const wrote = cliRaw(["append", rec, "hello"], d);
  const said = `${wrote.stdout}${wrote.stderr}`;
  assert.notEqual(wrote.status, 0, said);
  assert.match(said, /stdin is a terminal/, `the refusal must name stdin, which is what is tested, got: ${said}`);
  rmSync(d, { recursive: true, force: true });
});

// The global default ranks BELOW a record seat in resolveSeat, so storing a record seat over one
// makes the record seat win. Announcing the opposite sends a person off to unset an override
// that was never in their way.
test("storing a record seat over a global default does not claim the global still wins", () => {
  const d = tmp();
  const c = cfg();
  writeGlobalSeat("julian", c);
  const { err } = capture(() => cmdSeat(d, "julian-laptop", null, { ...c, env: null, derived: null, allowGlobal: true }));
  assert.equal(readStoredSeat(d, c)?.seat, "julian-laptop");
  assert.doesNotMatch(err, /takes priority/, `the record seat outranks the global default, got: ${err}`);
  rmSync(d, { recursive: true, force: true });
  rmSync(c.configDir, { recursive: true, force: true });
});

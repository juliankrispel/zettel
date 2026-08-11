import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync, readdirSync, renameSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  resolveSeat, readStoredSeat, writeStoredSeat, seatsPath, readGlobalSeat, writeGlobalSeat, identityPath, describeSource,
  mayPersistGlobalSeat, type SeatRead, type SeatSource,
} from "../src/seat.ts";

const tmp = () => {
  const d = `/tmp/zettel-seat-test-${Math.random().toString(36).slice(2)}`;
  mkdirSync(d, { recursive: true });
  return d;
};

// Every test writes to an INJECTED config directory. Nothing here may touch the developer's real
// ~/.config/zettel — a test suite that stores seats on the machine it runs on is a test suite
// that changes the behaviour of the next command the developer types.
const cfg = () => ({ configDir: mkdtempSync(join(tmpdir(), "zettel-cfg-")) });

test("writeStoredSeat then readStoredSeat round-trips the seat and a chosen date", () => {
  const d = tmp();
  const c = cfg();
  writeStoredSeat(d, "julian", c);
  const got = readStoredSeat(d, c);
  assert.equal(got?.seat, "julian");
  assert.match(got?.chosen ?? "", /^\d{4}-\d{2}-\d{2}$/, "a chosen date makes 'whose seat is this?' answerable");
  rmSync(d, { recursive: true, force: true });
  rmSync(c.configDir, { recursive: true, force: true });
});

test("writeGlobalSeat then readGlobalSeat round-trips the human default and a chosen date", () => {
  const c = cfg();
  writeGlobalSeat("julian", c);
  const got = readGlobalSeat(c);
  assert.equal(got?.seat, "julian");
  assert.match(got?.chosen ?? "", /^\d{4}-\d{2}-\d{2}$/, "a chosen date makes 'whose seat is this?' answerable");
  assert.deepEqual(readdirSync(c.configDir), ["identity.json"]);
  rmSync(c.configDir, { recursive: true, force: true });
});

test("an explicit --agent may become the global human default only when stdin is a TTY", () => {
  const read = { seat: "claude", source: "flag" } satisfies SeatRead;
  assert.equal(mayPersistGlobalSeat(read, true), true, "a person at a TTY may choose a default with --agent");
  assert.equal(mayPersistGlobalSeat(read, false), false, "a headless flag must not become the human default");
});

// THE POINT OF THE WHOLE MOVE. A seat inside the record travels by every transport there is:
// git carried it until we added a .gitignore, and `cp -r` and `tar` carried it anyway.
test("storing a seat writes NOTHING into the record directory", () => {
  const d = tmp();
  const c = cfg();
  const before = readdirSync(d);
  writeStoredSeat(d, "julian", c);
  assert.deepEqual(readdirSync(d), before, "the record directory must be untouched — it is not where identity lives");
  assert.deepEqual(readdirSync(c.configDir), ["seats.json"]);
  rmSync(d, { recursive: true, force: true });
  rmSync(c.configDir, { recursive: true, force: true });
});

test("a record with no entry is null, never an error — it degrades to the rest of the chain", () => {
  const d = tmp();
  const c = cfg();
  assert.equal(readStoredSeat(d, c), null);
  rmSync(d, { recursive: true, force: true });
  rmSync(c.configDir, { recursive: true, force: true });
});

test("a blank stored seat is absent, not an identity", () => {
  const d = tmp();
  const c = cfg();
  writeStoredSeat(d, "julian", c);
  const store = JSON.parse(readFileSync(seatsPath(c), "utf8"));
  for (const k of Object.keys(store)) store[k] = { seat: "   ", chosen: "2026-07-30" };
  writeFileSync(seatsPath(c), JSON.stringify(store));
  assert.equal(readStoredSeat(d, c), null);
  rmSync(d, { recursive: true, force: true });
  rmSync(c.configDir, { recursive: true, force: true });
});

// One bad byte in one config file must not break every verb in every record.
test("a corrupt config degrades to no stored seat instead of throwing", () => {
  const d = tmp();
  const c = cfg();
  writeFileSync(seatsPath(c), "{ this is not json");
  assert.equal(readStoredSeat(d, c), null);
  assert.equal(resolveSeat(d, null, { ...c, env: null, derived: null }), null);
  rmSync(d, { recursive: true, force: true });
  rmSync(c.configDir, { recursive: true, force: true });
});

test("a corrupt global identity degrades to no global seat instead of throwing", () => {
  const c = cfg();
  writeFileSync(identityPath(c), "{ this is not json");
  assert.equal(readGlobalSeat(c), null);
  rmSync(c.configDir, { recursive: true, force: true });
});

// ---- what the realpath key buys, and what it deliberately costs -------------

// /tmp is a symlink to /private/tmp on macOS. A LEXICAL key would store and look up under two
// different strings for one directory and silently never match.
test("the key is the realpath, so a symlinked path finds the same entry", () => {
  const d = tmp();
  const link = `${d}-link`;
  const c = cfg();
  try {
    symlinkSync(d, link);
    writeStoredSeat(d, "julian", c);
    assert.equal(readStoredSeat(link, c)?.seat, "julian");
  } finally {
    rmSync(link, { force: true });
    rmSync(d, { recursive: true, force: true });
    rmSync(c.configDir, { recursive: true, force: true });
  }
});

// INTENDED, not a regression: a stored seat is a claim about a place on this machine. Move the
// place and the claim expires — the same failure direction as a cloned record.
test("a MOVED record has no stored seat, so the next write prompts or refuses", () => {
  const d = tmp();
  const c = cfg();
  writeStoredSeat(d, "julian", c);
  const moved = `${d}-moved`;
  renameSync(d, moved);
  assert.equal(readStoredSeat(moved, c), null, "the seat must not follow the directory to a new path");
  assert.equal(resolveSeat(moved, null, { ...c, env: null, derived: null }), null);
  rmSync(moved, { recursive: true, force: true });
  rmSync(c.configDir, { recursive: true, force: true });
});

// ALSO INTENDED: identity is per-worktree. Collapsing two paths into one entry would put one
// session's name into another session's writes.
test("two paths materialising the same record get INDEPENDENT entries", () => {
  const a = tmp();
  const b = tmp();
  const c = cfg();
  writeStoredSeat(a, "julian", c);
  writeStoredSeat(b, "cc/reviewer", c);
  assert.equal(readStoredSeat(a, c)?.seat, "julian");
  assert.equal(readStoredSeat(b, c)?.seat, "cc/reviewer", "a second worktree keeps its own seat");
  rmSync(a, { recursive: true, force: true });
  rmSync(b, { recursive: true, force: true });
  rmSync(c.configDir, { recursive: true, force: true });
});

// ---- the chain order, unchanged by the move --------------------------------

// THE ORDER PIN. An agent working in a linked worktree of a repo whose record has a stored seat
// of julian must keep its OWN identity: if the stored seat won, that agent would write as
// julian, which is exactly the unrepairable misattribution row 14 exists to prevent, arriving
// through a new door. Worktree ABOVE the stored seat.
test("a worktree identity outranks a stored seat", () => {
  const d = tmp();
  const c = cfg();
  writeStoredSeat(d, "julian", c);
  const r = resolveSeat(d, null, { ...c, env: null, derived: "cc/some-worktree" });
  assert.equal(r?.seat, "cc/some-worktree");
  assert.equal(r?.source, "worktree");
  rmSync(d, { recursive: true, force: true });
  rmSync(c.configDir, { recursive: true, force: true });
});

test("with no worktree, the stored seat is used", () => {
  const d = tmp();
  const c = cfg();
  writeStoredSeat(d, "julian", c);
  const r = resolveSeat(d, null, { ...c, env: null, derived: null });
  assert.equal(r?.seat, "julian");
  assert.equal(r?.source, "config");
  rmSync(d, { recursive: true, force: true });
  rmSync(c.configDir, { recursive: true, force: true });
});

test("with no record override, the global human seat is used only when allowed", () => {
  const d = tmp();
  const c = cfg();
  writeGlobalSeat("julian", c);
  assert.equal(resolveSeat(d, null, { ...c, env: null, derived: null })?.seat, undefined);
  const r = resolveSeat(d, null, { ...c, env: null, derived: null, allowGlobal: true });
  assert.equal(r?.seat, "julian");
  assert.equal(r?.source, "global");
  rmSync(d, { recursive: true, force: true });
  rmSync(c.configDir, { recursive: true, force: true });
});

test("a stored agent-shaped seat is not a default identity", () => {
  const d = tmp();
  const c = cfg();
  writeStoredSeat(d, "cc/codex", c);
  writeGlobalSeat("julian", c);
  const r = resolveSeat(d, null, { ...c, env: null, derived: null, allowGlobal: true });
  assert.equal(r?.seat, "julian", "stale agent/session defaults must not shadow the human identity");
  assert.equal(r?.source, "global");
  rmSync(d, { recursive: true, force: true });
  rmSync(c.configDir, { recursive: true, force: true });
});

test("--agent outranks everything; env outranks worktree", () => {
  const d = tmp();
  const c = cfg();
  writeStoredSeat(d, "julian", c);
  const flag = resolveSeat(d, "cc/explicit", { ...c, env: "cc/env", derived: "cc/wt" });
  assert.equal(flag?.seat, "cc/explicit");
  assert.equal(flag?.source, "flag");
  const env = resolveSeat(d, null, { ...c, env: "cc/env", derived: "cc/wt" });
  assert.equal(env?.seat, "cc/env");
  assert.equal(env?.source, "env");
  rmSync(d, { recursive: true, force: true });
  rmSync(c.configDir, { recursive: true, force: true });
});

test("nothing anywhere resolves to null — the refusal survives", () => {
  const d = tmp();
  const c = cfg();
  assert.equal(resolveSeat(d, null, { ...c, env: null, derived: null }), null);
  assert.equal(resolveSeat(null, null, { ...c, env: null, derived: null }), null);
  rmSync(d, { recursive: true, force: true });
  rmSync(c.configDir, { recursive: true, force: true });
});

// A DEAD FILE STAYS DEAD. `.seat` files exist in every record created before this change and in
// every directory copied from one. Reading one would restore the exact leak the move closed.
test("a hand-planted <dir>/.seat is never consulted", () => {
  const d = tmp();
  const c = cfg();
  writeFileSync(join(d, ".seat"), "julian\n");
  assert.equal(readStoredSeat(d, c), null);
  assert.equal(resolveSeat(d, null, { ...c, env: null, derived: null }), null, "a stale .seat must not resurrect");
  rmSync(d, { recursive: true, force: true });
  rmSync(c.configDir, { recursive: true, force: true });
});

// ---- how a source describes itself -----------------------------------------

// Row 4's lesson repaid: states that route differently must DIFFER IN THE LINE, not merely in
// the returned structure. A pin on the enum would pass while every printed line said the same
// thing -- which is precisely the defect that shipped in routeWake's first draft.
test("every seat source describes itself differently in the printed line", () => {
  const sources: SeatSource[] = ["flag", "env", "worktree", "config", "global", "prompt"];
  const lines = sources.map((source) => describeSource({ seat: "x", source } satisfies SeatRead));
  assert.equal(new Set(lines).size, sources.length, `sources must not share a description: ${lines.join(" | ")}`);
  for (const l of lines) assert.ok(l.length > 0);
});

// "Whose seat is this?" must be answerable: a file to open and a date to reason about.
test("the stored source names the config file and the date it was chosen", () => {
  const c = cfg();
  const line = describeSource({ seat: "julian", source: "config", chosen: "2026-07-30" }, c);
  assert.match(line, /seats\.json/, `must name the file, got: ${line}`);
  assert.match(line, /chosen 2026-07-30/, `must name the date, got: ${line}`);
  rmSync(c.configDir, { recursive: true, force: true });
});

test("the global source names the identity file and the date it was chosen", () => {
  const c = cfg();
  const line = describeSource({ seat: "julian", source: "global", chosen: "2026-08-03" }, c);
  assert.match(line, /identity\.json/, `must name the file, got: ${line}`);
  assert.match(line, /chosen 2026-08-03/, `must name the date, got: ${line}`);
  rmSync(c.configDir, { recursive: true, force: true });
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { resolveSeat, readSeatFile, writeSeatFile, describeSource, type SeatSource } from "../src/seat.ts";

const tmp = () => {
  const d = `/tmp/zettel-seat-test-${Math.random().toString(36).slice(2)}`;
  mkdirSync(d, { recursive: true });
  return d;
};

test("writeSeatFile then readSeatFile round-trips, trimming the trailing newline", () => {
  const d = tmp();
  writeSeatFile(d, "julian");
  assert.equal(readFileSync(join(d, ".seat"), "utf8").trim(), "julian");
  assert.equal(readSeatFile(d), "julian");
  rmSync(d, { recursive: true, force: true });
});

test("a missing .seat is null, never an error — it degrades to the rest of the chain", () => {
  const d = tmp();
  assert.equal(readSeatFile(d), null);
  rmSync(d, { recursive: true, force: true });
});

test("a blank .seat is absent, not an identity", () => {
  const d = tmp();
  writeFileSync(join(d, ".seat"), "   \n");
  assert.equal(readSeatFile(d), null);
  rmSync(d, { recursive: true, force: true });
});

test("writeSeatFile also writes a .gitignore that hides .seat", () => {
  const d = tmp();
  writeSeatFile(d, "julian");
  assert.ok(existsSync(join(d, ".gitignore")));
  assert.match(readFileSync(join(d, ".gitignore"), "utf8"), /^\.seat$/m);
  rmSync(d, { recursive: true, force: true });
});

// THE ORDER PIN. An agent working in a linked worktree of a repo whose record carries
// .seat=julian must keep its OWN identity: if the stored seat won, that agent would write as
// julian, which is exactly the unrepairable misattribution row 14 exists to prevent, arriving
// through a new door. Worktree ABOVE file.
test("a worktree identity outranks a stored .seat", () => {
  const d = tmp();
  writeSeatFile(d, "julian");
  const r = resolveSeat(d, null, { env: null, derived: "cc/some-worktree" });
  assert.equal(r?.seat, "cc/some-worktree");
  assert.equal(r?.source, "worktree");
  rmSync(d, { recursive: true, force: true });
});

test("with no worktree, the stored .seat is used", () => {
  const d = tmp();
  writeSeatFile(d, "julian");
  const r = resolveSeat(d, null, { env: null, derived: null });
  assert.equal(r?.seat, "julian");
  assert.equal(r?.source, "file");
  rmSync(d, { recursive: true, force: true });
});

test("--agent outranks everything; env outranks worktree", () => {
  const d = tmp();
  writeSeatFile(d, "julian");
  const flag = resolveSeat(d, "cc/explicit", { env: "cc/env", derived: "cc/wt" });
  assert.equal(flag?.seat, "cc/explicit");
  assert.equal(flag?.source, "flag");
  const env = resolveSeat(d, null, { env: "cc/env", derived: "cc/wt" });
  assert.equal(env?.seat, "cc/env");
  assert.equal(env?.source, "env");
  rmSync(d, { recursive: true, force: true });
});

test("nothing anywhere resolves to null — the refusal survives", () => {
  const d = tmp();
  assert.equal(resolveSeat(d, null, { env: null, derived: null }), null);
  assert.equal(resolveSeat(null, null, { env: null, derived: null }), null);
  rmSync(d, { recursive: true, force: true });
});

// Row 4's lesson repaid: three states that route differently must DIFFER IN THE LINE, not
// merely in the returned structure. A pin on the enum would pass while every printed line
// said the same thing -- which is precisely the defect that shipped in routeWake's first draft.
test("every seat source describes itself differently in the printed line", () => {
  const sources: SeatSource[] = ["flag", "env", "worktree", "file", "prompt"];
  const lines = sources.map(describeSource);
  assert.equal(new Set(lines).size, sources.length, `sources must not share a description: ${lines.join(" | ")}`);
  for (const l of lines) assert.ok(l.length > 0);
});

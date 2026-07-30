import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync } from "node:fs";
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

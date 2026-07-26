import { test } from "node:test";
import assert from "node:assert/strict";
import { CLI, buildPointer, fetchRoster, routeWake, type RosterRead } from "../src/watch/dispatch.ts";
import type { Wake } from "../src/watch/decide.ts";

// The presence roster IS the dispatch table (spec Part B): roster-present → the holder answers,
// roster-absent → spawn. This makes two-writers-on-one-seat structurally unreachable rather than
// guarded against — watch never starts a second session on an occupied seat.

const SELF = "cc/confident-pasteur-d734d6";
const held = (...seats: string[]): RosterRead => ({ reachable: true, seats: new Set(seats) });
const noButler: RosterRead = { reachable: false, seats: new Set() };

const wakes: Wake[] = [
  { file: "julian.800-817.json", from: "julian" },
  { file: "julian.818.json", from: "julian" },
];

test("a seat somebody is holding is left for them — no spawn", () => {
  const r = routeWake(SELF, held(SELF, "julian"), wakes);
  assert.equal(r.kind, "await");
  assert.equal(r.kind === "await" && r.seat, SELF);
});

// Gate 13. `watch` knows the seat is HELD, not that anyone is reading it. A line claiming
// delivery asserts a fact not in evidence — strictly worse than the 668s incident, where at
// least nothing claimed the mention had been picked up.
test("the roster-present log line names the duty and NEVER claims delivery", () => {
  const r = routeWake(SELF, held(SELF), wakes);
  assert.equal(r.line, `awaiting ${SELF} (holder owns the poll)`);
  assert.equal(/deliver/i.test(r.line), false, "watch cannot observe whether the holder looks");
});

test("a seat nobody holds is spawned for", () => {
  const r = routeWake(SELF, held("julian"), wakes);
  assert.equal(r.kind, "spawn");
});

// No butler, therefore no live sessions connected through one — always-spawn matches the state
// of the world, and the line has to distinguish "nobody holds this seat" from "I could not ask".
test("an empty roster spawns, and says why", () => {
  const r = routeWake(SELF, held(), wakes);
  assert.equal(r.kind, "spawn");
  assert.match(r.line, /spawn/);
  assert.match(r.line, /roster/);
});

// Three reasons to spawn, all routing the same way, none collapsed into another. The spec asks
// --dry-run to tell "nobody holds this seat" from "I could not reach the butler to ask"; running
// the e2e against a reachable, genuinely empty butler printed "roster empty or unreachable",
// which is precisely the conflation the spec forbade.
test("the three spawn reasons stay distinguishable", () => {
  const cannotAsk = routeWake(SELF, noButler, wakes);
  const emptyRoster = routeWake(SELF, held(), wakes);
  const otherSeats = routeWake(SELF, held("julian"), wakes);
  const lines = [cannotAsk.line, emptyRoster.line, otherSeats.line];
  assert.equal(new Set(lines).size, 3, lines.join(" | "));
  assert.match(cannotAsk.line, /could not ask/);
  assert.match(emptyRoster.line, /nobody is connected/);
  assert.match(otherSeats.line, /not in roster/);
});

test("fetchRoster returns an empty set when no butler is configured", async () => {
  const r = await fetchRoster(null);
  assert.equal(r.reachable, false, "no butler configured means we never got to ask");
  assert.deepEqual([...r.seats], []);
});

test("fetchRoster returns an empty set when the butler is unreachable", async () => {
  // Port 1 is reliably closed; the point is that failure is DEFINED, not thrown.
  const r = await fetchRoster("http://127.0.0.1:1", 200);
  assert.equal(r.reachable, false);
  assert.deepEqual([...r.seats], []);
});

// The pointer half of gate 5: the session must know every door it was called to.
test("the pointer names the record dir and EVERY waking file with its sender", () => {
  const p = buildPointer("/rec/homepage.zettel", SELF, wakes);
  assert.match(p, /\/rec\/homepage\.zettel/);
  assert.match(p, /julian\.800-817\.json/);
  assert.match(p, /julian\.818\.json/);
  assert.ok(p.includes(SELF));
});

// The commands in the pointer must be RUNNABLE. There is no `zettel` binary on this machine —
// the package declares a bin but nothing links it — so a pointer saying "zettel read ..." briefs
// the session to run a command that does not exist, and the matching allowlist permits only that
// same non-existent command. Caught by Task 7 step 6 before any real spawn.
test("the pointer's read and reply commands are the CLI's REAL invocation, not a bare `zettel`", () => {
  const p = buildPointer("/rec", SELF, [wakes[0]!]);
  assert.ok(p.includes(`${CLI} read /rec`), "read command must be runnable as written");
  assert.ok(p.includes(`${CLI} reply /rec`), "reply command must be runnable as written");
  assert.match(p, /CLAUDE\.md/);
  assert.equal(/^\s*zettel /m.test(p), false, "no bare `zettel` command — that binary does not exist");
});

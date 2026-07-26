import { test } from "node:test";
import assert from "node:assert/strict";
import { buildPointer, fetchRoster, routeWake } from "../src/watch/dispatch.ts";
import type { Wake } from "../src/watch/decide.ts";

// The presence roster IS the dispatch table (spec Part B): roster-present → the holder answers,
// roster-absent → spawn. This makes two-writers-on-one-seat structurally unreachable rather than
// guarded against — watch never starts a second session on an occupied seat.

const SELF = "cc/confident-pasteur-d734d6";
const wakes: Wake[] = [
  { file: "julian.800-817.json", from: "julian" },
  { file: "julian.818.json", from: "julian" },
];

test("a seat somebody is holding is left for them — no spawn", () => {
  const r = routeWake(SELF, new Set([SELF, "julian"]), wakes);
  assert.equal(r.kind, "await");
  assert.equal(r.kind === "await" && r.seat, SELF);
});

// Gate 13. `watch` knows the seat is HELD, not that anyone is reading it. A line claiming
// delivery asserts a fact not in evidence — strictly worse than the 668s incident, where at
// least nothing claimed the mention had been picked up.
test("the roster-present log line names the duty and NEVER claims delivery", () => {
  const r = routeWake(SELF, new Set([SELF]), wakes);
  assert.equal(r.line, `awaiting ${SELF} (holder owns the poll)`);
  assert.equal(/deliver/i.test(r.line), false, "watch cannot observe whether the holder looks");
});

test("a seat nobody holds is spawned for", () => {
  const r = routeWake(SELF, new Set(["julian"]), wakes);
  assert.equal(r.kind, "spawn");
});

// No butler, therefore no live sessions connected through one — always-spawn matches the state
// of the world, and the line has to distinguish "nobody holds this seat" from "I could not ask".
test("an empty roster spawns, and says why", () => {
  const r = routeWake(SELF, new Set(), wakes);
  assert.equal(r.kind, "spawn");
  assert.match(r.line, /spawn/);
  assert.match(r.line, /roster/);
});

test("the two spawn reasons are distinguishable — unreachable is not the same as absent", () => {
  const unreachable = routeWake(SELF, new Set(), wakes);
  const absent = routeWake(SELF, new Set(["julian"]), wakes);
  assert.notEqual(unreachable.line, absent.line);
});

test("fetchRoster returns an empty set when no butler is configured", async () => {
  assert.deepEqual([...(await fetchRoster(null))], []);
});

test("fetchRoster returns an empty set when the butler is unreachable", async () => {
  // Port 1 is reliably closed; the point is that failure is DEFINED, not thrown.
  assert.deepEqual([...(await fetchRoster("http://127.0.0.1:1", 200))], []);
});

// The pointer half of gate 5: the session must know every door it was called to.
test("the pointer names the record dir and EVERY waking file with its sender", () => {
  const p = buildPointer("/rec/homepage.zettel", SELF, wakes);
  assert.match(p, /\/rec\/homepage\.zettel/);
  assert.match(p, /julian\.800-817\.json/);
  assert.match(p, /julian\.818\.json/);
  assert.ok(p.includes(SELF));
});

test("the pointer tells the session to read and reply through the CLI, not to guess", () => {
  const p = buildPointer("/rec", SELF, [wakes[0]!]);
  assert.match(p, /zettel read/);
  assert.match(p, /zettel reply/);
  assert.match(p, /CLAUDE\.md/);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { CLI, fetchRoster, routeWake, type RosterRead } from "../src/watch/dispatch.ts";
import { buildPointer } from "../src/summon.ts";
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
  assert.equal(r.line, `awaiting ${SELF} (holder owns the poll) [julian.800-817.json from julian, julian.818.json from julian]`);
  assert.equal(/deliver/i.test(r.line), false, "watch cannot observe whether the holder looks");
});

test("a seat nobody holds routes to unheld", () => {
  const r = routeWake(SELF, held("julian"), wakes);
  assert.equal(r.kind, "unheld");
});

// No butler, therefore no live sessions connected through one — "nobody holds this seat" matches
// the state of the world, and the line has to say what the human is now on the hook for.
test("an empty roster names the seat and asks for a hand summons", () => {
  const r = routeWake(SELF, held(), wakes);
  assert.equal(r.kind, "unheld");
  assert.match(r.line, /no holder for/);
  assert.ok(r.line.includes(SELF));
  assert.match(r.line, /summon by hand/);
});

// Every wake carries its files, on BOTH branches. This is what a human needs to act on: the line
// is now the verb's entire output, so a file missing from it is a summons that reaches nobody.
test("the line names every file that woke it", () => {
  const r = routeWake(SELF, held(), wakes);
  for (const w of wakes) assert.ok(r.line.includes(w.file), `${w.file} missing from: ${r.line}`);
});

// Three reasons to be unheld, all routing the same way, none collapsed into another. Row 4's e2e
// caught this conflated once — the code printed "roster empty or unreachable" against a butler that
// was reachable and genuinely empty — and the first draft of the 2026-07-28 descope dropped the
// distinction a second time by leaving the line no slot for it. Restored on Julian's call.
//
// Asserted on the LINE, not on `RosterRead`, and that is the whole point of the gate: the type
// carrying `reachable` proves nothing about what an operator can see. A version that pins only the
// data passes happily while the log says the same thing in all three states — which is exactly the
// state this test was reintroduced to make impossible.
test("the three unheld reasons stay distinguishable IN THE LINE", () => {
  const cannotAsk = routeWake(SELF, noButler, wakes);
  const emptyRoster = routeWake(SELF, held(), wakes);
  const otherSeats = routeWake(SELF, held("julian"), wakes);
  const lines = [cannotAsk.line, emptyRoster.line, otherSeats.line];

  assert.equal(new Set(lines).size, 3, `all three must read differently: ${lines.join(" | ")}`);
  assert.match(cannotAsk.line, /could not ask/);
  assert.match(emptyRoster.line, /roster reachable and empty/);
  assert.match(otherSeats.line, /other seats connected, not this one/);

  // Every one of them is still a summons a human can act on — the reason is added to the
  // instruction, never substituted for it.
  for (const l of lines) {
    assert.match(l, /no holder for/);
    assert.match(l, /summon by hand/);
    for (const w of wakes) assert.ok(l.includes(w.file), `${w.file} must survive the parenthetical: ${l}`);
  }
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
  const p = buildPointer({ dir: "/rec/homepage.zettel", seat: SELF, butler: null, summons: { kind: "txns", wakes } });
  assert.match(p, /\/rec\/homepage\.zettel/);
  assert.match(p, /julian\.800-817\.json/);
  assert.match(p, /julian\.818\.json/);
  assert.ok(p.includes(SELF));
});

// The commands in the pointer must be RUNNABLE. There is no `zettel` binary on this machine —
// the package declares a bin but nothing links it — so a pointer saying "zettel read ..." briefs
// the session to run a command that does not exist, and the matching allowlist permits only that
// same non-existent command. Caught by Task 7 step 6 before any real spawn.
//
// The CLAUDE.md assertion this test used to carry is GONE, not relaxed: the rewritten pointer
// never mentions CLAUDE.md by design (a stranger's `npx zettel` install has neither a repo nor
// that file), and summon.test.ts pins the negative directly.
test("the pointer's read and answer commands are the CLI's REAL invocation, not a bare `zettel`", () => {
  const p = buildPointer({ dir: "/rec", seat: SELF, butler: null, summons: { kind: "txns", wakes: [wakes[0]!] } });
  assert.ok(p.includes(`${CLI} read /rec`), "read command must be runnable as written");
  assert.ok(p.includes(`${CLI} answer /rec`), "answer command must be runnable as written");
  assert.equal(/^\s*zettel /m.test(p), false, "no bare `zettel` command — that binary does not exist");
});

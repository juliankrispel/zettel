// @vitest-environment jsdom
import { expect, test } from "vitest";
import { turnsOf } from "./turns.ts";

const reply = (author: string, handle: string) =>
  ({ author, handle, text: "x", blocks: [], reactions: [], deleted: false }) as never;

const times = new Map([["a", 1000], ["b", 2000]]);
const timeOf = (h: string) => times.get(h);

test("a speaker's name prints once, on first appearance — not once per run", () => {
  const turns = turnsOf([
    reply("nik", "a"),
    reply("archivist", "b"),
    reply("nik", "c"),
  ], timeOf);
  expect(turns.map((t) => t.showName)).toEqual([true, true, false]);
});

test("consecutive turns by one speaker are one run", () => {
  const turns = turnsOf([
    reply("nik", "a"),
    reply("nik", "b"),
    reply("archivist", "c"),
    reply("nik", "d"),
  ], timeOf);
  expect(turns.map((t) => t.startsRun)).toEqual([true, false, true, true]);
  // ...and the run's second turn prints no name either, because nik already appeared.
  expect(turns.map((t) => t.showName)).toEqual([true, false, true, false]);
});

test("times come from the lookup, and an unclaimed one stays undefined", () => {
  const turns = turnsOf([reply("nik", "a"), reply("nik", "zzz")], timeOf);
  expect(turns.map((t) => t.time)).toEqual([1000, undefined]);
});

// A retracted turn still occupies its place in the conversation: dropping it here would silently
// merge the speakers on either side of it into one run that never happened.
test("a deleted reply is kept, and still breaks a run", () => {
  const replyData = reply("archivist", "b") as any;
  const gone = { ...replyData, deleted: true } as never;
  const turns = turnsOf([reply("nik", "a"), gone, reply("nik", "c")], timeOf);
  expect(turns).toHaveLength(3);
  expect(turns.map((t) => t.startsRun)).toEqual([true, true, true]);
});

test("an empty conversation is an empty list, not a throw", () => {
  expect(turnsOf([], timeOf)).toEqual([]);
});

// A DAY RULE GOES BETWEEN DAYS, SO THE FIRST TURN NEVER CARRIES ONE (Julian, 2026-09-09).
// Spec §5 says "day rules ... BETWEEN days", and a rule above the first turn is not between
// anything: it stacked a second hairline three pixels under the passage header's own. The date is
// not lost -- that turn still prints its own time.
test("a day rule goes between days: the first turn carries none, a new day does", () => {
  const DAY1 = Date.UTC(2026, 8, 1, 10, 0, 0); // Tuesday 1 September
  const DAY1_LATER = Date.UTC(2026, 8, 1, 22, 0, 0);
  const DAY2 = Date.UTC(2026, 8, 2, 9, 0, 0); // Wednesday 2 September
  const withTimes = new Map([["a", DAY1], ["b", DAY1_LATER], ["c", DAY2]]);
  const turns = turnsOf(
    [reply("nik", "a"), reply("archivist", "b"), reply("nik", "c")],
    (h) => withTimes.get(h),
    DAY2, // "now" -- so DAY2's label resolves to "Today" and DAY1's does not
  );
  // The third turn's "Today" is the assertion that matters: suppressing the FIRST label must not
  // suppress the ones that are genuinely between days.
  expect(turns.map((t) => t.dayLabel)).toEqual([undefined, undefined, "Today"]);
});

// A turn whose time never resolves (the idKey-bridge trap, times.ts) must not be mistaken for a
// day boundary, and must not reset which day the NEXT known turn is compared against.
test("an unresolved time carries no dayLabel and does not disturb day tracking for later turns", () => {
  const DAY1 = Date.UTC(2026, 8, 1, 10, 0, 0);
  const times = new Map([["a", DAY1], ["c", DAY1]]);
  const turns = turnsOf(
    [reply("nik", "a"), reply("nik", "zzz"), reply("nik", "c")],
    (h) => times.get(h),
    DAY1,
  );
  expect(turns.map((t) => t.dayLabel)).toEqual([undefined, undefined, undefined]);
});

// The day is SEEDED by the first turn that has a time, not by index 0 -- otherwise a conversation
// whose first turn has no resolved time would draw a rule above its second turn, which is the same
// double-line defect one turn further down.
test("an unresolved FIRST turn still seeds the day, so the next turn draws no rule", () => {
  const DAY1 = Date.UTC(2026, 8, 1, 10, 0, 0);
  const DAY2 = Date.UTC(2026, 8, 2, 9, 0, 0);
  const times = new Map([["b", DAY1], ["c", DAY2]]);
  const turns = turnsOf(
    [reply("nik", "zzz"), reply("nik", "b"), reply("nik", "c")],
    (h) => times.get(h),
    DAY2,
  );
  // "b" is the first turn anyone can date, so it seeds and draws nothing; "c" is a real boundary.
  expect(turns.map((t) => t.dayLabel)).toEqual([undefined, undefined, "Today"]);
});

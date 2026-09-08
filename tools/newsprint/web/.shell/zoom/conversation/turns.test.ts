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

// Spec §5: day rules sit "between days" -- a hairline reading the day, before the first turn of
// each calendar day. The very first turn overall also gets one: with no rule at all a reader who
// opens a single-day thread would never learn what day it happened on.
test("the first turn of each day carries a dayLabel; a same-day turn carries none", () => {
  const DAY1 = Date.UTC(2026, 8, 1, 10, 0, 0); // Tuesday 1 September
  const DAY1_LATER = Date.UTC(2026, 8, 1, 22, 0, 0);
  const DAY2 = Date.UTC(2026, 8, 2, 9, 0, 0); // Wednesday 2 September
  const withTimes = new Map([["a", DAY1], ["b", DAY1_LATER], ["c", DAY2]]);
  const turns = turnsOf(
    [reply("nik", "a"), reply("archivist", "b"), reply("nik", "c")],
    (h) => withTimes.get(h),
    DAY2, // "now" -- so DAY2's label resolves to "Today" and DAY1's does not
  );
  expect(turns.map((t) => t.dayLabel)).toEqual(["Tuesday 1 September", undefined, "Today"]);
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
  expect(turns.map((t) => t.dayLabel)).toEqual(["Today", undefined, undefined]);
});

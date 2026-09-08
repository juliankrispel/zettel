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

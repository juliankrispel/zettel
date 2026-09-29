// The ranking, asserted as claims rather than as a snapshot of one ordering. Each test is a
// sentence from the board; if the numbers move, the sentence that moved is named.
import { expect, test } from "vitest";
import { findRows, recordsReached, type FindCandidate } from "./find-rank.ts";

const record = (name: string, order: number): FindCandidate =>
  ({ kind: "record", key: name, text: name, where: `${order + 1} passages`, here: false, order });
const passage = (text: string, here = true): FindCandidate =>
  ({ kind: "passage", key: `b-${text.slice(0, 4)}`, text, where: "Insulin", here });
const conversation = (text: string, owed: boolean, here = true): FindCandidate =>
  ({ kind: "conversation", key: `t-${text.slice(0, 4)}`, text, where: "Insulin", here, owed });
// `staff` AND `place` CANDIDATE HELPERS STOOD HERE UNTIL 2026-09-28. Both kinds retired with the
// staff page (board row 180): a `staff` row addressed an agent seat and a `place` row was that page
// itself, and neither had anywhere left to go. The claims they carried -- every kind is findable,
// and a kind that belongs to no record is found by name but never offered unasked -- are asserted
// below against `act`, which is the surviving kind with exactly those properties.
const act = (text: string): FindCandidate =>
  ({ kind: "act", key: "new-record", text, where: "make one and open it", here: false });

test("nothing typed is the record list, in activity order — the sidebar, under ⌘P", () => {
  const rows = findRows("", [passage("A half-life of minutes"), record("Insulin", 0), record("Glycogen notes", 1)]);
  expect(rows.map((row) => row.key)).toEqual(["Insulin", "Glycogen notes"]);
  expect(rows.every((row) => row.at === -1)).toBe(true);
});

test("a passage in the record being read beats a record you have not opened since June", () => {
  const rows = findRows("half", [record("Half-lives and dosing", 40), passage("It has a short half-life", true)]);
  expect(rows[0]?.kind).toBe("passage");
  expect(rows[1]?.kind).toBe("record");
});

test("...and the same passage in another record does not", () => {
  const rows = findRows("half", [record("Half-lives and dosing", 0), passage("It has a short half-life", false)]);
  expect(rows[0]?.kind).toBe("record");
});

test("the first letters of a word beat the middle of one", () => {
  const rows = findRows("half", [passage("on behalf of the liver"), passage("a half-life of minutes")]);
  expect(rows[0]?.text).toBe("a half-life of minutes");
  expect(rows[0]?.at).toBe(2);
});

test("a conversation waiting on you rises within its record, and never drags another record over it", () => {
  const here = findRows("half", [conversation("the half-life figure", false), conversation("half of the dose", true)]);
  expect(here[0]?.owed).toBe(true);
  const across = findRows("half", [conversation("the half-life figure", true, false), passage("a half-life of minutes")]);
  expect(across[0]?.kind).toBe("passage");
});

test("every kind can be found, and a row carries where its match is", () => {
  const rows = findRows("arch", [act("Archive this record"), passage("the archivist rewrote this")]);
  expect(rows.map((row) => row.kind)).toContain("act");
  expect(rows.map((row) => row.kind)).toContain("passage");
  expect(rows.every((row) => row.length === 4)).toBe(true);
});

test("equal scores keep the order they arrived in, so the list does not shuffle between keystrokes", () => {
  const same = [passage("half one"), passage("half two"), passage("half three")];
  expect(findRows("half", same).map((row) => row.text)).toEqual(["half one", "half two", "half three"]);
});

test("a matchless query is an empty list, never the whole record list", () => {
  expect(findRows("zzz", [record("Insulin", 0), passage("a half-life")])).toEqual([]);
});

test("the count line names records, not rows", () => {
  const rows = findRows("half", [passage("a half-life"), conversation("half the dose", false), record("Half-lives and dosing", 0)]);
  expect(recordsReached(rows)).toBe(2);
});

test("a verb is findable by name, and never outranks the passage in front of you", () => {
  expect(findRows("new", [act("New record")]).map((row) => row.kind)).toEqual(["act"]);
  // `here` is what a verb can never have, so a passage in the open record wins on locality
  // alone — the ordering claim holds without the kind weights doing any of the work.
  const passageHere: FindCandidate = { kind: "passage", key: "b", text: "a new dose", where: "Insulin", here: true };
  expect(findRows("new", [act("New record"), passageHere])[0]?.kind).toBe("passage");
});

test("nothing typed is still only the records — a verb is found by name, never offered unasked", () => {
  expect(findRows("", [act("New record"), record("Insulin", 0)]).map((row) => row.kind)).toEqual(["record"]);
});

test("an archived record is found by name and never offered unasked", () => {
  const away: FindCandidate = { kind: "record", key: "relay", text: "Relay design", where: "archived", here: false, archived: true, order: 0 };
  const live: FindCandidate = { kind: "record", key: "insulin", text: "Insulin", where: "on this host", here: false, order: 1 };
  // Nothing typed: the default list is what you are working on.
  expect(findRows("", [away, live]).map((row) => row.key)).toEqual(["insulin"]);
  // Typed: it is there, and its line says where it went.
  expect(findRows("relay", [away, live]).map((row) => row.key)).toEqual(["relay"]);
  expect(findRows("relay", [away, live])[0]?.where).toBe("archived");
});

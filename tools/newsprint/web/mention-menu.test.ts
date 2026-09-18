import { expect, test } from "vitest";
import {
  initialOf,
  matchingMentionSeats,
  mentionableFrom,
  menuPlacement,
  type MentionableSeat,
} from "./mention-menu.ts";

const present = (...seats: string[]): MentionableSeat[] =>
  seats.map((seat) => ({ seat, present: true }));

test("mention matching filters, ranks full names and readable tails, and has no artificial cap", () => {
  const roster = present("advisor/claude", "cc/foo", "cc/fresh-watch", ...Array.from(
    { length: 12 },
    (_, index) => `cc/agent-${index}`,
  ));
  expect(matchingMentionSeats(roster, "fresh").map((seat) => seat.seat))
    .toEqual(["cc/fresh-watch"]);
  expect(matchingMentionSeats(roster, "cc/").every((seat) => seat.seat.startsWith("cc/")))
    .toBe(true);
  expect(matchingMentionSeats(roster, "")).toHaveLength(roster.length);
});

test("mentionableFrom lists roster seats alphabetically", () => {
  const got = mentionableFrom(["cc/zeta", "advisor/board"], [], [], "julian");
  expect(got.map((seat) => seat.seat)).toEqual(["advisor/board", "cc/zeta"]);
  expect(got.every((seat) => seat.present)).toBe(true);
});

test("mentionableFrom keeps a working seat reachable after its watcher disconnects", () => {
  expect(mentionableFrom(["cc/live"], ["cc/working"], [], "julian")).toEqual([
    { seat: "cc/live", present: true },
    { seat: "cc/working", present: false },
  ]);
});

test("mentionableFrom offers a granted seat before its first write", () => {
  expect(mentionableFrom([], [], [], "julian", ["archivist/claude"]))
    .toEqual([{ seat: "archivist/claude", present: false }]);
});

test("mentionableFrom offers record authors, absent unless live", () => {
  // The ruling on testing-colophon Finding 3: a seat that has WRITTEN here is mentionable with
  // autocomplete even when it holds no live connection and no working claim — an MCP-side
  // collaborator must not be undiscoverable in its own record. Send-time already honoured
  // authors; this makes the menu agree with it.
  expect(mentionableFrom(["julian"], [], ["cc/scribe", "julian"], "julian")).toEqual([
    { seat: "cc/scribe", present: false },
  ]);
  expect(mentionableFrom(["cc/scribe"], [], ["cc/scribe"], "julian")).toEqual([
    { seat: "cc/scribe", present: true },
  ]);
});

test("mentionableFrom drops self, even as a record author", () => {
  expect(mentionableFrom(["julian", "cc/newcomer"], [], ["julian"], "julian"))
    .toEqual([{ seat: "cc/newcomer", present: true }]);
  expect(mentionableFrom([], [], [], "julian")).toEqual([]);
});

test("initialOf uses the readable seat tail", () => {
  expect(initialOf("cc/fresh-watch")).toBe("F");
  expect(initialOf("")).toBe("?");
});

test("menuPlacement opens upward when there is room above", () => {
  expect(menuPlacement(400, 420, 187, 800)).toBe("above");
});

test("menuPlacement flips below when the menu would clip off the top", () => {
  expect(menuPlacement(147, 167, 187, 800)).toBe("below");
  expect(menuPlacement(0, 20, 20, 800)).toBe("below");
});

test("menuPlacement picks the side with more room when neither fits", () => {
  expect(menuPlacement(100, 120, 500, 600)).toBe("below");
  expect(menuPlacement(550, 570, 500, 600)).toBe("above");
});


test("equally relevant mentions keep present people first", () => {
  const seats = mentionableFrom(["z/live"], [], ["a/away"], "julian");
  expect(matchingMentionSeats(seats, "").map(row => row.seat)).toEqual(["z/live", "a/away"]);
  expect(matchingMentionSeats(seats, "a").map(row => row.seat)).toEqual(["a/away"]);
});

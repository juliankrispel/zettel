// @vitest-environment jsdom
import { expect, test } from "vitest";
import { Client } from "@zettel/collaboration";
import { registerCommentIsland } from "@zettel/island-comment";
import { readThreads } from "@zettel/marginalia";
import { doc, marker, pid, serialize, text } from "@zettel/model";
import { createTimeLookup, dayKeyOf, dayLabelOf, shortTime } from "./times.ts";

registerCommentIsland();

const seeded = () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), "Insulin is a hormone.")));
  const client = new Client("julian", base);
  const thread = client.comment(1, 8, "test", 1_785_000_000_000).handle;
  client.replyMarkdown(thread, "First", "test", 1_785_000_100_000);
  client.replyMarkdown(thread, "Second", "test", 1_785_000_200_000);
  return { client, thread };
};

// THE POINT OF THIS TEST. The handle is `counter.base64(agent)`; the index is keyed
// `agent:counter`. A lookup that skips `idKey(parsePositionId(handle))` returns undefined for
// every turn, which renders as "time unclaimed" and reads like missing data, not a defect.
test("a reply handle resolves to the time its envelope claimed", () => {
  const { client, thread } = seeded();
  const lookup = createTimeLookup();
  lookup.refresh(client.files());
  const replies = readThreads(client.doc).find((t) => t.handle === thread)!.replies;
  expect(replies).toHaveLength(2);
  expect(lookup.of(replies[0]!.handle)).toBe(1_785_000_100_000);
  expect(lookup.of(replies[1]!.handle)).toBe(1_785_000_200_000);
});

test("an unknown handle is undefined, not a throw or a zero", () => {
  const lookup = createTimeLookup();
  lookup.refresh([]);
  expect(lookup.of("999.bm9ib2R5")).toBeUndefined();
});

test("a malformed handle is undefined rather than an exception", () => {
  const lookup = createTimeLookup();
  lookup.refresh([]);
  expect(lookup.of("not-a-handle")).toBeUndefined();
});

test("shortTime is a short relative string, and unclaimed time says so", () => {
  const now = 1_785_000_300_000;
  expect(shortTime(now - 2 * 60 * 60 * 1000, now)).toMatch(/2h/);
  expect(shortTime(undefined, now)).toBe("time unclaimed");
});

// Spec §5: day rules read "Tuesday 2 September" / "Today" -- weekday, then bare day-of-month,
// then month name, no comma and no year. `Intl`'s own en-US long form reads "Tuesday, September
// 2", which is the WRONG order for this spec, so dayLabelOf assembles the three parts itself
// rather than trusting a locale formatter's ordering.
test("dayLabelOf names the weekday, day and month -- in that order, no comma", () => {
  // 2026-09-01 is a Tuesday (UTC).
  const tuesday = Date.UTC(2026, 8, 1, 12, 0, 0);
  expect(dayLabelOf(tuesday, tuesday)).toBe("Today");
  const laterSameDay = Date.UTC(2026, 8, 1, 23, 59, 0);
  expect(dayLabelOf(tuesday, laterSameDay)).toBe("Today");
  const differentDayNow = Date.UTC(2026, 8, 4, 9, 0, 0);
  expect(dayLabelOf(tuesday, differentDayNow)).toBe("Tuesday 1 September");
});

test("dayKeyOf groups times within the same UTC calendar day and separates different ones", () => {
  const morning = Date.UTC(2026, 8, 2, 0, 30, 0);
  const night = Date.UTC(2026, 8, 2, 23, 30, 0);
  const nextDay = Date.UTC(2026, 8, 3, 0, 30, 0);
  expect(dayKeyOf(morning)).toBe(dayKeyOf(night));
  expect(dayKeyOf(morning)).not.toBe(dayKeyOf(nextDay));
});

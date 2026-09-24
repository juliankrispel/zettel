import { expect, test } from "vitest";
import { doc, marker, text, pid } from "./index.js";
import { serialize, deserialize } from "./serialize.js";

// ROW 173. The same document must serialize to the same bytes whatever path derived it.
//
// Today it does not: replaying a record whole, and replaying a prefix then applying the tail onto
// that state, produce identical documents — every character matching by id, liveness and order —
// in different bytes, because adjacent text runs coalesce differently. Two things already compare
// those bytes: the reading token in `structured-writes.ts`, whose refusal tells the user to "read
// again", and `zettel init`'s receipt digest, which is the replica identity agents are told to
// quote. A check whose remedy is "read again" must never be able to fail on a correct read.

const runsOf = (json: string) => (JSON.parse(json) as { runs: { kind: string; text?: string }[] }).runs;

test("adjacent text runs with equal attrs and contiguous ids serialize as one run", () => {
  const split = doc(
    marker(pid("a", 0), "paragraph"),
    text(pid("a", 1), "Hello"),
    text(pid("a", 6), " world"),
  );
  const whole = doc(
    marker(pid("a", 0), "paragraph"),
    text(pid("a", 1), "Hello world"),
  );
  expect(serialize(split)).toBe(serialize(whole));
  const texts = runsOf(serialize(split)).filter((r) => r.kind === "text");
  expect(texts).toHaveLength(1);
  expect(texts[0]!.text).toBe("Hello world");
});

test("a NON-contiguous pair is never merged, however alike", () => {
  // Same attrs, same agent, but a gap in the id space: these are different characters and
  // merging them would invent a span that never existed.
  const gapped = doc(
    marker(pid("a", 0), "paragraph"),
    text(pid("a", 1), "Hello"),
    text(pid("a", 99), " world"),
  );
  expect(runsOf(serialize(gapped)).filter((r) => r.kind === "text")).toHaveLength(2);
});

test("runs from different agents are never merged", () => {
  const twoSeats = doc(
    marker(pid("a", 0), "paragraph"),
    text(pid("a", 1), "Hello"),
    text(pid("b", 1), " world"),
  );
  expect(runsOf(serialize(twoSeats)).filter((r) => r.kind === "text")).toHaveLength(2);
});

test("coalescing survives a deserialize round trip", () => {
  const split = doc(
    marker(pid("a", 0), "paragraph"),
    text(pid("a", 1), "Hello"),
    text(pid("a", 6), " world"),
  );
  const once = serialize(split);
  expect(serialize(deserialize(once))).toBe(once);
});

test("a marker between two text runs keeps them apart", () => {
  const interrupted = doc(
    marker(pid("a", 0), "paragraph"),
    text(pid("a", 1), "Hello"),
    marker(pid("a", 6), "paragraph"),
    text(pid("a", 7), "world"),
  );
  expect(runsOf(serialize(interrupted)).filter((r) => r.kind === "text")).toHaveLength(2);
});

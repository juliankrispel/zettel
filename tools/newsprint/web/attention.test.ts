import { describe, expect, test } from "vitest";
import {
  buildAttention,
  claimedSpanLabel,
  createArrivalLog,
  entrySummary,
  type ArrivalEvent,
} from "./attention.ts";

const txn = (file: string, seat: string, claimedTime?: number): ArrivalEvent =>
  claimedTime === undefined ? { kind: "txn", file, seat } : { kind: "txn", file, seat, claimedTime };

const feed = (events: readonly ArrivalEvent[], reader: string | null = null, watermark = -1) =>
  buildAttention(events, { reader, watermark });

describe("pin 1: the feed orders by arrival, never by claimed time", () => {
  // The failure this exists to stop is specific: an agent works offline, merges its
  // transactions in later, and its claimed timestamps are older than everything already in
  // the record. Sorted by claim, that work lands at the BOTTOM of the feed -- buried exactly
  // when it is the most surprising thing that has happened. Arrival order floats it.
  test("a late-merged transaction with an old claim is newest in the feed, not buried", () => {
    const model = feed([
      txn("a.1.json", "julian", 5_000_000),
      txn("b.1.json", "cc/codex", 9_000_000),
      txn("c.1.json", "import/html", 1_000), // claims to be the oldest thing in the record
    ]);

    expect(model.entries.map((e) => e.id)).toEqual(["c.1.json", "b.1.json", "a.1.json"]);
    expect(model.entries[0]?.seat).toBe("import/html");
  });

  test("the claimed time survives as a label on the entry", () => {
    const model = feed([txn("a.1.json", "julian", 5_000_000)]);
    expect(model.entries[0]?.claimedFirst).toBe(5_000_000);
  });

  test("frames with no claimed time at all still order and still coalesce", () => {
    const model = feed([txn("a.1.json", "julian"), txn("a.2.json", "julian"), txn("b.1.json", "cc/codex")]);
    expect(model.entries.map((e) => e.id)).toEqual(["b.1.json", "a.1.json"]);
    expect(model.entries[1]?.count).toBe(2);
    expect(claimedSpanLabel(model.entries[1]!)).toBeNull();
  });
});

describe("pin 2: coalesce by burst, and do not grow a summarizer", () => {
  test("consecutive activity by one seat is one entry carrying a count", () => {
    const model = feed([
      txn("codex.1.json", "cc/codex", 1_000),
      txn("codex.2.json", "cc/codex", 61_000),
      txn("codex.3.json", "cc/codex", 121_000),
    ]);

    expect(model.entries).toHaveLength(1);
    expect(model.entries[0]?.count).toBe(3);
    expect(entrySummary(model.entries[0]!)).toBe("cc/codex · 3 revisions · 2m");
  });

  test("a change of seat breaks the burst", () => {
    const model = feed([
      txn("codex.1.json", "cc/codex"),
      txn("julian.1.json", "julian"),
      txn("codex.2.json", "cc/codex"),
    ]);
    expect(model.entries.map((e) => [e.seat, e.count])).toEqual([
      ["cc/codex", 1],
      ["julian", 1],
      ["cc/codex", 1],
    ]);
  });

  // The whole point of the widget is that N agents do not out-shout one reader. One seat
  // writing 9 times must cost one row, not 9.
  test("nine revisions by one seat cost one row", () => {
    const events = Array.from({ length: 9 }, (_, i) => txn(`codex.${i}.json`, "cc/codex"));
    const model = feed(events);
    expect(model.entries).toHaveLength(1);
    expect(entrySummary(model.entries[0]!)).toBe("cc/codex · 9 revisions");
  });

  // This is a REFUSAL, not an unimplemented feature. The expansion rows are the block-memoir
  // rows (Margin rung 2) and the memoir does not exist. If this ever flips to true, the memoir
  // had better be what flipped it -- if some other summarizer did, this feed is now the second
  // place transactions get folded, which is the defect the Store exists to prevent.
  test("no entry claims to be expandable while the block memoir is unbuilt", () => {
    const model = feed([txn("a.1.json", "julian"), txn("a.2.json", "julian"), txn("b.1.json", "cc/codex")]);
    expect(model.entries.every((e) => !e.expandable)).toBe(true);
  });

  test("a burst under a second claims no span rather than a fake one", () => {
    const model = feed([txn("a.1.json", "julian", 1_000), txn("a.2.json", "julian", 1_400)]);
    expect(claimedSpanLabel(model.entries[0]!)).toBeNull();
    expect(entrySummary(model.entries[0]!)).toBe("julian · 2 revisions");
  });
});

describe("mentions are never folded into somebody else's burst", () => {
  test("a mention of the reader breaks the burst and is flagged", () => {
    const model = feed(
      [
        txn("codex.1.json", "cc/codex"),
        { kind: "mention", file: "codex.2.json", seat: "cc/codex", to: "agent/session-6de777" },
        txn("codex.3.json", "cc/codex"),
      ],
      "agent/session-6de777",
    );

    expect(model.entries.map((e) => [e.id, e.count, e.mentionsYou])).toEqual([
      ["codex.3.json", 1, false],
      ["codex.2.json", 1, true],
      ["codex.1.json", 1, false],
    ]);
  });

  test("a mention of somebody else does not flag the reader and folds normally", () => {
    const model = feed(
      [
        txn("codex.1.json", "cc/codex"),
        { kind: "mention", file: "codex.2.json", seat: "cc/codex", to: "julian" },
      ],
      "agent/session-6de777",
    );
    expect(model.entries).toHaveLength(1);
    expect(model.entries[0]?.mentionsYou).toBe(false);
  });

  test("with no reader seat nothing is addressed to you", () => {
    const model = feed([{ kind: "mention", file: "codex.1.json", seat: "cc/codex", to: "julian" }], null);
    expect(model.entries[0]?.mentionsYou).toBe(false);
  });
});

describe("pin 3: unread is reader-local state, computed and never written", () => {
  const events = [txn("a.1.json", "julian"), txn("b.1.json", "cc/codex"), txn("c.1.json", "import/html")];

  test("a fresh reader has everything unread", () => {
    expect(feed(events).unreadCount).toBe(3);
  });

  test("the watermark is an arrival index, and marking read empties the badge", () => {
    expect(feed(events, null, 0).unreadCount).toBe(2);
    expect(feed(events, null, feed(events).newestArrival).unreadCount).toBe(0);
  });

  // A burst that grows AFTER you read it must come back unread: its last arrival moves past
  // the watermark even though its id -- the first file -- has not changed.
  test("a burst that grows past the watermark becomes unread again", () => {
    const before = feed([txn("codex.1.json", "cc/codex")]);
    expect(before.unreadCount).toBe(1);
    const read = before.newestArrival;
    expect(feed([txn("codex.1.json", "cc/codex")], null, read).unreadCount).toBe(0);

    const grown = feed([txn("codex.1.json", "cc/codex"), txn("codex.2.json", "cc/codex")], null, read);
    expect(grown.entries).toHaveLength(1);
    expect(grown.entries[0]?.id).toBe("codex.1.json"); // same row...
    expect(grown.unreadCount).toBe(1); // ...and it is unread again
  });

  test("unread mentions are counted apart from unread activity", () => {
    const model = feed(
      [
        txn("a.1.json", "julian"),
        { kind: "mention", file: "b.1.json", seat: "cc/codex", to: "agent/session-6de777" },
      ],
      "agent/session-6de777",
    );
    expect(model.unreadCount).toBe(2);
    expect(model.unreadMentions).toBe(1);
  });
});

describe("the arrival log survives a butler restart", () => {
  // The butler's `seenEvents` guard is per-process. Restart it against a populated txns/ and it
  // republishes the whole directory down an open EventSource. Without receiver-side identity
  // the feed doubles.
  test("replayed files are dropped, not appended a second time", () => {
    const log = createArrivalLog();
    expect(log.offer(txn("a.1.json", "julian"))).toBe(true);
    expect(log.offer(txn("b.1.json", "cc/codex"))).toBe(true);
    expect(log.offer(txn("a.1.json", "julian"))).toBe(false);
    expect(log.offer(txn("b.1.json", "cc/codex"))).toBe(false);

    expect(log.events().map((e) => e.file)).toEqual(["a.1.json", "b.1.json"]);
    expect(feed(log.events()).entries).toHaveLength(2);
  });

  test("a replay does not reorder the feed under a reader who already read it", () => {
    const log = createArrivalLog();
    log.offer(txn("a.1.json", "julian"));
    log.offer(txn("b.1.json", "cc/codex"));
    const order = feed(log.events()).entries.map((e) => e.id);

    log.offer(txn("a.1.json", "julian")); // butler restart replays the oldest file last
    expect(feed(log.events()).entries.map((e) => e.id)).toEqual(order);
  });

  // The butler publishes `txn` to everyone and then a targeted `mention` frame per recipient,
  // for the SAME file. That second frame is new information about one write, not a second
  // write, so it must upgrade the row rather than add one.
  test("a mention frame upgrades the txn row for the same file instead of duplicating it", () => {
    const log = createArrivalLog();
    log.offer(txn("codex.1.json", "cc/codex"));
    expect(log.offer({ kind: "mention", file: "codex.1.json", seat: "cc/codex", to: "agent/session-6de777" }))
      .toBe(true);

    expect(log.events()).toHaveLength(1);
    const model = feed(log.events(), "agent/session-6de777");
    expect(model.entries).toHaveLength(1);
    expect(model.entries[0]?.mentionsYou).toBe(true);
    expect(model.unreadMentions).toBe(1);
  });

  test("a repeated mention frame for one file does not re-flag or duplicate", () => {
    const log = createArrivalLog();
    log.offer({ kind: "mention", file: "codex.1.json", seat: "cc/codex", to: "agent/session-6de777" });
    expect(log.offer({ kind: "mention", file: "codex.1.json", seat: "cc/codex", to: "agent/session-6de777" }))
      .toBe(false);
    expect(log.events()).toHaveLength(1);
  });
});

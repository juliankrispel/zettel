import { describe, expect, test } from "vitest";
import {
  buildAttention,
  attentionItemSummary,
  claimedSpanLabel,
  createArrivalLog,
  entrySummary,
  triageAttention,
  unreadThreadMessageCounts,
  type ArrivalEvent,
} from "./attention.ts";

const txn = (file: string, seat: string, claimedTime?: number): ArrivalEvent =>
  claimedTime === undefined ? { kind: "txn", file, seat } : { kind: "txn", file, seat, claimedTime };

const feed = (
  events: readonly ArrivalEvent[],
  reader: string | null = null,
  watermark = -1,
  readFiles: ReadonlySet<string> = new Set(),
) => buildAttention(events, { reader, watermark, readFiles });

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

  // Straight from the live record: exactly one transaction in docs/roadmap.zettel claims
  // `"time": 0`. That is not somebody asserting they wrote in 1970, it is a default value that
  // got serialized. Folded next to a real claim it rendered "cc/codex · 6 revisions ·
  // 29762268m" — a 56-year burst. Claimed times are unverified, so the model must treat a
  // non-positive one as an absence rather than as data.
  test("an epoch claim is treated as unclaimed, not as a 56-year span", () => {
    const now = 1_785_000_000_000;
    const model = feed([txn("a.1.json", "cc/codex", 0), txn("a.2.json", "cc/codex", now)]);

    expect(model.entries[0]?.count).toBe(2);
    expect(model.entries[0]?.claimedFirst).toBe(now); // the 0 never became the burst's start
    expect(claimedSpanLabel(model.entries[0]!)).toBeNull();
    expect(entrySummary(model.entries[0]!)).toBe("cc/codex · 2 revisions");
  });

  test("a lone epoch claim leaves the entry unclaimed rather than dated to 1970", () => {
    const model = feed([txn("a.1.json", "julian", 0)]);
    expect(model.entries[0]?.claimedFirst).toBeUndefined();
    expect(model.entries[0]?.claimedLast).toBeUndefined();
  });

  test("negative and non-finite claims are refused too", () => {
    expect(feed([txn("a.1.json", "julian", -5)]).entries[0]?.claimedFirst).toBeUndefined();
    expect(feed([txn("a.1.json", "julian", Number.NaN)]).entries[0]?.claimedFirst).toBeUndefined();
  });

  // Bursts are folded without consulting the clock (pin 1), so one seat writing twice days
  // apart with nobody else between is legitimately one entry. The label must be able to say
  // that in a unit a human reads, instead of a five-digit minute count.
  test("a long but legitimate span reads in days and hours, not thousands of minutes", () => {
    const base = 1_785_000_000_000;
    const days = feed([txn("a.1.json", "julian", base), txn("a.2.json", "julian", base + 6 * 86_400_000)]);
    expect(claimedSpanLabel(days.entries[0]!)).toBe("6d");

    const hours = feed([txn("b.1.json", "julian", base), txn("b.2.json", "julian", base + 3 * 3_600_000)]);
    expect(claimedSpanLabel(hours.entries[0]!)).toBe("3h");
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

  test("acknowledgement is selective: reading one target does not acknowledge its siblings", () => {
    const readOne = feed(events, null, -1, new Set(["b.1.json"]));
    expect(readOne.unreadCount).toBe(2);
    expect(readOne.unreadItems.map((item) => item.files)).toEqual([
      ["c.1.json"],
      ["a.1.json"],
    ]);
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

describe("backfill from the record", () => {
  // main.ts seeds the log from the record so a fresh tab is not staring at an empty panel while
  // sitting on hundreds of transactions -- the proposal says "the record PLUS the event
  // stream", and wiring only the stream is what made the bell look like nothing had shipped.
  // The seeding call lives in main.ts, which no test can import (fetch/EventSource run at
  // module top level), so these pin its two load-bearing properties at the seam it uses.
  test("seeded history lands below the watermark, so a fresh tab does not claim hundreds unread", () => {
    const history = Array.from({ length: 200 }, (_, i) => txn(`julian.${i}.json`, "julian"));
    const log = createArrivalLog();
    for (const h of history) log.offer(h);
    const watermark = log.events().length - 1; // exactly what seedAttentionFromRecord sets

    expect(feed(log.events(), null, watermark).unreadCount).toBe(0);

    // ...and something arriving afterwards is the only thing that can ring the bell.
    log.offer(txn("cc-codex.1.json", "cc/codex"));
    const after = feed(log.events(), null, watermark);
    expect(after.unreadCount).toBe(1);
    expect(after.entries[0]?.seat).toBe("cc/codex");
  });

  test("one live reply does not drag the thread's read history into its summary or targets", () => {
    const thread = "3385.anVsaWFu";
    const events: ArrivalEvent[] = [
      { kind: "txn", file: "old-comment.json", seat: "julian", activity: "comment", thread },
      { kind: "txn", file: "old-reply.json", seat: "cc/codex", activity: "reply", thread, reply: "10.Y29kZXg" },
      { kind: "txn", file: "live-reply.json", seat: "julian", activity: "reply", thread, reply: "20.anVsaWFu" },
    ];
    const model = feed(events, null, 1);

    expect(model.items[0]?.count).toBe(3); // full provenance is still available
    expect(model.unreadItems[0]).toMatchObject({ count: 1, files: ["live-reply.json"] });
    expect(attentionItemSummary(model.unreadItems[0]!)).toBe("julian · 1 reply");
    expect(model.unreadItems[0]?.targets.map((target) => target.reply)).toEqual(["20.anVsaWFu"]);
    expect(unreadThreadMessageCounts(model)).toEqual(new Map([[thread, 1]]));
    expect(unreadThreadMessageCounts(feed(events, null, 1, new Set(["live-reply.json"])))).toEqual(new Map());
  });

  test("a resolve can need attention without claiming the thread has an unread message", () => {
    const thread = "3385.anVsaWFu";
    const model = feed([
      { kind: "txn", file: "live-resolve.json", seat: "julian", activity: "resolve", thread },
    ]);

    expect(model.unreadItems).toHaveLength(1);
    expect(unreadThreadMessageCounts(model)).toEqual(new Map());
  });

  test("a live arrival for an already-seeded file does not duplicate its row", () => {
    // The SSE stream re-announces transactions the initial GET /doc already returned, so file
    // identity has to absorb that or every boot double-counts the tail of the record.
    const log = createArrivalLog();
    log.offer(txn("julian.1.json", "julian"));
    expect(log.offer(txn("julian.1.json", "julian"))).toBe(false);
    expect(feed(log.events()).entries).toHaveLength(1);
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

describe("kinds never fold into each other", () => {
  const ev = (file: string, seat: string, activity: ArrivalEvent["activity"], thread?: string): ArrivalEvent =>
    thread === undefined ? { kind: "txn", file, seat, activity } : { kind: "txn", file, seat, activity, thread };

  // The complaint that produced this: a record full of conversation read as "N revisions",
  // because comments were folded into the neighbouring run of body edits by the same seat.
  test("one seat's comments do not disappear into their own run of revisions", () => {
    const model = feed([
      ev("j.1.json", "julian", "revision"),
      ev("j.2.json", "julian", "revision"),
      ev("j.3.json", "julian", "comment", "3385.anVsaWFu"),
      ev("j.4.json", "julian", "revision"),
    ]);

    expect(model.entries.map((e) => [e.activity, e.count])).toEqual([
      ["revision", 1],
      ["comment", 1],
      ["revision", 2],
    ]);
    expect(entrySummary(model.entries[1]!)).toBe("julian · 1 comment");
  });

  test("consecutive replies in different threads remain separately addressable", () => {
    const model = feed([
      ev("j.1.json", "julian", "reply", "3385.anVsaWFu"),
      ev("j.2.json", "julian", "reply", "9999.anVsaWFu"),
    ]);
    expect(model.entries).toHaveLength(2);
    expect(model.entries.map((entry) => entry.thread)).toEqual(["9999.anVsaWFu", "3385.anVsaWFu"]);
  });

  test("consecutive replies by one seat in one thread still coalesce", () => {
    const model = feed([
      ev("j.1.json", "julian", "reply", "3385.anVsaWFu"),
      ev("j.2.json", "julian", "reply", "3385.anVsaWFu"),
    ]);
    expect(model.entries).toHaveLength(1);
    expect(entrySummary(model.entries[0]!)).toBe("julian · 2 replies");
    expect(model.entries[0]?.thread).toBe("3385.anVsaWFu");
  });

  test("an event with no stated activity is read as a revision", () => {
    expect(feed([txn("a.1.json", "julian")]).entries[0]?.activity).toBe("revision");
  });
});

describe("thread-grouped attention", () => {
  const thread = "3385.anVsaWFu";
  const event = (
    file: string,
    seat: string,
    activity: ArrivalEvent["activity"],
    target = thread,
  ): ArrivalEvent => ({ kind: "txn", file, seat, activity, thread: target });

  test("alternating activity in one thread costs one attention item without rewriting the feed", () => {
    const model = feed([
      event("j.1.json", "julian", "comment"),
      { ...event("c.1.json", "cc/codex", "reply"), reply: "10.Y2MvY29kZXg" },
      { ...event("j.2.json", "julian", "reply"), reply: "20.anVsaWFu" },
    ]);

    expect(model.entries).toHaveLength(3); // provenance and arrival bursts remain intact
    expect(model.items).toHaveLength(1);
    expect(model.items[0]).toMatchObject({
      thread,
      count: 3,
      seats: ["julian", "cc/codex"],
      activities: [
        { activity: "reply", count: 2 },
        { activity: "comment", count: 1 },
      ],
    });
    expect(attentionItemSummary(model.items[0]!)).toBe("2 collaborators · 2 replies · 1 comment");
    expect(model.unreadCount).toBe(1);
    expect(model.items[0]?.targets.map((target) => target.reply)).toEqual([
      "20.anVsaWFu",
      "10.Y2MvY29kZXg",
      undefined,
    ]);
  });

  test("thread identity is the only cross-burst grouping key", () => {
    const model = feed([
      event("a.json", "julian", "reply", "thread-a"),
      event("b.json", "julian", "reply", "thread-b"),
      { kind: "txn", file: "body.json", seat: "julian", activity: "revision", anchor: "julian:4" },
    ]);
    expect(model.items.map((item) => item.id)).toEqual(["body.json", "thread:thread-b", "thread:thread-a"]);
  });

  test("needs-you leads while other genuinely unread items remain below it", () => {
    const model = feed([
      { ...event("old.json", "julian", "reply", "old-thread") },
      { kind: "txn", file: "body.json", seat: "julian", activity: "revision", anchor: "julian:4" },
      { kind: "mention", file: "mention.json", seat: "cc/codex", to: "me", activity: "reply", thread },
    ], "me", -1, new Set(["old.json"]));
    const triage = triageAttention(model);
    expect(triage.needsYou.map((item) => item.id)).toEqual([`thread:${thread}`]);
    expect(triage.since.map((item) => item.id)).toEqual(["body.json"]);
  });

  test("a mention anywhere in a recent thread promotes the whole thread once", () => {
    const model = feed([
      event("reply.json", "julian", "reply"),
      { kind: "mention", file: "mention.json", seat: "cc/codex", to: "me", activity: "reply", thread },
    ], "me");
    const triage = triageAttention(model);
    expect(triage.needsYou).toHaveLength(1);
    expect(triage.since).toHaveLength(0);
    expect(model.unreadMentions).toBe(1);
  });
});

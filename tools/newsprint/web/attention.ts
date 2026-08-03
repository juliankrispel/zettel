// tools/newsprint/web/attention.ts
//
// The reader-local attention model: what happened in this record, in the order it actually
// reached this reader, coalesced so that N agents do not make the widget noisier than the
// problem it was built to solve.
//
// Three pins hold this module up, and each one is a decision that could have gone the other
// way. They are written down because the wrong choice is the comfortable one in all three.
//
// (1) ARRIVAL ORDER, NEVER CLAIMED TIME. Every frame carries an arrival index assigned when
//     this reader saw it, and that index is the only sort key. `meta.time` is a claim a writer
//     made about its own clock -- `docs/sneakernet-collab.md` says so, and CLAUDE.md repeats it
//     -- so sorting by it buries late-merged offline work at the bottom of the feed precisely
//     when it is the thing you most needed to notice. The claimed time survives as a LABEL on
//     the entry, which is the honest place for an unverified number.
// (2) COALESCE BY BURST, DO NOT SUMMARIZE. Consecutive arrivals from one seat fold into one
//     entry carrying a count. A count is derivable from the stream alone. A *verb* is not: that
//     is the block memoir (Margin rung 2), which does not exist yet, and this module must not
//     grow a second summarizer to fill the gap -- folding transactions in two places is exactly
//     how the editor doc and the Store came to disagree. `expandable` marks where the memoir
//     drops in; until it exists the flag is false and nothing pretends otherwise.
// (3) READING NEVER WRITES. Everything here is derived from the record plus the event stream
//     and kept in reader-local memory. No function in this file appends a transaction, and the
//     unread watermark is an index this reader holds, not a receipt anyone else can observe.

import type { AgentId } from "@zettel/model";
import { activityNoun, type ActivityKind } from "./activity.ts";

/** A frame as it reached this reader. `arrival` is assigned by the receiver, not the sender. */
export interface ArrivalEvent {
  readonly kind: "txn" | "mention";
  /** The transaction filename. Stable, unique per write, and the dedup identity. */
  readonly file: string;
  /** The seat the butler reports as having minted the transaction. */
  readonly seat: AgentId;
  /** Present on `mention` frames: the seat being mentioned. */
  readonly to?: AgentId;
  /** The writer's CLAIMED wall-clock. A label, never a sort key. See pin (1). */
  readonly claimedTime?: number;
  /** What kind of thing this was. Absent is read as a body revision. */
  readonly activity?: ActivityKind;
  /** The thread this belongs to, when it belongs to one. */
  readonly thread?: string;
  /** An `agent:counter` key naming a body position, for scrolling to a revision. */
  readonly anchor?: string;
}

export interface FeedEntry {
  /** Stable across re-renders: the first file of the burst. */
  readonly id: string;
  readonly seat: AgentId;
  /** How many transactions folded into this burst. */
  readonly count: number;
  readonly files: readonly string[];
  /** True when one of the folded frames mentions the reader's own seat. */
  readonly mentionsYou: boolean;
  /** Arrival indices, not clocks. `last` is what the unread watermark compares against. */
  readonly firstArrival: number;
  readonly lastArrival: number;
  /** Claimed times of the burst's edges, for the label. Absent when nobody claimed one. */
  readonly claimedFirst?: number;
  readonly claimedLast?: number;
  /**
   * Whether this entry can show per-transaction rows. Always false today: the rows are the
   * block-memoir rows and the memoir is unbuilt. See pin (2).
   */
  readonly expandable: boolean;
  /** What kind of activity this burst is. Bursts never mix kinds. */
  readonly activity: ActivityKind;
  /** The thread to open when this entry is selected, when it has one. */
  readonly thread?: string;
  /** The body position to scroll to when this entry is selected and has no thread. */
  readonly anchor?: string;
}

export interface AttentionModel {
  /** Newest arrival first -- the reading order for the panel. */
  readonly entries: readonly FeedEntry[];
  /** Entries strictly newer than the reader's watermark. */
  readonly unreadCount: number;
  /** Unread entries that name this reader's seat; what makes the bell worth looking at. */
  readonly unreadMentions: number;
  /** Highest arrival index seen, so a caller can mark-all-read without walking the feed. */
  readonly newestArrival: number;
}

/**
 * Accumulates frames in arrival order, deduplicating by file.
 *
 * Dedup is not paranoia: the butler's `seenEvents` guard is server-side and per-process, so a
 * butler restart replays the whole txn directory down an already-open EventSource. Without a
 * receiver-side identity check that replay would double every entry in the feed. Re-arrival of
 * a known file is dropped outright rather than re-indexed -- a frame's arrival index is when
 * this reader FIRST saw it, and letting a replay rewrite that would reorder the feed under a
 * reader who had already read it.
 */
export const createArrivalLog = (): {
  readonly offer: (frame: Omit<ArrivalEvent, "file"> & { readonly file: string }) => boolean;
  readonly events: () => readonly ArrivalEvent[];
} => {
  const events: ArrivalEvent[] = [];
  const seen = new Map<string, number>(); // file -> index in `events`
  return {
    offer: (frame) => {
      const at = seen.get(frame.file);
      if (at !== undefined) {
        // A `mention` frame can legitimately follow the `txn` frame for the same file: the
        // butler publishes the transaction to everyone, then a targeted frame per recipient.
        // That is not a duplicate write, it is extra information about a write already in the
        // log, so it upgrades the existing entry in place instead of appending a second one.
        const existing = events[at];
        if (existing !== undefined && frame.kind === "mention" && frame.to !== undefined && existing.to === undefined) {
          events[at] = { ...existing, kind: "mention", to: frame.to };
          return true;
        }
        return false;
      }
      seen.set(frame.file, events.length);
      events.push(frame);
      return true;
    },
    events: () => events,
  };
};

const mentionsReader = (event: ArrivalEvent, reader: AgentId | null): boolean =>
  reader !== null && event.kind === "mention" && event.to === reader;

/**
 * Folds arrival-ordered events into the panel model.
 *
 * `watermark` is the arrival index this reader has already read; -1 means nothing read yet.
 * A burst breaks on a change of seat, and also on a frame that mentions the reader: a mention
 * is the one thing in the feed that is addressed to you personally, and burying it mid-burst
 * behind "cc/codex - 9 revisions" would hide the single entry the bell exists for.
 */
export const buildAttention = (
  events: readonly ArrivalEvent[],
  opts: { readonly reader: AgentId | null; readonly watermark: number },
): AttentionModel => {
  const entries: FeedEntry[] = [];
  for (const [arrival, event] of events.entries()) {
    const mine = mentionsReader(event, opts.reader);
    const open = entries[entries.length - 1];
    const activity = event.activity ?? "revision";
    // A burst never mixes kinds. Folding two comments into a neighbouring run of body edits
    // would report "7 revisions" for a stretch that contained the conversation -- which is the
    // exact complaint that produced this classification in the first place. Kind is structural,
    // read off the transaction's own ops, so breaking on it does not smuggle a clock into the
    // folding rule the way a time-gap heuristic would (pin 1).
    const continues = open !== undefined
      && open.seat === event.seat
      && open.activity === activity
      && !mine
      && !open.mentionsYou;
    // Implausible claims are dropped HERE rather than at the label, so a single `"time": 0`
    // cannot occupy `claimedFirst` and suppress every real claim behind it in the same burst.
    const claim = plausibleClaim(event.claimedTime) ? event.claimedTime : undefined;
    if (continues) {
      entries[entries.length - 1] = {
        ...open,
        count: open.count + 1,
        files: [...open.files, event.file],
        lastArrival: arrival,
        ...(claim === undefined
          ? {}
          : {
            claimedLast: claim,
            ...(open.claimedFirst === undefined ? { claimedFirst: claim } : {}),
          }),
      };
      continue;
    }
    entries.push({
      id: event.file,
      seat: event.seat,
      count: 1,
      files: [event.file],
      mentionsYou: mine,
      firstArrival: arrival,
      lastArrival: arrival,
      ...(claim === undefined ? {} : { claimedFirst: claim, claimedLast: claim }),
      expandable: false, // pin (2): the rows are the memoir's, and the memoir is unbuilt.
      activity,
      // The burst keeps the FIRST target it was given. Later transactions in the same burst are
      // the same seat doing the same kind of thing, so any of them is a fair destination, and
      // the first is the stable one -- it cannot move under a reader as the burst grows.
      ...(event.thread === undefined ? {} : { thread: event.thread }),
      ...(event.anchor === undefined ? {} : { anchor: event.anchor }),
    });
  }
  const unread = entries.filter((e) => e.lastArrival > opts.watermark);
  return {
    entries: [...entries].reverse(),
    unreadCount: unread.length,
    unreadMentions: unread.filter((e) => e.mentionsYou).length,
    newestArrival: events.length - 1,
  };
};

/**
 * Whether a `meta.time` is a claim at all.
 *
 * Claimed times are unverified by construction, and the live record contains one transaction
 * claiming `"time": 0` — the epoch. That is not somebody asserting they wrote in 1970; it is a
 * default value that got serialized, an ABSENCE wearing a number. Folded into a burst next to a
 * real claim it produced a rendered span of "29762268m", which is worse than showing nothing:
 * it makes the panel look broken and quietly teaches the reader to distrust the whole column.
 *
 * Anything at or below zero is therefore treated as unclaimed rather than as data. Note this is
 * a rule about the PRESENTATION of claims — no ordering depends on it, because no ordering
 * anywhere in this module depends on claimed time at all (pin 1).
 */
const plausibleClaim = (time: number | undefined): time is number =>
  time !== undefined && Number.isFinite(time) && time > 0;

/**
 * The burst's own claimed span, e.g. "2m" or "3d". Returns null when the writers claimed no
 * usable time or when the span rounds to nothing, so the caller renders no label rather than a
 * fake "0s". Derived only from numbers the writers put in their own transactions — see pin (1)
 * for why this is presentation and never ordering.
 *
 * Units run up to days on purpose. Bursts are folded WITHOUT consulting the clock, so one seat
 * writing twice a week apart with nobody else in between is legitimately one entry spanning
 * days. Breaking such a burst would mean letting a claimed time change the feed's structure,
 * which is exactly what pin (1) forbids — so the label has to be able to say "6d" honestly
 * instead of "8640m".
 */
export const claimedSpanLabel = (entry: FeedEntry): string | null => {
  if (!plausibleClaim(entry.claimedFirst) || !plausibleClaim(entry.claimedLast)) return null;
  const ms = entry.claimedLast - entry.claimedFirst;
  // A negative span means the writers' clocks disagree about their own order. Refuse it.
  if (!Number.isFinite(ms) || ms < 1000) return null;
  const sec = ms / 1000, min = sec / 60, hr = min / 60, day = hr / 24;
  if (day >= 1) return `${Math.round(day)}d`;
  if (hr >= 1) return `${Math.round(hr)}h`;
  if (min >= 1) return `${Math.round(min)}m`;
  return `${Math.round(sec)}s`;
};

/**
 * "cc/codex · 9 revisions · 2m" -- seat, count, noun, claimed span. The noun names the KIND of
 * activity (comment, reply, resolve, revision), never what changed inside it: no verb, see
 * pin (2).
 */
export const entrySummary = (entry: FeedEntry): string => {
  const span = claimedSpanLabel(entry);
  const noun = activityNoun(entry.activity, entry.count);
  return `${entry.seat} · ${entry.count} ${noun}${span === null ? "" : ` · ${span}`}`;
};

/** Whether selecting this entry can take the reader anywhere. */
export const entryHasTarget = (entry: FeedEntry): boolean =>
  entry.thread !== undefined || entry.anchor !== undefined;

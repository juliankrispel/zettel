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
// (2) COALESCE BY ADDRESSED BURST, DO NOT SUMMARIZE. Consecutive arrivals from one seat and one
//     durable thread address fold into one entry carrying a count. A count is derivable from the
//     stream alone. A *verb* is not: that
//     is the block memoir (Margin rung 2), which does not exist yet, and this module must not
//     grow a second summarizer to fill the gap -- folding transactions in two places is exactly
//     how the editor doc and the Store came to disagree. `expandable` marks where the memoir
//     drops in; until it exists the flag is false and nothing pretends otherwise.
// (3) READING NEVER WRITES THE RECORD. Everything here is derived from the record plus the
//     event stream and reader-local acknowledgement supplied by the caller. Newsprint persists
//     exact read filenames in browser IndexedDB; no function in this file appends a transaction,
//     so no acknowledgement becomes a receipt another collaborator can observe.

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
  /** The exact inserted reply boundary, when this transaction added a reply. */
  readonly reply?: string;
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
  /** Arrival indices, not clocks. `last` is compared with the cold-history boundary. */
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
  /** The exact reply to reveal and highlight inside that thread. */
  readonly reply?: string;
  /** The body position to scroll to when this entry is selected and has no thread. */
  readonly anchor?: string;
}

export interface AttentionModel {
  /** Newest arrival first -- the reading order for the panel. */
  readonly entries: readonly FeedEntry[];
  /** Thread-grouped, presentation-ready items, newest arrival first. */
  readonly items: readonly AttentionItem[];
  /** Items with at least one file the supplied reader-local state has not acknowledged. */
  readonly unreadItems: readonly AttentionItem[];
  /** Items with at least one file that has not been visibly read. */
  readonly unreadCount: number;
  /** Unread items that name this reader's seat; what makes the bell worth looking at. */
  readonly unreadMentions: number;
  /** Highest arrival index seen; available to ephemeral callers that use a cold boundary. */
  readonly newestArrival: number;
}

export interface ActivityCount {
  readonly activity: ActivityKind;
  readonly count: number;
}

/**
 * One thing worth attending to. Conversation bursts are grouped by thread even when several
 * seats alternate between comments and replies; body activity remains in its arrival burst.
 * `target` is a real feed entry rather than an invented summary transaction, so selecting an
 * item still follows an address that actually arrived in the record.
 */
export interface AttentionItem {
  readonly id: string;
  readonly target: FeedEntry;
  /** Every independently addressable burst in this grouped item, newest first. */
  readonly targets: readonly FeedEntry[];
  readonly seats: readonly AgentId[];
  readonly count: number;
  readonly files: readonly string[];
  readonly mentionsYou: boolean;
  readonly firstArrival: number;
  readonly lastArrival: number;
  readonly claimedLast?: number;
  readonly activities: readonly ActivityCount[];
  readonly thread?: string;
  readonly anchor?: string;
}

export interface AttentionTriage {
  /** Recent items addressed directly to this reader. Never duplicated in `since`. */
  readonly needsYou: readonly AttentionItem[];
  /** Other recent items, grouped by thread rather than repeated as an event log. */
  readonly since: readonly AttentionItem[];
}

const itemFromEntry = (entry: FeedEntry): AttentionItem => ({
  id: entry.thread === undefined ? entry.id : `thread:${entry.thread}`,
  target: entry,
  targets: [entry],
  seats: [entry.seat],
  count: entry.count,
  files: entry.files,
  mentionsYou: entry.mentionsYou,
  firstArrival: entry.firstArrival,
  lastArrival: entry.lastArrival,
  ...(entry.claimedLast === undefined ? {} : { claimedLast: entry.claimedLast }),
  activities: [{ activity: entry.activity, count: entry.count }],
  ...(entry.thread === undefined ? {} : { thread: entry.thread }),
  ...(entry.anchor === undefined ? {} : { anchor: entry.anchor }),
});

/**
 * Fold the feed into attention-sized units without changing or discarding its provenance.
 *
 * Thread identity is the only cross-burst grouping key. It is a durable address already in the
 * transaction; unlike clock gaps or generated prose it requires no guess about author intent.
 */
export const groupAttentionEntries = (entries: readonly FeedEntry[]): readonly AttentionItem[] => {
  const items: AttentionItem[] = [];
  const threadIndex = new Map<string, number>();

  for (const entry of entries) {
    if (entry.thread === undefined) {
      items.push(itemFromEntry(entry));
      continue;
    }

    const at = threadIndex.get(entry.thread);
    if (at === undefined) {
      threadIndex.set(entry.thread, items.length);
      items.push(itemFromEntry(entry));
      continue;
    }

    const current = items[at]!;
    const activityAt = current.activities.findIndex((a) => a.activity === entry.activity);
    const activities = activityAt < 0
      ? [...current.activities, { activity: entry.activity, count: entry.count }]
      : current.activities.map((a, i) => i === activityAt ? { ...a, count: a.count + entry.count } : a);
    items[at] = {
      ...current,
      seats: current.seats.includes(entry.seat) ? current.seats : [...current.seats, entry.seat],
      count: current.count + entry.count,
      files: [...current.files, ...entry.files],
      mentionsYou: current.mentionsYou || entry.mentionsYou,
      firstArrival: Math.min(current.firstArrival, entry.firstArrival),
      lastArrival: Math.max(current.lastArrival, entry.lastArrival),
      activities,
      targets: [...current.targets, entry],
    };
  }

  return items.sort((a, b) => b.lastArrival - a.lastArrival);
};

/** Derive actionable triage from what remains genuinely unread, not from panel-open history. */
export const triageAttention = (model: AttentionModel): AttentionTriage => {
  const recent = model.unreadItems;
  return {
    needsYou: recent.filter((item) => item.mentionsYou),
    since: recent.filter((item) => !item.mentionsYou),
  };
};

/**
 * Reader-local unread conversation messages, indexed by the same durable thread handles the
 * marginalia rail already renders. This deliberately derives from `unreadItems`: the cold-
 * history boundary and exact visibly-read files have already been applied there, so the rail
 * cannot invent a second acknowledgement model that drifts from Attention.
 *
 * A resolve belongs in Attention but is not an unread message. Counting only comment/reply
 * files keeps the marker's promise literal: "new" on a thread button means there is prose in
 * that conversation the reader has not yet seen.
 */
export const unreadThreadMessageCounts = (model: AttentionModel): ReadonlyMap<string, number> => {
  const counts = new Map<string, number>();
  for (const item of model.unreadItems) {
    if (item.thread === undefined) continue;
    const count = item.targets.reduce((total, target) =>
      target.activity === "comment" || target.activity === "reply"
        ? total + target.files.length
        : total, 0);
    if (count > 0) counts.set(item.thread, count);
  }
  return counts;
};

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
  /**
   * Empty the log, for a surface that has moved to a different record.
   *
   * THE DEDUPE KEY IS A FILE NAME, AND FILE NAMES COLLIDE ACROSS RECORDS -- `julian.1.json`
   * exists in very nearly every one. So a log carried from one record into the next is wrong in
   * two directions at once: `offer` returns `false` for every name the previous record already
   * held, dropping the NEW record's arrivals from the feed entirely, and the survivors are then
   * joined to the new record's files by that same name, rendering the OLD record's seat, claimed
   * time, activity and thread over the new record's content.
   */
  readonly clear: () => void;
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
    clear: () => {
      events.length = 0;
      seen.clear();
    },
  };
};

const mentionsReader = (event: ArrivalEvent, reader: AgentId | null): boolean =>
  reader !== null && event.kind === "mention" && event.to === reader;

/**
 * Folds arrival-ordered events into the panel model.
 *
 * `watermark` is an optional cold-history arrival boundary; -1 leaves file identity as the sole
 * acknowledgement rule. Persistent Newsprint uses -1 plus its IndexedDB-backed `readFiles`.
 * A burst breaks on a change of seat or durable thread address, and also on a frame that
 * mentions the reader: a mention is the one thing in the feed that is addressed to you
 * personally, and burying it mid-burst behind "cc/codex - 9 revisions" would hide the single
 * entry the bell exists for.
 */
export const buildAttention = (
  events: readonly ArrivalEvent[],
  opts: {
    readonly reader: AgentId | null;
    /** Optional cold-history boundary: arrivals at or below it are already acknowledged. */
    readonly watermark: number;
    /** Files acknowledged after their concrete target remained visibly readable. */
    readonly readFiles?: ReadonlySet<string>;
  },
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
      // A thread is a durable attention address. Folding two different threads into one burst
      // would discard one address before the triage layer ever had a chance to group it.
      && open.thread === event.thread
      // Two reply transactions in one thread need two concrete read targets. They still group
      // into one AttentionItem below; they must not collapse into one unaddressable burst here.
      && open.reply === event.reply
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
      ...(event.reply === undefined ? {} : { reply: event.reply }),
      ...(event.anchor === undefined ? {} : { anchor: event.anchor }),
    });
  }
  const newestFirst = [...entries].reverse();
  const items = groupAttentionEntries(newestFirst);
  const arrivalByFile = new Map(events.map((event, arrival) => [event.file, arrival]));
  const eventByFile = new Map(events.map((event) => [event.file, event]));
  const unreadFile = (file: string): boolean =>
    (arrivalByFile.get(file) ?? -1) > opts.watermark && !(opts.readFiles?.has(file) ?? false);

  // Project bursts down to their unread files BEFORE grouping by thread. Filtering whole
  // thread items would keep already-read history in the count and targets (one new reply in a
  // long thread would announce “26 replies”), and a burst straddling the history boundary would
  // retain the old event's anchor. The full `entries`/`items` above remain untouched provenance;
  // this is only the reader-local triage view.
  const unreadEntries = newestFirst.flatMap((entry): FeedEntry[] => {
    const files = entry.files.filter(unreadFile);
    if (files.length === 0) return [];
    const selected = files.flatMap((file) => {
      const event = eventByFile.get(file);
      const arrival = arrivalByFile.get(file);
      return event === undefined || arrival === undefined ? [] : [{ event, arrival }];
    });
    if (selected.length === 0) return [];
    const first = selected[0]!;
    const claims = selected.map(({ event }) => event.claimedTime).filter(plausibleClaim);
    return [{
      id: files[0]!,
      seat: entry.seat,
      count: files.length,
      files,
      mentionsYou: selected.some(({ event }) => mentionsReader(event, opts.reader)),
      firstArrival: first.arrival,
      lastArrival: selected[selected.length - 1]!.arrival,
      ...(claims.length === 0 ? {} : { claimedFirst: claims[0]!, claimedLast: claims[claims.length - 1]! }),
      expandable: false,
      activity: entry.activity,
      ...(first.event.thread === undefined ? {} : { thread: first.event.thread }),
      ...(first.event.reply === undefined ? {} : { reply: first.event.reply }),
      ...(first.event.anchor === undefined ? {} : { anchor: first.event.anchor }),
    }];
  });
  const unread = groupAttentionEntries(unreadEntries);
  return {
    entries: newestFirst,
    items,
    unreadItems: unread,
    unreadCount: unread.length,
    unreadMentions: unread.filter((item) =>
      item.targets.some((target) => target.mentionsYou && target.files.some(unreadFile))).length,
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

/** Structural, non-generative summary for a thread-grouped attention item. */
export const attentionItemSummary = (item: AttentionItem): string => {
  const who = item.seats.length === 1 ? item.seats[0]! : `${item.seats.length} collaborators`;
  const activity = item.activities
    .map((part) => `${part.count} ${activityNoun(part.activity, part.count)}`)
    .join(" · ");
  return `${who} · ${activity}`;
};

/** Whether selecting this entry can take the reader anywhere. */
export const entryHasTarget = (entry: FeedEntry): boolean =>
  entry.thread !== undefined || entry.anchor !== undefined;

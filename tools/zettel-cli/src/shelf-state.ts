// tools/zettel-cli/src/shelf-state.ts
//
// WHY IS THIS RECORD WHERE IT IS — the shelf's second line, and the band above it.
//
// TWO FUNCTIONS, SPLIT BY COST, because they run in different processes. `conversationOf` replays
// a record through the CRDT and lives in the sweeper child (state-sweeper-child.ts).
// `shelfStateFor` is arithmetic on the result and runs on the server's own thread, because the
// one input it adds -- who is CONNECTED right now -- is knowable only there and is stale the
// moment it crosses a channel.
//
// PRECEDENCE LIVES HERE AND NOWHERE ELSE. The route composes, the pane renders, and neither is
// allowed a rule of its own: a second precedence table is how the band and the line start
// disagreeing about the same record.
//
// RULE 3 OF THE SPEC'S TABLE IS DELIBERATELY ABSENT (ruling, 2026-09-01). "Acts arrived since you
// last read this" needs a durable reader-local last-seen-seq per record, which does not exist --
// the browser's read set (newsprint/web/changes.ts) is scoped to one open page. The spec's own
// note says such a record must fall through to rule 4 or 5 and "must never render as 'everything
// is new', which is the shape this failure takes if unread is derived by subtraction". So there is
// no `unread` variant below and no input from which one could be inferred. See task-board row 94.
import type { Doc } from "@zettel/model";
import { readThreads } from "@zettel/marginalia";
import { unansweredFor } from "./unanswered.ts";

/** §4 rule 5's line. Seven days, chosen to sit past the age column's useful range (`6d` is
 *  legible; `28d` is not). */
export const QUIET_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * What one record's conversation looks like to one reader. The expensive half.
 *
 * `owedCount` CARRIES THE INVOLVED CLAUSE (ruling 1, 2026-09-01): it counts the threads
 * `unansweredFor` returns -- unresolved, somebody else spoke last, AND this reader is involved
 * (replied in it, or is mentioned in it). Measured on this corpus, dropping that clause moves the
 * band from 9 records to 14 and puts `roadmap` in it on 14 threads the reader never touched.
 *
 * `openCount` does NOT carry it, and that asymmetry is the point: rule 4's sentence is "3 threads
 * open, none yours", which is a statement about the whole record, not about this reader's debts.
 */
export interface RecordConversation {
  /** Open threads this reader owes a turn to. The band's predicate is `> 0`. */
  readonly owedCount: number;
  /**
   * Who to, on the last of those threads in document order -- or null when nothing is owed.
   *
   * DOCUMENT ORDER, NOT TIME, and that is deliberate rather than a shortcut. A reply carries no
   * verified time: `meta.time` is whatever clock the writer felt like carrying, and this
   * repository refuses to order on claims. Document order is a fact about the record.
   */
  readonly counterpart: string | null;
  /** How many DISTINCT counterparts are owed, so rule 2 can say "+1" without naming them all. */
  readonly counterparts: number;
  /** Every open thread, whoever they belong to. Rule 4's number. */
  readonly openCount: number;
}

/** A record the sweep could not read. A REASON, never a zeroed `RecordConversation`. */
export interface UnreadableRecord {
  readonly unknown: string;
}

/** §4's table, as a value. The prose lives in the client -- the wire carries structure. */
export type ShelfStateReason =
  | { readonly rule: "here"; readonly seats: readonly string[] }
  | { readonly rule: "owed"; readonly count: number; readonly counterpart: string; readonly others: number }
  | { readonly rule: "open"; readonly count: number }
  | { readonly rule: "quiet"; readonly since: string }
  | { readonly rule: "silent" }
  | { readonly rule: "unknown"; readonly detail: string };

/** One row's worth of state, as `/.shelf/state` publishes it. */
export interface ShelfRecordState {
  /** The record's shelf NAME, the same key `GET /` publishes. Not a path. */
  readonly record: string;
  /** In the band. Exactly `reason.rule === "owed"` -- derived, never set independently. */
  readonly waiting: boolean;
  readonly reason: ShelfStateReason;
}

/**
 * Replay one record and ask what it owes this reader. SECONDS OF ARITHMETIC on a large record;
 * never call this on a thread that holds a seat.
 *
 * ONE DERIVATION. The owed set is `unansweredFor`'s, unchanged and uncopied -- the same function
 * behind `read --unanswered`. The shelf does not get a second opinion about whose turn it is.
 */
export const conversationOf = (doc: Doc, viewer: string): RecordConversation => {
  const owed = unansweredFor(doc, viewer);
  const openCount = readThreads(doc).filter((thread) => !thread.resolved && !thread.deleted).length;
  const distinct = new Set(owed.map((thread) => thread.lastAuthor));
  return {
    owedCount: owed.length,
    counterpart: owed.at(-1)?.lastAuthor ?? null,
    counterparts: distinct.size,
    openCount,
  };
};

export interface ShelfStateInput {
  readonly conversation: RecordConversation | UnreadableRecord;
  /** Seats connected to this record RIGHT NOW, from the butler's own book. */
  readonly seatsHere: readonly string[];
  /** The server's observation of the record's files. Absent when it could not date them. */
  readonly active?: string;
  readonly now: number;
}

const unreadable = (value: RecordConversation | UnreadableRecord): value is UnreadableRecord =>
  (value as UnreadableRecord).unknown !== undefined;

/**
 * §4's precedence, most urgent first. THE FIRST RULE THAT APPLIES WINS; the rest are not shown.
 *
 * Presence is checked before the read is even consulted, because it is the one fact that is true
 * regardless of whether the sweep succeeded -- a record with somebody in it is not "unknown".
 */
export const shelfStateFor = (input: ShelfStateInput): ShelfStateReason => {
  // 1. Somebody is here.
  if (input.seatsHere.length > 0) return { rule: "here", seats: input.seatsHere };

  // The read failed. Say so; do not fall through to a rule that would sound like an answer.
  if (unreadable(input.conversation)) return { rule: "unknown", detail: input.conversation.unknown };

  const { owedCount, counterpart, counterparts, openCount } = input.conversation;

  // 2. This reader owes a turn.
  if (owedCount > 0 && counterpart !== null) {
    return { rule: "owed", count: owedCount, counterpart, others: Math.max(0, counterparts - 1) };
  }

  // AN INCONSISTENT CONVERSATION IS NOT AN ANSWER. `conversationOf` cannot produce this shape --
  // a non-empty owed set always names a last author -- but this input crosses an IPC channel from
  // the sweeper child, and a value nothing here assembled by hand must not be trusted to mean
  // "nobody's turn". Falling through to rule 4 would render as a plausible "N threads open, none
  // yours", which is exactly the substitution absence must refuse rather than make.
  if (owedCount > 0 && counterpart === null) {
    return { rule: "unknown", detail: `${owedCount} thread(s) owed with no counterpart named` };
  }

  // 4. Open threads, none of them this reader's. (3 is absent by ruling; see the header.)
  if (openCount > 0) return { rule: "open", count: openCount };

  // 5. Nothing open, and cold -- but ONLY against a real observation. A record the server could
  //    not date has nothing to be quiet since, and "quiet" would be a claim it cannot support.
  if (input.active !== undefined) {
    const seen = Date.parse(input.active);
    if (Number.isFinite(seen) && input.now - seen > QUIET_AFTER_MS) {
      return { rule: "quiet", since: input.active };
    }
  }

  // 6. Silence, not a shrug.
  return { rule: "silent" };
};

/** The band's membership, in one place so the route and the pane cannot each invent it. */
export const isWaiting = (reason: ShelfStateReason): boolean => reason.rule === "owed";

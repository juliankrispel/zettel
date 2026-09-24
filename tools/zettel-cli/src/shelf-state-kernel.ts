// tools/zettel-cli/src/shelf-state-kernel.ts
//
// THE PURE HALF OF shelf-state.ts, PHYSICALLY SEPARATED -- not just described as separate in a
// comment. `shelf-state.ts`'s own header already draws this line ("TWO FUNCTIONS, SPLIT BY COST,
// because they run in different processes"), but until this file existed the split was only
// documentation: `shelfStateFor`/`isWaiting` lived in the same MODULE as `conversationOf`, and a
// module is loaded whole. Importing `shelfStateFor` alone still ran `shelf-state.ts`'s top-level
// `import { readThreads } from "@zettel/marginalia"` -- a workspace-package VALUE pull with no
// per-symbol tree-shaking to save it, because none of the tools in this repo (esbuild-free `tsc`,
// `node --import tsx`) elide an unused named import; only a whole `import type` is erased.
//
// Found by `tools/butler/test/zero-dependency.test.ts`'s GATE the moment `serve.ts` (a declared
// zero-dependency relay) imported `shelfStateFor`/`isWaiting` directly from `shelf-state.ts`
// (shelf-says-what-is-owed, Task 4, 2026-09-01) -- confirming the module-granularity fact above
// the hard way. This file is the fix: `shelfStateFor`/`isWaiting` and the types they trade in move
// here, where NOTHING is imported but other types, so a value edge into this file can never reach
// a workspace package. `shelf-state.ts` re-exports everything below unchanged, so every existing
// importer (state-sweeper.ts, state-sweeper-child.ts, shelf-state.test.ts) keeps working against
// the same path with the same names -- this is a location change, not an interface change.
//
// RULE 3 OF THE SPEC'S TABLE IS DELIBERATELY ABSENT (ruling, 2026-09-01) -- see `shelf-state.ts`'s
// header for why; that reasoning did not move, only the code it describes.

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

/**
 * WHAT MOVED IN A RECORD -- facts, never a conclusion about a reader.
 *
 * The shelf's "new" and "changed" marks are a projection of the browser's attention ledger against
 * this, computed in the CLIENT (change-awareness spec, slice 1). Nothing here says "unread", and
 * no variant may ever be added that does: the server cannot know what a reader has seen, which is
 * the same reason rule 3 is absent from `shelfStateFor` (see shelf-state.ts's header, task-board
 * row 94). What the server can say is who wrote what, and that is all this carries.
 *
 * FILENAMES, NOT COUNTERS, because the ledger this is compared against stores transaction
 * filenames (`attention-persistence.ts`).
 */
export interface RecordActivity {
  /** Body/title transactions, oldest first, capped by `CHANGE_SCAN_CAP`. */
  readonly edits: readonly { readonly file: string; readonly seat: string }[];
  /** Older body/title transactions exist beyond the cap: this list is not the whole history. */
  readonly truncated: boolean;
  /** Who wrote the title that is there now, when that was a rename rather than the birth. */
  readonly retitledBy: string | null;
  /** The seat that wrote the record's first transaction. */
  readonly createdBy: string;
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
  /** Debt independent of presence; null also covers an unreadable conversation. */
  readonly owed: { readonly count: number; readonly counterpart: string } | null;
  readonly reason: ShelfStateReason;
  /** What moved in this record, or null when the sweep could not read it. */
  readonly activity?: RecordActivity | null;
}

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

/** The same conversation reading, independent of the band's presence precedence. */
export const owedFor = (conversation: RecordConversation | UnreadableRecord): ShelfRecordState["owed"] =>
  !unreadable(conversation) && conversation.owedCount > 0 && conversation.counterpart !== null
    ? { count: conversation.owedCount, counterpart: conversation.counterpart }
    : null;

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
  const owed = owedFor(input.conversation);
  if (owed !== null) {
    return { rule: "owed", ...owed, others: Math.max(0, counterparts - 1) };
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

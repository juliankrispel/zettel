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
// THE SPLIT IS NOW PHYSICAL, NOT JUST DESCRIBED (2026-09-01, Task 4 of shelf-says-what-is-owed).
// `shelfStateFor`/`isWaiting` and the types they trade in live in `shelf-state-kernel.ts`, which
// imports nothing but types -- so a caller that only needs the cheap half (the butler's own
// `serve.ts`, a declared zero-dependency relay) can import it without pulling in
// `@zettel/marginalia`, which `conversationOf` below needs and this file's module graph carries.
// Everything the kernel exports is re-exported here unchanged, so every importer of THIS path
// (state-sweeper.ts, state-sweeper-child.ts, shelf-state.test.ts) keeps working with no changes of
// its own. See shelf-state-kernel.ts's header for the defect this fixes and how it was found.
//
// PRECEDENCE LIVES IN THE KERNEL AND NOWHERE ELSE. The route composes, the pane renders, and
// neither is allowed a rule of its own: a second precedence table is how the band and the line
// start disagreeing about the same record.
//
// RULE 3 OF THE SPEC'S TABLE IS DELIBERATELY ABSENT (ruling, 2026-09-01). "Acts arrived since you
// last read this" needs a durable reader-local last-seen-seq per record, which does not exist --
// the browser's read set (newsprint/web/changes.ts) is scoped to one open page. The spec's own
// note says such a record must fall through to rule 4 or 5 and "must never render as 'everything
// is new', which is the shape this failure takes if unread is derived by subtraction". So there is
// no `unread` variant below and no input from which one could be inferred. See task-board row 94.
import type { Doc } from "@zettel/model";
import { readThreads } from "@zettel/marginalia";
import { bodyReadings } from "./reading.ts";
import { unansweredFor } from "./unanswered.ts";

export {
  QUIET_AFTER_MS,
  shelfStateFor,
  isWaiting,
  type RecordConversation,
  type RecordActivity,
  type UnreadableRecord,
  type ShelfStateReason,
  type ShelfRecordState,
  type ShelfStateInput,
} from "./shelf-state-kernel.ts";
import type { RecordConversation } from "./shelf-state-kernel.ts";

export type RecordTitle = string | null | { readonly unknown: string };

/** The document's first level-one heading, read from the same body projection as the CLI. */
export const titleOf = (doc: Doc): string | null => {
  const title = bodyReadings(doc).find((block) => block.blockType === "heading")?.text.trim();
  return title || null;
};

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

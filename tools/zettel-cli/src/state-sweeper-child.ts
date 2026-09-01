// tools/zettel-cli/src/state-sweeper-child.ts
//
// THE SHELF'S STATE, IN A PROCESS THAT HAS NOTHING ELSE TO DO.
//
// WHY A PROCESS AND NOT AN await -- the same reason links-sweeper-child.ts gives, measured for
// this question rather than inherited: the shipped route's cold sweep is 13.6s across this
// repository's own shelf (measured 2026-09-01, 42 records). Of that, 3.31s is CRDT replay proper
// -- reading every record's threads -- and the rest is `readDir` + `loadDoc` JSON parsing and
// this child's own tsx boot; the difference between 38 and 42 records accounts for well under a
// second of the gap, not most of it. None of it is waiting: it is arithmetic and I/O on a core,
// and there is no arrangement of awaits that lets a single-threaded process answer a seat while
// it is doing that -- which makes the argument for a child process STRONGER at 13.6s than it
// would be at 3.31s alone, not weaker.
//
// A PROCESS RATHER THAN A WORKER THREAD, for the boring reason its sibling gives: this package
// runs from source through the tsx loader and from a tarball as bundled JS, and `spawnArgsFor`
// already knows how to start each. A worker_thread does not inherit tsx's resolver.
//
// THE CACHE LIVES HERE, not in the butler. Keyed by (viewer, txn count): the viewer because "what
// does julian owe" and "what does atlas owe" are different questions about the same bytes, and
// the count because it is the only cheap thing that changes when a record changes. Nothing on
// disk; reading never writes.
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { loadDoc } from "@zettel/collaboration";
import { readDir } from "./doc-io.ts";
import { conversationOf, type RecordConversation, type UnreadableRecord } from "./shelf-state.ts";

/** One question: which records, for whom. Paths, because a name is a fact about a shelf. */
export interface StateRequest {
  readonly id: number;
  readonly paths: readonly string[];
  readonly viewer: string;
}

export interface StateReply {
  readonly id: number;
  /** One entry per path asked about, in the same order. Never short, never reordered. */
  readonly states: readonly (RecordConversation | UnreadableRecord)[];
  /** How many records this call actually replayed, cache misses only. The cost gate reads it. */
  readonly replays: number;
}

// NOTHING BUT TYPES IS EXPORTED ABOVE THIS LINE, and nothing but types may be: everything below
// runs at import, so a value exported from here would be a value nobody can import without
// starting a sweeper. The client reaches this module through `import type` only, which is erased.

if (process.send === undefined) {
  process.stderr.write("zettel: state-sweeper is spawned with an IPC channel by a server; it has no command line\n");
  process.exit(2);
}

const send = process.send.bind(process);

// WHO THIS PROCESS WAS BORN UNDER, read once, at the only moment it is still true. Asked this way
// rather than `ppid === 1` because the reaper a dead parent's children are handed to is the
// platform's business and none of it is this program's to predict.
const BORN_UNDER = process.ppid;
const orphaned = (): boolean => process.ppid !== BORN_UNDER;

// RECURSIVE, MIRRORING `readDir`'s OWN WALK (doc-io.ts) -- load-bearing, not incidental, and NOT
// TO BE "SIMPLIFIED" BACK TO A FLAT `readdirSync(...).length`. Every namespaced seat this repo
// has (advisor/, cc/, agent/, import/) writes to `txns/<namespace>/<seat>.<range>.json`, one
// directory level `readDir` descends into and a flat count would never see. A cache keyed on a
// flat count leaves the key UNCHANGED when a namespaced agent replies, so it serves the
// pre-reply answer for the life of the server process -- exactly the case this feature exists to
// report ("an agent replied, you owe a turn"). Measured 2026-09-01: 27 of ~40 records on this
// repository's own shelf have nested txn directories (`docs/roadmap.zettel`: 196 top-level
// entries, 405 total). Still a cheap directory-entry count: no file contents, no parsing.
const txnCount = (dir: string): number => {
  const txnsDir = join(dir, "txns");
  if (!existsSync(txnsDir)) return -1; // no txns directory is a real state, and a distinct one from "zero txns"
  let count = 0;
  const walk = (d: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.isDirectory()) walk(join(d, e.name));
      else count++;
    }
  };
  walk(txnsDir);
  return count;
};

interface Cached {
  readonly viewer: string;
  readonly count: number;
  readonly state: RecordConversation | UnreadableRecord;
}
const cache = new Map<string, Cached>();

let replays = 0;

const stateOf = (dir: string, viewer: string): RecordConversation | UnreadableRecord => {
  const count = txnCount(dir);
  const hit = cache.get(dir);
  if (hit !== undefined && hit.viewer === viewer && hit.count === count) return hit.state;
  replays++;
  let state: RecordConversation | UnreadableRecord;
  try {
    const { baseJson, txns } = readDir(dir);
    state = conversationOf(loadDoc(baseJson, txns), viewer);
  } catch (err) {
    // ONE RECORD'S FAILURE, NOT THE SWEEP'S. Reported against its own path so the shelf can say
    // "unknown" about exactly this row and stay truthful about every other one.
    state = { unknown: err instanceof Error ? err.message : String(err) };
  }
  cache.set(dir, { viewer, count, state });
  return state;
};

process.on("message", (raw: unknown) => {
  const request = raw as StateRequest;
  const before = replays;
  try {
    const states: (RecordConversation | UnreadableRecord)[] = [];
    for (const dir of request.paths) {
      // THE RECORD BOUNDARY IS WHERE AN ORPHAN BECOMES CHECKABLE WITHOUT A LOOP, but only
      // BETWEEN records of a multi-record sweep, and no further than that. This check runs
      // before each record's replay, so on a request naming N paths it can stop records 2..N
      // from starting once the parent is gone -- caught while record 1..N-1 was still
      // replaying -- but it does not interrupt the record already in flight when the parent
      // dies, and there is no check after the LAST record. That means it bounds NOTHING for a
      // single-path request, and nothing for the final path of any request: on those, the
      // record simply runs to completion regardless of whether the parent is still there.
      // `disconnect` below is what actually catches that case, once the interrupted record's
      // replay yields control back to the event loop (a parent SIGKILL mid-sweep was verified
      // to exit within one loop turn -- observed <5s, 2026-09-01). This check narrows the WORST
      // case for a multi-record sweep; it does not, on its own, bound any one record's replay.
      if (orphaned()) process.exit(0);
      states.push(stateOf(dir, request.viewer));
    }
    send({ id: request.id, states, replays: replays - before } satisfies StateReply);
  } catch (err) {
    // AN UNUSABLE REQUEST IS ONE MESSAGE'S FAILURE, NOT THE SWEEPER'S DEATH -- mirrors
    // links-sweeper-child.ts's per-message try/catch. `states` comes back empty (never
    // fabricated), which the client's own length check (state-sweeper.ts) turns into a named
    // rejection for exactly this request. It does not resolve empty, and it does not take the
    // warm cache down for every other question this process might still be asked.
    send({ id: request.id, states: [], replays: replays - before } satisfies StateReply);
  }
});

// THE PARENT IS THE ONLY REASON THIS EXISTS. `disconnect` fires when the channel closes, which
// includes the parent being killed outright. It covers an IDLE sweeper, which is the only kind
// that can hear it; a sweeping one is covered by the `orphaned()` check above.
process.on("disconnect", () => { process.exit(0); });

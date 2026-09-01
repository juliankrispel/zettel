// tools/zettel-cli/src/state-sweeper-child.ts
//
// THE SHELF'S STATE, IN A PROCESS THAT HAS NOTHING ELSE TO DO.
//
// WHY A PROCESS AND NOT AN await -- the same reason links-sweeper-child.ts gives, measured for
// this question rather than inherited: reading every record's threads on this repository's own
// shelf is 3.31s of CRDT replay across 38 records (2026-09-01). It is not slow because it waits;
// it is arithmetic on a core, and there is no arrangement of awaits that lets a single-threaded
// process answer a seat while it is doing that.
//
// A PROCESS RATHER THAN A WORKER THREAD, for the boring reason its sibling gives: this package
// runs from source through the tsx loader and from a tarball as bundled JS, and `spawnArgsFor`
// already knows how to start each. A worker_thread does not inherit tsx's resolver.
//
// THE CACHE LIVES HERE, not in the butler. Keyed by (viewer, txn count): the viewer because "what
// does julian owe" and "what does atlas owe" are different questions about the same bytes, and
// the count because it is the only cheap thing that changes when a record changes. Nothing on
// disk; reading never writes.
import { readdirSync } from "node:fs";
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

const txnCount = (dir: string): number => {
  try {
    return readdirSync(join(dir, "txns")).length;
  } catch {
    return -1; // no txns directory is a real state, and a distinct one from "zero txns"
  }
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
  const states: (RecordConversation | UnreadableRecord)[] = [];
  for (const dir of request.paths) {
    // THE RECORD BOUNDARY IS WHERE AN ORPHAN BECOMES CHECKABLE WITHOUT A LOOP. `disconnect` is an
    // event and this sweep is not an await, so a child whose server was SIGKILLed mid-sweep would
    // otherwise finish the whole shelf as an orphan. This bounds that at one record's replay --
    // the honest limit of what a process can promise about a signal its parent never sent.
    if (orphaned()) process.exit(0);
    states.push(stateOf(dir, request.viewer));
  }
  send({ id: request.id, states, replays: replays - before } satisfies StateReply);
});

// THE PARENT IS THE ONLY REASON THIS EXISTS. `disconnect` fires when the channel closes, which
// includes the parent being killed outright. It covers an IDLE sweeper, which is the only kind
// that can hear it; a sweeping one is covered by the `orphaned()` check above.
process.on("disconnect", () => { process.exit(0); });

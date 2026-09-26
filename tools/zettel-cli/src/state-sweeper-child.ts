// tools/zettel-cli/src/state-sweeper-child.ts
//
// THE SHELF'S STATE, IN A PROCESS THAT HAS NOTHING ELSE TO DO.
//
// WHY A PROCESS AND NOT AN await -- the same reason links-sweeper-child.ts gives, measured for
// this question rather than inherited: the shipped route's cold sweep is 13.6s across this
// repository's own shelf (measured 2026-09-01, 42 records). Of that, 3.31s is CRDT replay proper
// -- reading every record's threads -- and the rest is `readRecord`'s own JSON parsing and
// this child's own tsx boot; the difference between 38 and 42 records accounts for well under a
// second of the gap, not most of it. None of it is waiting: it is arithmetic and I/O on a core,
// and there is no arrangement of awaits that lets a single-threaded process answer a seat while
// it is doing that -- which makes the argument for a child process STRONGER at 13.6s than it
// would be at 3.31s alone, not weaker.
//
// 2026-09-26: that "rest" is what `openRecord` removes. Measured across this machine's 38 held
// records: 3722ms of `readRecord` becomes 1623ms once snapshots exist (2.3x), and 3621ms with
// none (1.03x -- no regression). The first sweep against an EMPTY cache costs 5823ms because it
// stops to build; that is one-time per machine, not per host start, since the cache is on disk
// and outlives the process. This child is the right place to pay it: a background process with
// nothing else to do, warming a cache that every foreground read then uses.
//
// A PROCESS RATHER THAN A WORKER THREAD, for the boring reason its sibling gives: this package
// runs from source through the tsx loader and from a tarball as bundled JS, and `spawnArgsFor`
// already knows how to start each. A worker_thread does not inherit tsx's resolver.
//
// THE CACHE LIVES HERE, not in the butler. Keyed by (viewer, dir) TOGETHER, with txn count as the
// entry's own invalidation stamp: the viewer because "what does julian owe" and "what does atlas
// owe" are different questions about the same bytes, the dir because it names which record, and
// the count because it is the only cheap thing that changes when a record changes. Nothing on
// disk; reading never writes.
//
// (viewer, dir) IS THE KEY, NOT dir ALONE WITH viewer MERELY COMPARED INSIDE THE ENTRY (fix round
// 2, finding F5). A dir-only key means one cache slot per record, shared by every viewer who ever
// asks about it -- so two seats alternating shelf opens invalidate EACH OTHER on every poll: seat
// A's read fills the slot, seat B's next read misses (wrong viewer), overwrites it, and seat A's
// read after that misses again. Each miss pays a FULL cold sweep (13.6s, see this file's header),
// indefinitely, for as long as two seats stay active, rather than once per server lifetime. This
// repository routinely has a human seat and one or more agent seats live at once, and unlike the
// link sweeper (a rare verb) this one is spawned by the front door and polled continuously.
import { defaultKeysRoot } from "./keystore.ts";
import { defaultStateDir } from "./discovery.ts";
import { landedStateOf } from "./landed-state.ts";
import { conversationOf, titleOf, type RecordActivity, type RecordConversation, type RecordTitle, type UnreadableRecord } from "./shelf-state.ts";
import { scanChanges } from "./change-scan.ts";
import { openRecord } from "./open-record.ts";

/** One question: which records, for whom. Paths, because a name is a fact about a shelf. */
interface ConversationRequest {
  readonly id: number;
  readonly paths: readonly string[];
  readonly viewer: string;
}

/** What moved in these records -- viewer-independent, so no seat is named. */
interface ActivityRequest {
  readonly id: number;
  readonly paths: readonly string[];
  readonly activity: true;
}

interface TitleRequest {
  readonly id: number;
  readonly paths: readonly string[];
  readonly titles: true;
}

export type StateRequest = ConversationRequest | ActivityRequest | TitleRequest;

export interface StateReply {
  readonly id: number;
  /** One entry per path asked about, in the same order. Never short, never reordered. */
  readonly states: readonly (RecordConversation | UnreadableRecord)[];
  /** How many records this call actually replayed, cache misses only. The cost gate reads it. */
  readonly replays: number;
}

export interface ActivityReply {
  readonly id: number;
  /** One entry per path asked about, in the same order. `null` is "could not read it". */
  readonly activity: readonly (RecordActivity | null)[];
  readonly replays: number;
}

export interface TitleReply {
  readonly id: number;
  /** One entry per path asked about, in the same order. Never short, never reordered. */
  readonly titles: readonly RecordTitle[];
  readonly replays: number;
}

export type SweeperReply = StateReply | ActivityReply | TitleReply;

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

// THE KEYSTORE THIS CHILD READS SEALED RECORDS WITH (spec §8.1, §8.2). Derived from THIS
// process's environment rather than threaded through the request, because it is derived from the
// environment at every other layer too: the sweeper is spawned by the host with the host's own
// env inherited, and `defaultKeysRoot` reads exactly the `XDG_DATA_HOME` the host read. A host
// started with an EXPLICIT `--keys-root` override that differs from its own environment is the
// one case this does not follow; a sealed record then lands as `{ unknown: <the §8.2 refusal> }`
// on that shelf row -- an honest "I could not read this", never a wrong reading.
const KEYS_ROOT = defaultKeysRoot(process.env);
/**
 * The snapshot cache, named from the inherited environment exactly as `KEYS_ROOT` is.
 *
 * `spawn` passes no `env`, so this child inherits the host's, and both therefore resolve the same
 * directory. Written out rather than left to `openRecord`'s default so that the sharing is a
 * visible fact of this file: the host and this process read and write ONE cache, and two
 * processes racing to write the same record's snapshot is safe because the write is atomic and
 * both answers are correct.
 */
const STATE_ROOT = defaultStateDir(process.env);

// RECURSIVE, MIRRORING `readDir`'s OWN WALK (doc-io.ts) -- load-bearing, not incidental, and NOT
// TO BE "SIMPLIFIED" BACK TO A FLAT `readdirSync(...).length`. Every namespaced seat this repo
// has (advisor/, cc/, agent/, import/) writes to `txns/<namespace>/<seat>.<range>.json`, one
// directory level `readDir` descends into and a flat count would never see. A cache keyed on a
// flat count leaves the key UNCHANGED when a namespaced agent replies, so it serves the
// pre-reply answer for the life of the server process -- exactly the case this feature exists to
// report ("an agent replied, you owe a turn"). Measured 2026-09-01: 27 of ~40 records on this
// repository's own shelf have nested txn directories (`docs/roadmap.zettel`: 196 top-level
// entries, 405 total). Still a cheap directory-entry count: no file contents, no parsing.
interface Cached {
  readonly dir: string;
  readonly count: number;
  readonly state: RecordConversation | UnreadableRecord;
}

/** What moved, keyed by dir alone: it says who wrote what, never who has read it. */
interface CachedActivity {
  readonly count: number;
  readonly activity: RecordActivity | null;
}
// `\0` CANNOT APPEAR IN A FILESYSTEM PATH OR A SEAT NAME, so joining on it is a safe, unambiguous
// composite key -- no viewer/dir pair can collide with a different pair's key.
const cacheKeyOf = (viewer: string, dir: string): string => `${viewer}\0${dir}`;
const cache = new Map<string, Cached>();
const activityCache = new Map<string, CachedActivity>();

let replays = 0;

/** `scanChanges` mapped to the wire's shape: filenames and seats, no seqs. */
const summarise = (baseJson: string, txns: Parameters<typeof scanChanges>[1], dir: string): RecordActivity => {
  const scan = scanChanges(baseJson, txns, { keysRoot: KEYS_ROOT, dir });
  return {
    edits: scan.edits.map(({ file, seat }) => ({ file, seat })),
    truncated: scan.truncated,
    retitledBy: scan.retitledBy,
    createdBy: scan.createdBy,
  };
};

/** What moved in one record. A cache hit costs nothing; a miss is one replay, shared with `stateOf`. */
const activityOf = (dir: string): RecordActivity | null => {
  const count = landedStateOf(dir);
  const hit = activityCache.get(dir);
  if (hit !== undefined && hit.count === count) return hit.activity;
  replays++;
  let activity: RecordActivity | null;
  try {
    const read = openRecord(dir, { keysRoot: KEYS_ROOT, stateRoot: STATE_ROOT });
    activity = summarise(read.baseJson, read.txns, dir);
  } catch {
    // ABSENCE REFUSES: null is "this record could not be read", never "nothing has happened here".
    activity = null;
  }
  activityCache.set(dir, { count, activity });
  return activity;
};

const stateOf = (dir: string, viewer: string): RecordConversation | UnreadableRecord => {
  const count = landedStateOf(dir);
  const key = cacheKeyOf(viewer, dir);
  const hit = cache.get(key);
  if (hit !== undefined && hit.count === count) return hit.state;
  replays++;
  let state: RecordConversation | UnreadableRecord;
  try {
    // ONE READ, TWO ANSWERS. The conversation and the activity summary are both derived from this
    // record's transactions, and reading them twice would double the sweep's only real cost. The
    // activity is cached by dir alone because it names no viewer.
    const read = openRecord(dir, { keysRoot: KEYS_ROOT, stateRoot: STATE_ROOT });
    state = conversationOf(read.doc, viewer);
    activityCache.set(dir, { count, activity: summarise(read.baseJson, read.txns, dir) });
  } catch (err) {
    activityCache.set(dir, { count, activity: null });
    // ONE RECORD'S FAILURE, NOT THE SWEEP'S. Reported against its own path so the shelf can say
    // "unknown" about exactly this row and stay truthful about every other one.
    state = { unknown: err instanceof Error ? err.message : String(err) };
  }
  cache.set(key, { dir, count, state });
  return state;
};

const titleOfPath = (dir: string): RecordTitle => {
  replays++;
  try {
    return titleOf(openRecord(dir, { keysRoot: KEYS_ROOT, stateRoot: STATE_ROOT }).doc);
  } catch (err) {
    return { unknown: err instanceof Error ? err.message : String(err) };
  }
};

// EVICT WHAT FELL OFF THE SHELF (fix round 2, finding F5, deferred from round 1). Every request
// this child answers carries the CURRENT complete shelf (state-sweeper.ts's `conversationsFor`
// is always called with the full path list, never a subset) -- so any cached entry whose `dir`
// is not in the request just answered names a record that left the shelf, and nothing will ever
// ask about it again. Left in place, it is a slow, unbounded leak: one stale entry per
// (viewer, retired-record) pair, for the life of the server process. Runs after every request
// rather than only on a miss, so a shelf that only ever shrinks still empties its cache instead
// of accreting dead weight one retirement at a time.
const evictOffShelf = (onShelf: ReadonlySet<string>): void => {
  for (const [key, entry] of cache) {
    if (!onShelf.has(entry.dir)) cache.delete(key);
  }
  for (const dir of activityCache.keys()) {
    if (!onShelf.has(dir)) activityCache.delete(dir);
  }
};

process.on("message", (raw: unknown) => {
  const request = raw as StateRequest;
  const before = replays;
  try {
    if ("titles" in request) {
      const titles: RecordTitle[] = [];
      for (const dir of request.paths) {
        if (orphaned()) process.exit(0);
        titles.push(titleOfPath(dir));
      }
      send({ id: request.id, titles, replays: replays - before } satisfies TitleReply);
      return;
    }
    if ("activity" in request) {
      const activity: (RecordActivity | null)[] = [];
      for (const dir of request.paths) {
        if (orphaned()) process.exit(0);
        activity.push(activityOf(dir));
      }
      send({ id: request.id, activity, replays: replays - before } satisfies ActivityReply);
      return;
    }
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
    // `request.paths` IS THE WHOLE SHELF, EVERY TIME (the parent's own `conversationsFor` is
    // always called with the full, freshly-`refreshed()` path list -- state-sweeper.ts, serve.ts)
    // -- so it is exactly the ground truth eviction needs. Only reached on a request this process
    // could actually answer; a malformed one below leaves the cache untouched rather than
    // guessing at a shelf it never saw.
    evictOffShelf(new Set(request.paths));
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

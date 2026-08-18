// tools/zettel-cli/src/links-sweeper-child.ts
//
// THE SWEEP, IN A PROCESS THAT HAS NOTHING ELSE TO DO.
//
// WHY A PROCESS AND NOT AN await. `backlinksTo` is not slow because it waits — it is slow because
// it replays every record's transaction log through the CRDT, which is arithmetic on a core.
// Measured on this repository's own shelf: 9.1s cold, of which one record (`roadmap`, 383 txns) is
// 4.5s. Yielding to the event loop between records was tried and measured: it moved the butler
// from "2 requests served in 9.1s" to "12 requests served, p90 1.5s, worst 4.5s", because the
// worst case is one record, not the shelf. There is no arrangement of awaits that makes a
// single-threaded process answer a seat while it is doing that arithmetic. So the arithmetic moves
// off the thread that holds the seats.
//
// A PROCESS RATHER THAN A WORKER THREAD, for one boring reason: this package runs two ways (from
// source through the tsx loader, from a tarball as bundled JS), and `spawnArgsFor` already knows
// how to start each of them — it is how `zettel serve` itself is started. A worker_thread does not
// inherit tsx's resolver (verified: a worker entry loads, then fails on the first `./x.js`
// specifier inside a workspace package), so it would need a second, parallel loader story whose
// only proof would be running it.
//
// THE CACHE LIVES HERE, not in the butler. One sweeper per server, held for the life of the
// process, so the second question about any record is answered from the same warm `createSweep`
// map the design already gates (`sweeps()`, gate 6). Nothing on disk; reading never writes.
import { backlinksTo, createSweep, diskIo, type Sweep } from "./links-verb.ts";
import { shelve } from "./shelf-names.ts";

/**
 * One question: whose backlinks, against which shelf.
 *
 * THE SHELF TRAVELS AS THE PATHS IT WAS BUILT FROM, not as a `Shelf`. Two reasons, and the second
 * is the one that matters. The channel is JSON, and a `Shelf` carries a `Map` (`byCandidate`)
 * which arrives on the other side as `{}` — a shelf that answers no name, silently, which is how
 * this was first written and how it failed. And `shelfFor` IS `shelve(paths)`: handing over the
 * paths and re-running the one constructor gives a shelf built by the same code from the same
 * input, rather than a second definition of what a shelf is that happens to survive serialization.
 */
export interface SweepRequest {
  readonly id: number;
  /** Every record on the caller's shelf, by absolute realpath — `shelve`'s own input. */
  readonly paths: readonly string[];
  /** Which of them is being asked about. A path, because a name is a fact about the shelf. */
  readonly targetPath: string;
}

/**
 * One backlink, flattened to strings.
 *
 * `path` rides along beside `record` because the caller's own policy needs it — the butler drops a
 * record's citations of itself — and a name is not a path. Nothing structural (`PositionId`, the
 * `LinkSite` union) crosses the channel: what a caller cannot use, it should not be handed.
 */
export interface SweptBacklink {
  readonly record: string;
  readonly path: string;
  readonly handle: string;
  readonly snippet: string;
}

export type SweepReply =
  | { readonly id: number; readonly ok: true; readonly backlinks: readonly SweptBacklink[] }
  /** Something went wrong sweeping. A REASON, never an empty list: absence refuses, it never substitutes. */
  | { readonly id: number; readonly ok: false; readonly error: string };

// NOTHING BUT TYPES IS EXPORTED ABOVE THIS LINE, and nothing but types may be: everything below
// runs at import, so a value exported from here would be a value nobody can import without
// starting a sweeper. The client reaches this module through `import type` only, which is erased.

// Started with no channel, this is a program with nobody to answer. Say so and stop, rather than
// sitting alive holding a shelf nobody asked about.
if (process.send === undefined) {
  process.stderr.write("zettel: links-sweeper is spawned with an IPC channel by a server; it has no command line\n");
  process.exit(2);
}

const send = process.send.bind(process);

// WHO THIS PROCESS WAS BORN UNDER, read once, at the only moment it is still true. Everything
// below asks "am I still that process's child?" — and asks it that way, rather than `ppid === 1`,
// because the reaper a dead parent's children are handed to is the platform's business (launchd
// here, an init or a subreaper elsewhere) and none of it is this program's business to predict.
const BORN_UNDER = process.ppid;
const orphaned = (): boolean => process.ppid !== BORN_UNDER;

/**
 * THE SWEEP, WITH ITS PARENT CHECKED AT EVERY RECORD.
 *
 * `disconnect` below is an EVENT, and a sweep is not an await — it is seconds of synchronous CRDT
 * replay (9.1s cold on this repository's own shelf; see links-verb.ts). Nothing can be delivered
 * to a loop that is not turning, so a child whose server is SIGKILLed mid-sweep finishes the whole
 * shelf first, as an orphan, for a record that may already have been deleted underneath it.
 * Measured 2026-08-18: three of them in one afternoon, `PPID 1` (task board row 71).
 *
 * The record boundary is where that becomes checkable without a loop, because it is the one place
 * this program is between two pieces of arithmetic. It bounds the orphan at ONE record's replay
 * rather than the shelf's — the honest limit of what a process can promise about a signal its
 * parent never got the chance to act on.
 */
const abandonIfOrphaned = (inner: Sweep): Sweep => ({
  outboundFor: (shelved) => {
    if (orphaned()) process.exit(0);
    return inner.outboundFor(shelved);
  },
  sweeps: () => inner.sweeps(),
});

const sweep = abandonIfOrphaned(createSweep(diskIo));

process.on("message", (raw: unknown) => {
  const request = raw as SweepRequest;
  try {
    const shelf = shelve(request.paths);
    const target = shelf.docs.find((doc) => doc.path === request.targetPath);
    // A target off the shelf is not "no backlinks" — it is a question this sweeper cannot answer.
    if (target === undefined) {
      return void send({
        id: request.id,
        ok: false,
        error: `${request.targetPath} is not on the shelf this sweep was given, so its citations cannot be read`,
      } satisfies SweepReply);
    }
    const backlinks: readonly SweptBacklink[] = backlinksTo(shelf, target, sweep).map((back) => ({
      record: back.from.name,
      path: back.from.path,
      handle: back.site.handle,
      snippet: back.snippet,
    }));
    send({ id: request.id, ok: true, backlinks } satisfies SweepReply);
  } catch (err) {
    // A record that cannot be read is one record's failure, not the sweeper's death: report it
    // against the id that asked and stay up for the next question.
    send({ id: request.id, ok: false, error: err instanceof Error ? err.message : String(err) } satisfies SweepReply);
  }
});

// THE PARENT IS THE ONLY REASON THIS EXISTS. `disconnect` fires when the channel closes, which
// includes the parent being killed outright — so this cannot become one of the orphans this
// repository has counted before (38 butlers, 55 surface processes). The parent kills it too; this
// is the half that survives the parent not getting the chance.
//
// It is HALF of that half, and saying so is the correction row 71 bought: this line covers an IDLE
// sweeper, which is the only kind that can hear it. A sweeping one hears nothing until the
// arithmetic yields, and `abandonIfOrphaned` above is what watches for it there.
process.on("disconnect", () => { process.exit(0); });

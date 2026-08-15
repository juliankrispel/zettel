// tools/zettel-cli/src/links-sweeper.ts
//
// The near end of the sweeper channel: what a server holds so that "what links here" never runs
// on the thread that holds the seats. See links-sweeper-child.ts for why this is a process.
//
// ONE SWEEPER PER SERVER, SPAWNED ON THE FIRST QUESTION. A server that is never asked for
// backlinks never starts one; a server asked twice pays for one, and the second answer comes out
// of the child's warm cache.
import { spawn, type ChildProcess } from "node:child_process";
import { linksSweeperEntry, spawnArgsFor } from "./paths.ts";
import type { SweepReply, SweepRequest, SweptBacklink } from "./links-sweeper-child.ts";
import type { Shelf, Shelved } from "./shelf-names.ts";

export type { SweptBacklink };

export interface LinkSweeper {
  /**
   * Every citation of `target` on `shelf`, swept elsewhere.
   *
   * REJECTS rather than resolving empty when the sweep could not be run — a dead child, a channel
   * that will not carry, a record that will not load. "Nobody cites this" and "I could not look"
   * are different answers and the caller must be able to tell them apart. Absence refuses; it
   * never substitutes.
   */
  backlinksTo(shelf: Shelf, target: Shelved): Promise<readonly SweptBacklink[]>;
  /**
   * The pid currently doing the sweeping, or null if nothing has been asked yet.
   *
   * INSTRUMENTATION WITH A JOB, the same job `Sweep.sweeps()` has: a test that only asserted the
   * ANSWER would pass just as well if this ran in the caller's own loop, which is the entire
   * defect. A pid that is not ours is the only observable difference between "off the thread" and
   * "off the thread in the comments".
   */
  pid(): number | null;
  /** Stop sweeping and let the process go. Idempotent; a later question refuses rather than respawns. */
  close(): void;
}

/** How a sweeper is started, injectable so the client's own behaviour is testable without one. */
export type SpawnSweeper = () => ChildProcess;

const spawnSweeper: SpawnSweeper = () =>
  spawn(process.execPath, spawnArgsFor(linksSweeperEntry()), {
    // stderr inherited: a sweeper that cannot start should say so where the server's operator is
    // already looking, rather than into a pipe nobody drains.
    stdio: ["ignore", "ignore", "inherit", "ipc"],
  });

export const createLinkSweeper = (start: SpawnSweeper = spawnSweeper): LinkSweeper => {
  let child: ChildProcess | null = null;
  let closed = false;
  let nextId = 0;
  const pending = new Map<number, { resolve: (rows: readonly SweptBacklink[]) => void; reject: (err: Error) => void }>();

  /**
   * AN OUTSTANDING QUESTION IS A REASON TO STAY ALIVE; AN IDLE SWEEPER IS NOT.
   *
   * The IPC channel is a libuv handle, so a referenced one keeps its owner's event loop running:
   * left referenced, a butler that had answered one backlinks request would never exit again.
   * Unreferenced unconditionally, the opposite failure — measured, not imagined — a caller with
   * no other handle (a test, a one-shot command) empties its loop while the sweep is still
   * running and exits with the promise unsettled, which node reports as "unsettled top-level
   * await" and a program reports as nothing at all. So the channel is referenced exactly while
   * somebody is waiting on an answer.
   */
  const tune = (): void => {
    if (pending.size > 0) child?.channel?.ref();
    else child?.channel?.unref();
  };

  /** Settle one question and let the channel go if it was the last. */
  const forget = (id: number): void => {
    pending.delete(id);
    tune();
  };

  /**
   * The channel is gone. Everyone waiting on it is told WHY, and the next question starts a fresh
   * sweeper — a crash mid-sweep costs the warm cache, not the feature.
   */
  const drop = (why: string, dead: ChildProcess): void => {
    if (child === dead) child = null;
    const waiting = [...pending.values()];
    pending.clear();
    for (const one of waiting) one.reject(new Error(why));
  };

  const living = (): ChildProcess => {
    if (child !== null) return child;
    const started = start();
    started.on("message", (raw: unknown) => {
      const reply = raw as SweepReply;
      const waiting = pending.get(reply.id);
      if (waiting === undefined) return; // an answer to a question already abandoned
      forget(reply.id);
      if (reply.ok) waiting.resolve(reply.backlinks);
      else waiting.reject(new Error(reply.error));
    });
    started.on("error", (err: Error) => drop(`the link sweeper could not be started: ${err.message}`, started));
    started.on("exit", (code, signal) => drop(`the link sweeper stopped (code ${code}, signal ${signal})`, started));
    // The PROCESS handle is unreferenced for good: a live sweeper waiting for its next question is
    // not a reason for anybody's loop to keep turning. Its CHANNEL is referenced only while a
    // question is outstanding — see `tune`.
    started.unref();
    child = started;
    tune();
    return started;
  };

  return {
    backlinksTo: (shelf, target) =>
      new Promise((resolve, reject) => {
        if (closed) return void reject(new Error("this link sweeper is closed"));
        const id = nextId++;
        // See SweepRequest: the shelf crosses as the paths it was built from, because a Map does
        // not survive the channel and `shelve` is the one thing that builds a shelf.
        const request: SweepRequest = { id, paths: shelf.docs.map((doc) => doc.path), targetPath: target.path };
        pending.set(id, { resolve, reject });
        const sweeper = living();
        tune();
        // `send` is asynchronous and its callback is the only place a write failure surfaces —
        // an unchecked send on a broken channel loses the question in silence.
        sweeper.send(request, (err) => {
          if (err === null || !pending.has(id)) return;
          forget(id);
          reject(new Error(`the link sweeper could not be reached: ${err.message}`));
        });
      }),
    pid: () => child?.pid ?? null,
    close: () => {
      closed = true;
      const dead = child;
      child = null;
      if (dead === null) return;
      drop("the link sweeper was closed while this question was outstanding", dead);
      dead.kill();
    },
  };
};

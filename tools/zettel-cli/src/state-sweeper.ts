// tools/zettel-cli/src/state-sweeper.ts
//
// The near end of the state-sweeper channel: what a server holds so that "what does this shelf
// owe me" never runs on the thread that holds the seats. See state-sweeper-child.ts for why this
// is a process. Modelled on links-sweeper.ts deliberately, including its refusal discipline --
// "nothing is owed" and "I could not look" are different answers.
import { spawn, type ChildProcess } from "node:child_process";
import { stateSweeperEntry, spawnArgsFor } from "./paths.ts";
import type { StateRequest, SweeperReply } from "./state-sweeper-child.ts";
import type { RecordActivity, RecordConversation, RecordTitle, UnreadableRecord } from "./shelf-state.ts";
import { landedStateOf } from "./landed-state.ts";

export type RecordState = RecordConversation | UnreadableRecord;

export interface StateSweeper {
  /**
   * Every named record's conversation, for this viewer, swept elsewhere.
   *
   * REJECTS rather than resolving empty when the sweep could not be RUN at all -- a dead child, a
   * channel that will not carry. A single record that will not LOAD is a different thing and comes
   * back as its own `unknown` entry: the shelf can still render every other row.
   */
  conversationsFor(paths: readonly string[], viewer: string): Promise<ReadonlyMap<string, RecordState>>;
  /**
   * What moved in each record -- who wrote body or title transactions, and which files they are.
   *
   * NO VIEWER, deliberately: this says who wrote what, never who has read it. The shelf's marks
   * are the browser's projection of this against its own attention ledger (change-awareness spec,
   * slice 1), so a second reader on the same host shares this answer and its cache.
   *
   * `null` for a record that could not be read -- never a zeroed summary.
   */
  activityFor(paths: readonly string[]): Promise<ReadonlyMap<string, RecordActivity | null>>;
  /** Document titles, re-derived in the child only when that record's landed state changes. */
  titlesFor(paths: readonly string[], onShelf?: readonly string[]): Promise<ReadonlyMap<string, RecordTitle>>;
  /**
   * The pid currently sweeping, or null if nothing has been asked yet.
   *
   * INSTRUMENTATION WITH A JOB: a test that only asserted the ANSWER would pass just as well if
   * this ran in the caller's own loop, which is the entire defect.
   */
  pid(): number | null;
  /** How many records have actually been replayed, cumulative. The cache gate reads this. */
  replays(): number;
  /** How many questions crossed into the child, cumulative. Cache hits do not. */
  roundTrips(): number;
  /** Stop sweeping and let the process go. Idempotent; a later question refuses rather than respawns. */
  close(): void;
}

export type SpawnSweeper = () => ChildProcess;

const spawnSweeper: SpawnSweeper = () =>
  spawn(process.execPath, spawnArgsFor(stateSweeperEntry()), {
    // stderr inherited: a sweeper that cannot start should say so where the operator is already
    // looking, rather than into a pipe nobody drains.
    stdio: ["ignore", "ignore", "inherit", "ipc"],
  });

export const createStateSweeper = (start: SpawnSweeper = spawnSweeper): StateSweeper => {
  let child: ChildProcess | null = null;
  let closed = false;
  let nextId = 0;
  let replayed = 0;
  let trips = 0;
  const titles = new Map<string, { readonly landed: number; readonly title: RecordTitle }>();
  type Pending = {
    paths: readonly string[];
    reject: (err: Error) => void;
  } & ({
    kind: "states";
    resolve: (states: ReadonlyMap<string, RecordState>) => void;
  } | {
    kind: "titles";
    resolve: (titles: ReadonlyMap<string, RecordTitle>) => void;
  } | {
    kind: "activity";
    resolve: (activity: ReadonlyMap<string, RecordActivity | null>) => void;
  });
  const pending = new Map<number, Pending>();

  /**
   * AN OUTSTANDING QUESTION IS A REASON TO STAY ALIVE; AN IDLE SWEEPER IS NOT. The IPC channel is
   * a libuv handle, so a referenced one keeps its owner's loop running: left referenced, a butler
   * that had answered one shelf-state request would never exit again. Unreferenced
   * unconditionally, the opposite failure -- a caller with no other handle empties its loop while
   * the sweep is still running and exits with the promise unsettled.
   */
  const tune = (): void => {
    if (pending.size > 0) child?.channel?.ref();
    else child?.channel?.unref();
  };

  const forget = (id: number): void => {
    pending.delete(id);
    tune();
  };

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
      const reply = raw as SweeperReply;
      const waiting = pending.get(reply.id);
      if (waiting === undefined) return; // an answer to a question already abandoned
      forget(reply.id);
      const values = waiting.kind === "titles"
        ? ("titles" in reply ? reply.titles : [])
        : waiting.kind === "activity"
          ? ("activity" in reply ? reply.activity : [])
          : ("states" in reply ? reply.states : []);
      // A REPLY WHOSE LENGTH DOESN'T MATCH THE QUESTION IS REFUSED, NOT PATCHED OVER. The
      // `StateReply` contract above promises "never short, never reordered" -- a promise nothing
      // enforced until this check existed. Looping with `reply.states[at] !== undefined` would
      // silently build a map missing whole records (a short reply) or silently drop extras (a
      // long one), which is the `?? ""` substitution shape this house rejects: absence must
      // refuse, never stand in for an answer.
      if (values.length !== waiting.paths.length) {
        waiting.reject(new Error(
          `the state sweeper answered ${values.length} record(s) for a question about ${waiting.paths.length}`,
        ));
        return;
      }
      // A malformed `replays` count (missing, NaN, non-integer) is ignored rather than added --
      // one bad reply must not poison `replays()` with NaN for the sweeper's life, which would
      // make the cache-cost gate silently pass anything ever after.
      if (Number.isInteger(reply.replays)) replayed += reply.replays;
      // THE CHILD ANSWERS IN THE ORDER IT WAS ASKED, so the map is built here rather than crossing
      // the channel: a Map does not survive JSON, and rebuilding it from the caller's own path
      // list is what keeps "every path asked about comes back" checkable.
      if (waiting.kind === "titles") {
        const out = new Map<string, RecordTitle>();
        waiting.paths.forEach((path, at) => out.set(path, values[at] as RecordTitle));
        waiting.resolve(out);
      } else if (waiting.kind === "activity") {
        const out = new Map<string, RecordActivity | null>();
        waiting.paths.forEach((path, at) => out.set(path, (values[at] ?? null) as RecordActivity | null));
        waiting.resolve(out);
      } else {
        const out = new Map<string, RecordState>();
        waiting.paths.forEach((path, at) => out.set(path, values[at] as RecordState));
        waiting.resolve(out);
      }
    });
    started.on("error", (err: Error) => drop(`the state sweeper could not be started: ${err.message}`, started));
    started.on("exit", (code, signal) => drop(`the state sweeper stopped (code ${code}, signal ${signal})`, started));
    // The PROCESS handle is unreferenced for good: a live sweeper waiting for its next question is
    // not a reason for anybody's loop to keep turning. Its CHANNEL is referenced only while a
    // question is outstanding -- see `tune`.
    started.unref();
    child = started;
    tune();
    return started;
  };

  return {
    activityFor: (paths) =>
      new Promise((resolve, reject) => {
        if (closed) return void reject(new Error("this state sweeper is closed"));
        if (paths.length === 0) return void resolve(new Map());
        const id = nextId++;
        const request: StateRequest = { id, paths, activity: true };
        pending.set(id, { kind: "activity", paths, resolve, reject });
        const sweeper = living();
        tune();
        trips++;
        sweeper.send(request, (err) => {
          if (err === null || !pending.has(id)) return;
          forget(id);
          reject(new Error(`the state sweeper could not be reached: ${err.message}`));
        });
      }),
    conversationsFor: (paths, viewer) =>
      new Promise((resolve, reject) => {
        if (closed) return void reject(new Error("this state sweeper is closed"));
        if (paths.length === 0) return void resolve(new Map());
        const id = nextId++;
        const request: StateRequest = { id, paths, viewer };
        pending.set(id, { kind: "states", paths, resolve, reject });
        const sweeper = living();
        tune();
        trips++;
        // `send` is asynchronous and its callback is the only place a write failure surfaces --
        // an unchecked send on a broken channel loses the question in silence.
        sweeper.send(request, (err) => {
          if (err === null || !pending.has(id)) return;
          forget(id);
          reject(new Error(`the state sweeper could not be reached: ${err.message}`));
        });
      }),
    titlesFor: async (paths, shelfPaths = paths) => {
      if (closed) throw new Error("this state sweeper is closed");
      const states = new Map<string, number | null>();
      const changed: string[] = [];
      let freshTitles: ReadonlyMap<string, RecordTitle> = new Map();
      for (const path of paths) {
        let landed: number | null = null;
        try { landed = landedStateOf(path); }
        catch { /* unreadable state is never cached */ }
        states.set(path, landed);
        const hit = titles.get(path);
        if (landed === null || hit === undefined || hit.landed !== landed) changed.push(path);
      }

      if (changed.length > 0) {
        freshTitles = await new Promise<ReadonlyMap<string, RecordTitle>>((resolve, reject) => {
          const id = nextId++;
          const request: StateRequest = { id, paths: changed, titles: true };
          pending.set(id, { kind: "titles", paths: changed, resolve, reject });
          const sweeper = living();
          tune();
          trips++;
          sweeper.send(request, (err) => {
            if (err === null || !pending.has(id)) return;
            forget(id);
            reject(new Error(`the state sweeper could not be reached: ${err.message}`));
          });
        });
        for (const path of changed) {
          const landed = states.get(path);
          const title = freshTitles.get(path);
          if (landed !== null && landed !== undefined && title !== undefined) titles.set(path, { landed, title });
        }
      }

      // A scoped read skips archives; it does not remove them from the library or its cache.
      const onShelf = new Set(shelfPaths);
      for (const path of titles.keys()) if (!onShelf.has(path)) titles.delete(path);
      const answer = new Map<string, RecordTitle>();
      for (const path of paths) {
        const title = titles.get(path)?.title ?? freshTitles.get(path);
        if (title !== undefined) answer.set(path, title);
      }
      return answer;
    },
    pid: () => child?.pid ?? null,
    replays: () => replayed,
    roundTrips: () => trips,
    close: () => {
      closed = true;
      const dead = child;
      child = null;
      if (dead === null) return;
      drop("the state sweeper was closed while this question was outstanding", dead);
      dead.kill();
    },
  };
};

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  startAttendLoop,
  type AttendHost,
  type AttendTurnResult,
  type SettlementStatus,
} from "../src/attend.ts";
import type { Wake } from "../src/watch/decide.ts";
import { routeWake } from "../src/watch/dispatch.ts";

const SEAT = "agent/host-loop";
const DIR = "/tmp/host-loop.zettel";
const burst: readonly Wake[] = ["one", "two", "three", "four"].map((name, index) => ({
  file: `julian.${name}.json`,
  from: "julian",
  seq: index + 1,
}));

const status = (threads: readonly string[]): SettlementStatus => ({
  settled: threads.length === 0,
  seat: SEAT,
  unansweredCount: threads.length,
  threads,
});

const readyRuntime = {
  start: async (): Promise<void> => {},
  onExit: (_listener: (error: Error) => void): void => {},
};

test("a delivered four-thread wake schedules turns until the durable record is clear, with no poll or chat nudge", async () => {
  let deliver: ((wakes: readonly Wake[]) => void) | undefined;
  let live = status(["thread-a", "thread-b", "thread-c"]);
  const prompts: string[] = [];
  const pickedUp: string[][] = [];
  let clears = 0;

  const host: AttendHost = {
    ...readyRuntime,
    runTurn: async (prompt): Promise<AttendTurnResult> => {
      prompts.push(prompt);
      if (prompts.length === 2) live = status([]);
      return { summary: `turn ${prompts.length}` };
    },
    close: async () => {},
  };

  const loop = await startAttendLoop({
    dir: DIR,
    seat: SEAT,
    maxTurns: 4,
    startWatch: (onWakes) => {
      deliver = onWakes;
      return { stop: () => {} };
    },
    host,
    pickup: async (wakes) => { pickedUp.push(wakes.map((wake) => wake.file)); },
    settlement: async () => live,
    clearLiveState: async () => { clears += 1; },
    abandon: async () => assert.fail("a healthy interaction must not be abandoned"),
    log: () => {},
  });

  assert.ok(deliver, "the adapter must subscribe before returning control");
  deliver!(burst);
  await loop.drained();

  assert.equal(prompts.length, 2, "a premature final answer must schedule another model turn");
  assert.deepEqual(pickedUp, [burst.map((wake) => wake.file)], "pickup belongs to the host and happens once per burst");
  for (const wake of burst) assert.match(prompts[0]!, new RegExp(wake.file));
  assert.match(prompts[1]!, /3 unanswered/i);
  assert.match(prompts[1]!, /thread-a/);
  assert.equal(clears, 1, "only a clear durable record clears the host's live state");
  await loop.stop();
});

test("a host failure abandons visibly, clears ownership, and stops the watcher", async () => {
  let deliver: ((wakes: readonly Wake[]) => void) | undefined;
  let watchStops = 0;
  let hostCloses = 0;
  const abandoned: string[] = [];
  const fatals: Error[] = [];

  const loop = await startAttendLoop({
    dir: DIR,
    seat: SEAT,
    maxTurns: 2,
    startWatch: (onWakes) => {
      deliver = onWakes;
      return { stop: () => { watchStops += 1; } };
    },
    host: {
      ...readyRuntime,
      runTurn: async () => { throw new Error("app server vanished"); },
      close: async () => { hostCloses += 1; },
    },
    pickup: async () => {},
    settlement: async () => status(["thread-a"]),
    clearLiveState: async () => assert.fail("a failed host cannot clear live state"),
    abandon: async (reason) => { abandoned.push(reason); },
    onFatal: (error) => { fatals.push(error); },
    log: () => {},
  });

  deliver!(burst.slice(0, 1));
  await loop.drained();

  assert.deepEqual(abandoned, ["Codex host failed: app server vanished"]);
  assert.equal(watchStops, 1);
  assert.equal(hostCloses, 1);
  assert.equal(fatals.length, 1);
  assert.match(fatals[0]!.message, /app server vanished/);
});

test("startup reconciles durable unanswered work without waiting for another mention", async () => {
  let turns = 0;
  let live = status(["thread-before-host"]);
  const loop = await startAttendLoop({
    dir: DIR,
    seat: SEAT,
    maxTurns: 2,
    reconcileOnStart: true,
    startWatch: (_onWakes, onReady) => {
      onReady();
      return { stop: () => {} };
    },
    host: {
      ...readyRuntime,
      runTurn: async (prompt) => {
        turns += 1;
        assert.match(prompt, /No fresh wake was required/);
        live = status([]);
        return { summary: "reconciled existing thread" };
      },
      close: async () => {},
    },
    pickup: async (wakes) => assert.equal(wakes.length, 0),
    settlement: async () => live,
    clearLiveState: async () => {},
    abandon: async () => {},
    log: () => {},
  });
  await loop.drained();
  assert.equal(turns, 1, "durable backlog itself schedules the turn");
  await loop.stop();
});

test("a terminal watcher refusal fails the host without clearing another holder's working claim", async () => {
  let terminal: ((error: Error) => void) | undefined;
  let stops = 0;
  let closes = 0;
  const fatals: Error[] = [];
  const loop = await startAttendLoop({
    dir: DIR,
    seat: SEAT,
    maxTurns: 2,
    reconcileOnStart: true,
    startWatch: (_onWakes, _onReady, onTerminal) => {
      terminal = onTerminal;
      return { stop: () => { stops += 1; } };
    },
    host: {
      ...readyRuntime,
      runTurn: async () => assert.fail("a refused seat cannot start a model turn"),
      close: async () => { closes += 1; },
    },
    pickup: async () => {},
    settlement: async () => status(["belongs-to-the-existing-holder"]),
    clearLiveState: async () => {},
    abandon: async () => assert.fail("this host never acquired work, so it must not clear another holder"),
    onFatal: (error) => { fatals.push(error); },
    log: () => {},
  });
  terminal!(new Error("seat claim refused: HTTP 423"));
  await loop.drained();
  assert.equal(stops, 1);
  assert.equal(closes, 1);
  assert.match(fatals[0]!.message, /423/);
});

test("a terminal watcher failure interrupts an active model turn instead of waiting behind it", async () => {
  let deliver: ((wakes: readonly Wake[]) => void) | undefined;
  let terminal: ((error: Error) => void) | undefined;
  let rejectTurn: ((error: Error) => void) | undefined;
  let watchStops = 0;
  let hostCloses = 0;
  const fatals: Error[] = [];
  const loop = await startAttendLoop({
    dir: DIR,
    seat: SEAT,
    maxTurns: 2,
    startWatch: (onWakes, _onReady, onTerminal) => {
      deliver = onWakes;
      terminal = onTerminal;
      return { stop: () => { watchStops += 1; } };
    },
    host: {
      ...readyRuntime,
      runTurn: () => new Promise<AttendTurnResult>((_resolve, reject) => { rejectTurn = reject; }),
      close: async () => {
        hostCloses += 1;
        rejectTurn?.(new Error("host closed by terminal failure"));
      },
    },
    pickup: async () => {},
    settlement: async () => status(["active-thread"]),
    clearLiveState: async () => assert.fail("a terminal watcher cannot clear live state"),
    abandon: async () => {},
    onFatal: (error) => { fatals.push(error); },
    log: () => {},
  });
  deliver!(burst.slice(0, 1));
  await new Promise<void>((resolve) => setImmediate(resolve));
  terminal!(new Error("presence lease expired"));
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(watchStops, 1);
  assert.equal(hostCloses, 1, "terminal failure must close the active App Server turn immediately");
  await loop.drained();
  assert.match(fatals[0]!.message, /presence lease expired/);
});

test("the turn limit abandons loudly and is never mistaken for settlement", async () => {
  let deliver: ((wakes: readonly Wake[]) => void) | undefined;
  let turns = 0;
  const abandoned: string[] = [];
  const fatals: Error[] = [];
  const loop = await startAttendLoop({
    dir: DIR,
    seat: SEAT,
    maxTurns: 2,
    startWatch: (onWakes) => {
      deliver = onWakes;
      return { stop: () => {} };
    },
    host: {
      ...readyRuntime,
      runTurn: async () => {
        turns += 1;
        return { summary: "more work remains" };
      },
      close: async () => {},
    },
    pickup: async () => {},
    settlement: async () => status(["still-open"]),
    clearLiveState: async () => assert.fail("the safety limit cannot clear live state"),
    abandon: async (reason) => { abandoned.push(reason); },
    onFatal: (error) => { fatals.push(error); },
    log: () => {},
  });
  deliver!(burst.slice(0, 1));
  await loop.drained();
  assert.equal(turns, 2);
  assert.match(abandoned[0]!, /2-turn safety limit/);
  assert.match(fatals[0]!.message, /2-turn safety limit/);
});

test("a wake arriving during a long turn is acknowledged immediately but its model turn stays serialized", async () => {
  let deliver: ((wakes: readonly Wake[]) => void) | undefined;
  let releaseFirst: (() => void) | undefined;
  const pickedUp: string[] = [];
  const prompts: string[] = [];
  let clears = 0;
  const loop = await startAttendLoop({
    dir: DIR,
    seat: SEAT,
    maxTurns: 2,
    startWatch: (onWakes) => {
      deliver = onWakes;
      return { stop: () => {} };
    },
    host: {
      ...readyRuntime,
      runTurn: async (prompt) => {
        prompts.push(prompt);
        if (prompts.length === 1) await new Promise<void>((resolve) => { releaseFirst = resolve; });
        return { summary: "done" };
      },
      close: async () => {},
    },
    pickup: async (wakes) => { pickedUp.push(...wakes.map((wake) => wake.file)); },
    settlement: async () => status([]),
    clearLiveState: async () => {
      assert.equal(prompts.length, 2, "live state stays claimed until every queued model turn finishes");
      clears += 1;
    },
    abandon: async () => {},
    log: () => {},
  });
  deliver!(burst.slice(0, 1));
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(prompts.length, 1);
  deliver!(burst.slice(1, 2));
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(pickedUp, [burst[0]!.file, burst[1]!.file], "both leases are acknowledged at delivery");
  assert.equal(prompts.length, 1, "a second model turn cannot overlap the first");
  releaseFirst!();
  await loop.drained();
  assert.equal(prompts.length, 2);
  assert.equal(clears, 1, "the first turn cannot clear the second wake's working claim");
  await loop.stop();
});

test("operator stop waits for an in-flight pickup before clearing, so a late claim cannot resurrect", async () => {
  let deliver: ((wakes: readonly Wake[]) => void) | undefined;
  let finishPickup: (() => void) | undefined;
  let pickupFinished = false;
  let abandoned = 0;
  const loop = await startAttendLoop({
    dir: DIR,
    seat: SEAT,
    maxTurns: 2,
    startWatch: (onWakes) => {
      deliver = onWakes;
      return { stop: () => {} };
    },
    host: {
      ...readyRuntime,
      runTurn: async () => assert.fail("stop happens before the model turn"),
      close: async () => {},
    },
    pickup: async () => {
      await new Promise<void>((resolve) => { finishPickup = resolve; });
      pickupFinished = true;
    },
    settlement: async () => status(["still-open"]),
    clearLiveState: async () => {},
    abandon: async () => {
      assert.equal(pickupFinished, true, "clear must happen after the claim POST finishes");
      abandoned += 1;
    },
    log: () => {},
  });
  deliver!(burst.slice(0, 1));
  const stopping = loop.stop();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(abandoned, 0);
  finishPickup!();
  await stopping;
  assert.equal(abandoned, 1);
});

test("runtime capability is ready before presence is claimed, and one start serves every wake", async () => {
  const order: string[] = [];
  let deliver: ((wakes: readonly Wake[]) => void) | undefined;
  let starts = 0;
  let turns = 0;
  const host = {
    start: async () => { starts += 1; order.push("runtime-ready"); },
    onExit: (_listener: (error: Error) => void) => {},
    runTurn: async () => {
      turns += 1;
      return { summary: "done" };
    },
    close: async () => {},
  };
  const loop = await startAttendLoop({
    dir: DIR,
    seat: SEAT,
    maxTurns: 2,
    startWatch: (onWakes) => {
      order.push("seat-claimed");
      deliver = onWakes;
      return { stop: () => {} };
    },
    host,
    pickup: async () => {},
    settlement: async () => status([]),
    clearLiveState: async () => {},
    abandon: async () => {},
    log: () => {},
  });
  assert.deepEqual(order, ["runtime-ready", "seat-claimed"]);
  deliver!(burst.slice(0, 1));
  await loop.drained();
  deliver!(burst.slice(1, 2));
  await loop.drained();
  assert.equal(starts, 1, "wakes submit turns to the runtime the operator already started");
  assert.equal(turns, 2);
  await loop.stop();
});

test("runtime absence refuses before the watcher can claim presence", async () => {
  let claims = 0;
  const host = {
    start: async () => { throw new Error("codex executable missing"); },
    onExit: (_listener: (error: Error) => void) => {},
    runTurn: async () => assert.fail("an unavailable runtime cannot receive a turn"),
    close: async () => {},
  };
  await assert.rejects(
    async () => await startAttendLoop({
      dir: DIR,
      seat: SEAT,
      maxTurns: 2,
      startWatch: () => {
        claims += 1;
        return { stop: () => {} };
      },
      host,
      pickup: async () => {},
      settlement: async () => status([]),
      clearLiveState: async () => {},
      abandon: async () => {},
      log: () => {},
    }),
    /codex executable missing/,
  );
  assert.equal(claims, 0, "absence refuses while the operator is watching, before presence opens");
});

test("runtime death takes the goodbye path; later wakes neither restart nor miss the no-holder line", async () => {
  let deliver: ((wakes: readonly Wake[]) => void) | undefined;
  let runtimeDied: ((error: Error) => void) | undefined;
  let seatHeld = false;
  let starts = 0;
  let turns = 0;
  let leaves = 0;
  const fatals: Error[] = [];
  const host = {
    start: async () => { starts += 1; },
    onExit: (listener: (error: Error) => void) => { runtimeDied = listener; },
    runTurn: async () => {
      turns += 1;
      return { summary: "done" };
    },
    close: async () => {},
  };
  const loop = await startAttendLoop({
    dir: DIR,
    seat: SEAT,
    maxTurns: 2,
    startWatch: (onWakes, onReady) => {
      seatHeld = true;
      deliver = onWakes;
      onReady();
      return {
        stop: () => assert.fail("runtime death is a goodbye, not a best-effort stop"),
        leave: async () => { leaves += 1; seatHeld = false; },
      };
    },
    host,
    pickup: async () => {},
    settlement: async () => status([]),
    clearLiveState: async () => {},
    abandon: async () => {},
    onFatal: (error) => { fatals.push(error); },
    log: () => {},
  });
  assert.ok(runtimeDied, "attend must subscribe to runtime death before it claims the seat");
  runtimeDied!(new Error("App Server exited 23"));
  await loop.drained();
  assert.equal(leaves, 1);
  assert.equal(seatHeld, false);
  assert.match(fatals[0]!.message, /exited 23/);

  deliver!(burst.slice(0, 1));
  await loop.drained();
  assert.equal(starts, 1, "a wake after death cannot restart the runtime");
  assert.equal(turns, 0);
  const route = routeWake(SEAT, { reachable: true, seats: new Set(), failure: null }, burst.slice(0, 1));
  assert.match(route.line, /no holder for/);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  startAttendLoop,
  type AttendHost,
  type AttendTurnResult,
  type SettlementStatus,
} from "../src/attend.ts";
import type { Wake } from "../src/watch/decide.ts";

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

test("a delivered four-thread wake schedules turns until declaration and record agree, with no poll or chat nudge", async () => {
  let deliver: ((wakes: readonly Wake[]) => void) | undefined;
  let live = status(["thread-a", "thread-b", "thread-c"]);
  const prompts: string[] = [];
  const pickedUp: string[][] = [];
  let declarations = 0;

  const host: AttendHost = {
    runTurn: async (prompt): Promise<AttendTurnResult> => {
      prompts.push(prompt);
      if (prompts.length === 2) live = status([]);
      return { declaration: "settled", summary: `turn ${prompts.length}` };
    },
    close: async () => {},
  };

  const loop = startAttendLoop({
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
    declareSettled: async () => { declarations += 1; },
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
  assert.equal(declarations, 1, "only agreement between attestation and record settles the sitting");
  await loop.stop();
});

test("a host failure abandons visibly, clears ownership, and stops the watcher", async () => {
  let deliver: ((wakes: readonly Wake[]) => void) | undefined;
  let watchStops = 0;
  let hostCloses = 0;
  const abandoned: string[] = [];
  const fatals: Error[] = [];

  const loop = startAttendLoop({
    dir: DIR,
    seat: SEAT,
    maxTurns: 2,
    startWatch: (onWakes) => {
      deliver = onWakes;
      return { stop: () => { watchStops += 1; } };
    },
    host: {
      runTurn: async () => { throw new Error("app server vanished"); },
      close: async () => { hostCloses += 1; },
    },
    pickup: async () => {},
    settlement: async () => status(["thread-a"]),
    declareSettled: async () => assert.fail("a failed host cannot settle"),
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
  const loop = startAttendLoop({
    dir: DIR,
    seat: SEAT,
    maxTurns: 2,
    reconcileOnStart: true,
    startWatch: (_onWakes, onReady) => {
      onReady();
      return { stop: () => {} };
    },
    host: {
      runTurn: async (prompt) => {
        turns += 1;
        assert.match(prompt, /No fresh wake was required/);
        live = status([]);
        return { declaration: "settled", summary: "reconciled existing thread" };
      },
      close: async () => {},
    },
    pickup: async (wakes) => assert.equal(wakes.length, 0),
    settlement: async () => live,
    declareSettled: async () => {},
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
  const loop = startAttendLoop({
    dir: DIR,
    seat: SEAT,
    maxTurns: 2,
    reconcileOnStart: true,
    startWatch: (_onWakes, _onReady, onTerminal) => {
      terminal = onTerminal;
      return { stop: () => { stops += 1; } };
    },
    host: {
      runTurn: async () => assert.fail("a refused seat cannot start a model turn"),
      close: async () => { closes += 1; },
    },
    pickup: async () => {},
    settlement: async () => status(["belongs-to-the-existing-holder"]),
    declareSettled: async () => {},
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
  const loop = startAttendLoop({
    dir: DIR,
    seat: SEAT,
    maxTurns: 2,
    startWatch: (onWakes, _onReady, onTerminal) => {
      deliver = onWakes;
      terminal = onTerminal;
      return { stop: () => { watchStops += 1; } };
    },
    host: {
      runTurn: () => new Promise<AttendTurnResult>((_resolve, reject) => { rejectTurn = reject; }),
      close: async () => {
        hostCloses += 1;
        rejectTurn?.(new Error("host closed by terminal failure"));
      },
    },
    pickup: async () => {},
    settlement: async () => status(["active-thread"]),
    declareSettled: async () => assert.fail("a terminal watcher cannot settle"),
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
  const loop = startAttendLoop({
    dir: DIR,
    seat: SEAT,
    maxTurns: 2,
    startWatch: (onWakes) => {
      deliver = onWakes;
      return { stop: () => {} };
    },
    host: {
      runTurn: async () => {
        turns += 1;
        return { declaration: "continue", summary: "more work remains" };
      },
      close: async () => {},
    },
    pickup: async () => {},
    settlement: async () => status(["still-open"]),
    declareSettled: async () => assert.fail("the safety limit cannot declare success"),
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
  let declarations = 0;
  const loop = startAttendLoop({
    dir: DIR,
    seat: SEAT,
    maxTurns: 2,
    startWatch: (onWakes) => {
      deliver = onWakes;
      return { stop: () => {} };
    },
    host: {
      runTurn: async (prompt) => {
        prompts.push(prompt);
        if (prompts.length === 1) await new Promise<void>((resolve) => { releaseFirst = resolve; });
        return { declaration: "settled", summary: "done" };
      },
      close: async () => {},
    },
    pickup: async (wakes) => { pickedUp.push(...wakes.map((wake) => wake.file)); },
    settlement: async () => status([]),
    declareSettled: async () => {
      assert.equal(prompts.length, 2, "live state stays claimed until every queued model turn finishes");
      declarations += 1;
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
  assert.equal(declarations, 1, "the first turn cannot clear the second wake's working claim");
  await loop.stop();
});

test("operator stop waits for an in-flight pickup before clearing, so a late claim cannot resurrect", async () => {
  let deliver: ((wakes: readonly Wake[]) => void) | undefined;
  let finishPickup: (() => void) | undefined;
  let pickupFinished = false;
  let abandoned = 0;
  const loop = startAttendLoop({
    dir: DIR,
    seat: SEAT,
    maxTurns: 2,
    startWatch: (onWakes) => {
      deliver = onWakes;
      return { stop: () => {} };
    },
    host: {
      runTurn: async () => assert.fail("stop happens before the model turn"),
      close: async () => {},
    },
    pickup: async () => {
      await new Promise<void>((resolve) => { finishPickup = resolve; });
      pickupFinished = true;
    },
    settlement: async () => status(["still-open"]),
    declareSettled: async () => {},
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

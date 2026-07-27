import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runWatch, type Watcher } from "../src/watch/index.ts";

// The whole loop, wired: notice -> decide -> debounce -> route -> spawn. `spawn` and `rosterOf`
// are INJECTED, so no test here launches a process or needs a butler running.

const SELF = "cc/confident-pasteur-d734d6";

let dir: string;
let w: Watcher | null = null;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "watch-verb-"));
  mkdirSync(join(dir, "txns", "cc"), { recursive: true });
  writeFileSync(join(dir, "base.json"), '{"markOps":[],"runs":[],"v":1}');
});

afterEach(() => {
  w?.stop();
  w = null;
  rmSync(dir, { recursive: true, force: true });
});

// Mention run shape copied from the live record: kind is "inline-object", not "object".
const mention = (agent: string, seats: string[]): string =>
  JSON.stringify({
    tv: 0,
    agent,
    range: "0",
    seq: 1,
    meta: { agent, origin: "reply", time: 0 },
    ops: [
      {
        insert: {
          content: seats.map((seat, i) => ({
            id: { agent, counter: 800 + i },
            kind: "inline-object",
            objectType: "mention",
            props: { seat },
          })),
        },
      },
    ],
  });

const write = (rel: string, body: string): void => writeFileSync(join(dir, "txns", rel), body);

const until = async (cond: () => boolean, ms = 3000): Promise<void> => {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (cond()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.fail("condition not met in time");
};

test("a mention arriving after start spawns, with a pointer naming the file", async () => {
  const prompts: string[] = [];
  w = runWatch(dir, SELF, {
    spawn: async (p) => { prompts.push(p); },
    rosterOf: async () => ({ reachable: true, seats: new Set<string>() }), // nobody holds the seat
    allowSpawn: true, // spawning is opt-in; see the default-behaviour tests at the foot of this file
    debounceMs: 10,
    sweepMs: 20,
    log: () => {},
  });
  write("julian.5.json", mention("julian", [SELF]));
  await until(() => prompts.length > 0);
  assert.match(prompts[0]!, /julian\.5\.json/);
  assert.ok(prompts[0]!.includes(dir));
});

// The gate that matters most, end to end: the doorbell answers what ARRIVES, never the archive.
test("mentions ALREADY in the record when the watcher starts spawn nothing", async () => {
  write("julian.1.json", mention("julian", [SELF]));
  write("cc/other.2.json", mention("cc/other", [SELF]));
  const prompts: string[] = [];
  w = runWatch(dir, SELF, {
    spawn: async (p) => { prompts.push(p); },
    rosterOf: async () => ({ reachable: true, seats: new Set<string>() }),
    debounceMs: 10,
    sweepMs: 20,
    log: () => {},
  });
  await new Promise((r) => setTimeout(r, 300));
  assert.deepEqual(prompts, []);
});

test("a txn this seat wrote itself never spawns, even mentioning itself", async () => {
  const prompts: string[] = [];
  w = runWatch(dir, SELF, {
    spawn: async (p) => { prompts.push(p); },
    rosterOf: async () => ({ reachable: true, seats: new Set<string>() }),
    debounceMs: 10,
    sweepMs: 20,
    log: () => {},
  });
  write("cc/self.9.json", mention(SELF, [SELF]));
  await new Promise((r) => setTimeout(r, 300));
  assert.deepEqual(prompts, []);
});

test("when the seat is HELD, nothing spawns and the log does not claim delivery", async () => {
  const prompts: string[] = [];
  const lines: string[] = [];
  w = runWatch(dir, SELF, {
    spawn: async (p) => { prompts.push(p); },
    rosterOf: async () => ({ reachable: true, seats: new Set([SELF]) }), // a live session holds it
    log: (l) => lines.push(l),
    debounceMs: 10,
    sweepMs: 20,
  });
  write("julian.5.json", mention("julian", [SELF]));
  await until(() => lines.some((l) => l.includes("awaiting")));
  assert.deepEqual(prompts, [], "the holder answers; watch must not start a second session");
  assert.equal(lines.some((l) => /deliver/i.test(l)), false);
});

test("--dry-run decides and logs but never spawns", async () => {
  const prompts: string[] = [];
  const lines: string[] = [];
  w = runWatch(dir, SELF, {
    spawn: async (p) => { prompts.push(p); },
    rosterOf: async () => ({ reachable: true, seats: new Set<string>() }),
    log: (l) => lines.push(l),
    dryRun: true,
    debounceMs: 10,
    sweepMs: 20,
  });
  write("julian.5.json", mention("julian", [SELF]));
  await until(() => lines.some((l) => l.includes("julian.5.json")));
  assert.deepEqual(prompts, []);
});

// A burst of five mentions: every one is carried into a briefing, and none is answered twice.
//
// This deliberately does NOT assert `prompts.length === 1`. Whether all five land inside one
// debounce window depends on how fast `fs.watch` reports them, which is the filesystem's timing
// and not this code's behaviour — asserting it made this test fail 3 runs in 6. The collapse
// itself is gated deterministically one level down, in watch-queue.test.ts, with no filesystem
// involved.
//
// What belongs HERE is the wiring property, and it is exact: nothing eaten, nothing doubled.
test("a burst of five mentions loses none of them, and answers none of them twice", async () => {
  const prompts: string[] = [];
  w = runWatch(dir, SELF, {
    spawn: async (p) => { prompts.push(p); },
    rosterOf: async () => ({ reachable: true, seats: new Set<string>() }),
    allowSpawn: true,
    debounceMs: 60,
    sweepMs: 100,
    log: () => {},
  });
  for (let n = 1; n <= 5; n++) write(`julian.${n}.json`, mention("julian", [SELF]));

  const named = (): string[] =>
    [1, 2, 3, 4, 5].map((n) => `julian.${n}.json`).filter((f) => prompts.some((p) => p.includes(f)));
  await until(() => named().length === 5);

  // Let any further dispatch land, so a double-answer would show up rather than be raced past.
  await new Promise((r) => setTimeout(r, 400));

  for (let n = 1; n <= 5; n++) {
    const f = `julian.${n}.json`;
    const mentions = prompts.filter((p) => p.includes(f)).length;
    assert.equal(mentions, 1, `${f} must be briefed exactly once, not ${mentions} times`);
  }
  assert.ok(prompts.length <= 5, "the queue batched at least somewhat rather than spawning per file");
});

// The one fatal condition (spec Part A). Without it the verb watches a path that does not exist
// and sits there looking healthy — a doorbell wired to no door, which is the failure this whole
// slice exists to abolish. Found during execution: `zettel watch /tmp/nonexistent` hung.
test("an unusable record directory is fatal, not something to watch hopefully", () => {
  assert.throws(() => runWatch(join(tmpdir(), "definitely-not-a-record-dir-xyz"), SELF, { log: () => {} }),
    /not a record directory/);
});

test("a directory with base.json but no txns/ is also fatal", () => {
  const half = mkdtempSync(join(tmpdir(), "watch-half-"));
  writeFileSync(join(half, "base.json"), "{}");
  try {
    assert.throws(() => runWatch(half, SELF, { log: () => {} }), /no txns\//);
  } finally {
    rmSync(half, { recursive: true, force: true });
  }
});

// Spawning is OPT-IN, and the default is a security decision. The confinement this design assumed
// does not hold: measured 2026-07-27, a session spawned with `--allowedTools "Bash(<cli>:*)"` read
// a secret file via `cat` and reported it verbatim; the same happened with `Bash(echo:*)` and even
// with `--disallowedTools "Bash"` added. A mention is remote code execution, so until confinement
// is demonstrated the dangerous path must be one nobody can take by accident.
test("by DEFAULT a roster-absent wake logs a pointer and does NOT spawn", async () => {
  const prompts: string[] = [];
  const lines: string[] = [];
  w = runWatch(dir, SELF, {
    spawn: async (p) => { prompts.push(p); },
    rosterOf: async () => ({ reachable: true, seats: new Set<string>() }),
    log: (l) => lines.push(l),
    debounceMs: 10,
    sweepMs: 20,
  });
  write("julian.5.json", mention("julian", [SELF]));
  await until(() => lines.some((l) => l.includes("julian.5.json")));
  assert.deepEqual(prompts, [], "no session may start without --spawn");
  assert.ok(lines.some((l) => l.includes("spawn not enabled")), "and it must say why");
});

test("--spawn is what crosses the line into starting a session", async () => {
  const prompts: string[] = [];
  w = runWatch(dir, SELF, {
    spawn: async (p) => { prompts.push(p); },
    rosterOf: async () => ({ reachable: true, seats: new Set<string>() }),
    allowSpawn: true,
    debounceMs: 10,
    sweepMs: 20,
    log: () => {},
  });
  write("julian.6.json", mention("julian", [SELF]));
  await until(() => prompts.length > 0);
  assert.equal(prompts.length, 1);
});

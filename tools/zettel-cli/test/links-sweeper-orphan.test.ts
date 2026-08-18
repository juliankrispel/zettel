import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { doc, marker, text, pid, serialize, type Run } from "@zettel/model";

// THE ONE PROPERTY THIS FILE EXISTS FOR: a sweeper does not outlive the server it sweeps for.
//
// `links-sweeper-child.ts` is a real process, and the harness that starts one kills its parent
// with SIGKILL — a signal the parent cannot act on, and which the kernel does not pass down. The
// child's own `disconnect` handler is what closes that hole, and it closes HALF of it: a sweep is
// seconds of synchronous CRDT arithmetic (9.1s cold on this repository's own shelf, per
// links-verb.ts), and an event cannot be delivered to a loop that is not turning. Measured
// 2026-08-18 (task board row 71): three orphans in one afternoon, `PPID 1`, each pointed at a
// worktree and a temp record that no longer existed.
//
// So both arms are gated here, and neither asserts on the PARENT's exit — the parent's exit is
// never in doubt, SIGKILL guarantees it. What is in doubt is the child's, so the child's pid is
// what these tests wait on.

const ROOT = realpathSync(mkdtempSync(join(tmpdir(), "zettel-sweeper-orphan-")));

/** A record on disk with `ops` text ops in its base — how a sweep is made to take real time. */
const record = (root: string, name: string, ops: number): string => {
  const path = join(root, `${name}.zettel`);
  mkdirSync(join(path, "txns"), { recursive: true });
  const body: Run[] = [marker(pid("base", 0), "paragraph")];
  for (let i = 1; i <= ops; i++) {
    body.push(text(pid("base", i), i % 100 === 0 ? "cites [[target]] " : "some ordinary prose "));
  }
  writeFileSync(join(path, "base.json"), serialize(doc(...body)));
  return path;
};

// TWO SHELVES, AND THE SMALL ONE IS LOAD-BEARING. The heavy question has to arrive at a child that
// is already booted, or "killed mid-sweep" would really mean "killed mid-`node --import tsx`" —
// which a broken child survives too, by exiting for the ordinary reason that its loop is empty.
// The tiny shelf buys that proof: its answer cannot come back until the child is up and answering.
const TINY = join(ROOT, "tiny");
const HEAVY = join(ROOT, "heavy");
mkdirSync(TINY, { recursive: true });
mkdirSync(HEAVY, { recursive: true });
record(TINY, "target", 1);
record(TINY, "source", 2);
// ~0.9s of replay each, so a sweep of the shelf is ~14s and ONE record is ~1/16th of it. The gate
// below waits 6s: six times the one-record bound the fix promises, and well under the whole-shelf
// time an unfixed child would take. Both scale with the machine, which is what keeps the margin
// honest under load — they are the same arithmetic on the same core.
const HEAVY_RECORDS = 16;
record(HEAVY, "target", 15_000);
for (let i = 1; i < HEAVY_RECORDS; i++) record(HEAVY, `source${i}`, 15_000);

const SRC = join(import.meta.dirname, "..", "src");

/**
 * A server, in a process this test can SIGKILL.
 *
 * It always asks the tiny question first and announces the sweeper's pid only once that answer is
 * back — so every kill below lands on a child that is up, and never on one that was still booting.
 * `heavy` decides what state it is left in: idle and waiting, or halfway through a long sweep.
 */
const parentSource = (heavy: boolean): string => `
  import { createLinkSweeper } from ${JSON.stringify(join(SRC, "links-sweeper.ts"))};
  import { shelfFor } from ${JSON.stringify(join(SRC, "shelf.ts"))};
  const say = (line) => process.stdout.write(line + "\\n");
  const ask = (root) => {
    const shelf = shelfFor([root]);
    return [shelf, shelf.docs.find((d) => d.name === "target")];
  };
  const sweeper = createLinkSweeper();
  const [tiny, tinyTarget] = ask(${JSON.stringify(TINY)});
  await sweeper.backlinksTo(tiny, tinyTarget);
  say("CHILD " + sweeper.pid());
  if (${heavy}) {
    const [heavyShelf, heavyTarget] = ask(${JSON.stringify(HEAVY)});
    void sweeper.backlinksTo(heavyShelf, heavyTarget).then(() => say("ANSWERED"), () => say("REFUSED"));
    say("ASKED");
  } else {
    say("IDLE");
  }
  setInterval(() => {}, 1000);
`;

interface Server {
  readonly proc: ChildProcess;
  readonly said: () => string;
  /** Resolves with the sweeper's pid, which the parent prints once the child is proven answering. */
  readonly childPid: () => Promise<number>;
  readonly waitFor: (line: string) => Promise<void>;
}

const startServer = (heavy: boolean): Server => {
  const proc = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", parentSource(heavy)], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  let output = "";
  proc.stdout?.on("data", (chunk: Buffer) => { output += chunk.toString(); });
  const waitFor = async (line: string): Promise<void> => {
    for (let i = 0; i < 600; i++) {
      if (output.includes(line)) return;
      if (proc.exitCode !== null) throw new Error(`the test server died before saying ${line}: ${output}`);
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(`the test server never said ${line}: ${output}`);
  };
  return {
    proc,
    said: () => output,
    waitFor,
    childPid: async () => {
      await waitFor("CHILD ");
      const found = /CHILD (\d+)/.exec(output);
      assert.ok(found, `the test server must print its sweeper's pid, said: ${output}`);
      return Number(found[1]);
    },
  };
};

/** Alive by the only definition that matters here: the OS still has a process under that pid. */
const alive = (target: number): boolean => {
  try {
    process.kill(target, 0);
    return true;
  } catch {
    return false;
  }
};

/** How long the pid stayed alive, or null if it was still there when patience ran out. */
const goneWithin = async (target: number, ms: number): Promise<number | null> => {
  const started = Date.now();
  while (Date.now() - started < ms) {
    if (!alive(target)) return Date.now() - started;
    await new Promise((r) => setTimeout(r, 25));
  }
  return null;
};

// WHAT MAKES THIS ARM PASS IS NOT OUR CODE, AND THAT IS WORTH WRITING DOWN. An idle child exits
// because its channel EOFs and nothing else is holding its loop open — node's behaviour, not
// `disconnect`'s: deleting the handler leaves this green (mutation run, 2026-08-18). What it
// catches is the world where that stops being true — a keep-warm timer, a held socket, any future
// reason to stay alive — and there `disconnect` is the only line standing between a server's
// SIGKILL and an orphan. Proven by the opposite mutation: a `setInterval` in place of the handler
// reds this test and nothing else.
test("an idle sweeper dies with the server that SIGKILLs out from under it", async () => {
  const server = startServer(false);
  const child = await server.childPid();
  try {
    await server.waitFor("IDLE");
    assert.ok(alive(child), `the sweeper (${child}) must be running before we kill its parent`);
    server.proc.kill("SIGKILL");
    const took = await goneWithin(child, 5_000);
    assert.ok(took !== null, `the sweeper (${child}) outlived the server that SIGKILLed — it is an orphan`);
  } finally {
    server.proc.kill("SIGKILL");
    if (alive(child)) process.kill(child, "SIGKILL");
  }
});

test("a sweeper KILLED MID-SWEEP abandons the arithmetic instead of finishing it as an orphan", async () => {
  const server = startServer(true);
  const child = await server.childPid();
  try {
    await server.waitFor("ASKED");
    // Long enough for the question to cross the channel and the replay to start; far short of the
    // ~14s the whole shelf takes, which is what makes "mid-sweep" true rather than hoped for.
    await new Promise((r) => setTimeout(r, 500));
    server.proc.kill("SIGKILL");
    assert.ok(
      !server.said().includes("ANSWERED"),
      `the sweep must still have been in flight when the server died, said: ${server.said()}`,
    );
    const took = await goneWithin(child, 6_000);
    assert.ok(
      took !== null,
      `the sweeper (${child}) kept sweeping for a server that no longer exists — this is the orphan`,
    );
  } finally {
    server.proc.kill("SIGKILL");
    if (alive(child)) process.kill(child, "SIGKILL");
  }
});

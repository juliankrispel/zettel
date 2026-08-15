import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { doc, marker, text, pid, serialize } from "@zettel/model";
import { createLinkSweeper, type SpawnSweeper } from "../src/links-sweeper.ts";
import { shelfFor } from "../src/shelf.ts";

// THE ONE PROPERTY THIS FILE EXISTS FOR: the sweep does not run here.
//
// The defect it closes was invisible to every test the feature shipped with, because all of them
// asked whether the ANSWER was right. It was. What was wrong was WHERE the answer was computed —
// synchronously, inside the butler's request handler, for 9.1 seconds on this repository's own
// shelf, during which that process served nothing to anybody: no SSE frame, no txn POST, for
// every seat connected to it. A gate that only reads the answer would pass in both worlds, which
// is exactly why `LinkSweeper.pid()` exists to be asserted on.

// Realpathed: mkdtemp says /var, the shelf says /private/var, and comparing the two fails on the
// shelf being right. Every server fixture in this package says this in the same words.
const ROOT = realpathSync(mkdtempSync(join(tmpdir(), "zettel-sweeper-")));

/** A record on disk: the two things `scan()` looks for, with a real serialized doc inside. */
const record = (name: string, body?: string): string => {
  const path = join(ROOT, `${name}.zettel`);
  mkdirSync(join(path, "txns"), { recursive: true });
  writeFileSync(path + "/base.json", serialize(
    body === undefined
      ? doc()
      : doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), body)),
  ));
  return path;
};

record("target");
record("source", "points at [[target]] here");
record("bystander", "cites nothing at all");

const shelf = shelfFor([ROOT]);
const docNamed = (name: string) => shelf.docs.find((d) => d.name === name)!;

test("the sweep runs in a process that is not this one", async () => {
  const sweeper = createLinkSweeper();
  try {
    const found = await sweeper.backlinksTo(shelf, docNamed("target"));
    // The answer is right...
    assert.equal(found.length, 1);
    assert.equal(found[0]!.record, "source");
    assert.match(found[0]!.snippet, /\[\[target\]\]/);
    // ...and it was not computed on this thread. A pid is the only observable difference between
    // "off the caller's loop" and "off the caller's loop in the comments".
    const pid = sweeper.pid();
    assert.ok(pid !== null && pid !== process.pid, `the sweeper must be another process, got ${pid} (we are ${process.pid})`);
  } finally { sweeper.close(); }
});

test("nothing is spawned until something is asked", () => {
  const sweeper = createLinkSweeper();
  try {
    assert.equal(sweeper.pid(), null, "a server nobody asks for backlinks pays for no sweeper");
  } finally { sweeper.close(); }
});

test("the caller's event loop stays free while a sweep is in flight", async () => {
  const sweeper = createLinkSweeper();
  try {
    let ticks = 0;
    const timer = setInterval(() => { ticks++; }, 1);
    await sweeper.backlinksTo(shelf, docNamed("target"));
    clearInterval(timer);
    // Spawning a node process is tens of milliseconds even for this trivial shelf, so a loop that
    // is genuinely free ticks many times. A loop blocked on the sweep ticks once, at the end.
    assert.ok(ticks > 5, `the loop must keep turning during a sweep; it ticked ${ticks} times`);
  } finally { sweeper.close(); }
});

test("a record nobody cites gets an empty answer — the shape a refusal must not wear", async () => {
  const sweeper = createLinkSweeper();
  try {
    assert.deepEqual(await sweeper.backlinksTo(shelf, docNamed("bystander")), []);
  } finally { sweeper.close(); }
});

test("a target off the given shelf REFUSES, and does not answer zero", async () => {
  const sweeper = createLinkSweeper();
  try {
    const stranger = { path: join(ROOT, "elsewhere.zettel"), name: "elsewhere", candidates: ["elsewhere"] };
    await assert.rejects(
      sweeper.backlinksTo(shelf, stranger),
      // Zero citations and "I could not look" are different answers. A resolved `[]` here would
      // paint an uncited foot on a question nobody managed to ask.
      (err: Error) => /not on the shelf/.test(err.message),
    );
  } finally { sweeper.close(); }
});

test("a second question is answered from the sweeper's own warm cache", async () => {
  const sweeper = createLinkSweeper();
  try {
    await sweeper.backlinksTo(shelf, docNamed("target"));
    const first = sweeper.pid();
    await sweeper.backlinksTo(shelf, docNamed("target"));
    assert.equal(sweeper.pid(), first, "one sweeper per server, not one per question");
  } finally { sweeper.close(); }
});

// ---- The channel's own failures, against a stand-in child --------------------------------
//
// A REAL child cannot be made to die on cue without racing it, and these properties are about
// the near end of the channel, not the far one. `stub` is a ChildProcess-shaped emitter: it
// records what was sent and answers when told to.

interface Stub {
  readonly child: ChildProcess;
  readonly sent: unknown[];
  reply(message: unknown): void;
  die(code: number): void;
}

const stub = (): Stub => {
  const emitter = new EventEmitter() as unknown as ChildProcess & EventEmitter;
  const sent: unknown[] = [];
  Object.assign(emitter, {
    pid: 4242,
    channel: { ref: () => {}, unref: () => {} },
    unref: () => {},
    kill: () => true,
    send: (message: unknown, callback?: (err: Error | null) => void) => {
      sent.push(message);
      callback?.(null);
      return true;
    },
  });
  return {
    child: emitter,
    sent,
    reply: (message) => emitter.emit("message", message),
    die: (code) => emitter.emit("exit", code, null),
  };
};

const spawning = (one: Stub): SpawnSweeper => () => one.child;

test("two questions in flight are told apart by id, whatever order they are answered in", async () => {
  const one = stub();
  const sweeper = createLinkSweeper(spawning(one));
  const first = sweeper.backlinksTo(shelf, docNamed("target"));
  const second = sweeper.backlinksTo(shelf, docNamed("bystander"));

  const ids = one.sent.map((m) => (m as { id: number }).id);
  assert.deepEqual(ids, [0, 1]);

  // Answered BACKWARDS. A client that assumed order would hand each caller the other's answer.
  one.reply({ id: 1, ok: true, backlinks: [{ record: "b", path: "/b", handle: "h", snippet: "s" }] });
  one.reply({ id: 0, ok: true, backlinks: [{ record: "a", path: "/a", handle: "h", snippet: "s" }] });

  assert.equal((await first)[0]!.record, "a");
  assert.equal((await second)[0]!.record, "b");
  sweeper.close();
});

test("a sweeper that dies mid-question rejects it with a reason, and does not resolve empty", async () => {
  const one = stub();
  const sweeper = createLinkSweeper(spawning(one));
  const asked = sweeper.backlinksTo(shelf, docNamed("target"));
  one.die(1);
  await assert.rejects(asked, (err: Error) => /the link sweeper stopped/.test(err.message));
  sweeper.close();
});

test("a sweep that fails in the child rejects with the child's own sentence", async () => {
  const one = stub();
  const sweeper = createLinkSweeper(spawning(one));
  const asked = sweeper.backlinksTo(shelf, docNamed("target"));
  one.reply({ id: 0, ok: false, error: "EACCES reading /r/locked.zettel/txns" });
  await assert.rejects(asked, (err: Error) => /EACCES reading/.test(err.message));
  sweeper.close();
});

test("a closed sweeper refuses the next question rather than quietly starting another process", async () => {
  const one = stub();
  const sweeper = createLinkSweeper(spawning(one));
  sweeper.close();
  await assert.rejects(sweeper.backlinksTo(shelf, docNamed("target")), (err: Error) => /closed/.test(err.message));
});

test("closing with a question outstanding rejects it rather than leaving it forever unsettled", async () => {
  const one = stub();
  const sweeper = createLinkSweeper(spawning(one));
  const asked = sweeper.backlinksTo(shelf, docNamed("target"));
  sweeper.close();
  await assert.rejects(asked, (err: Error) => /closed/.test(err.message));
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { doc, marker, pid, serialize, text } from "@zettel/model";
import { createStateSweeper, type SpawnSweeper } from "../src/state-sweeper.ts";

// A record on disk with one thread, opened by `other`, so `julian` is involved via a mention.
const recordWith = (dir: string, files: Record<string, string>, base = '{"markOps":[],"runs":[],"v":1}'): string => {
  mkdirSync(join(dir, "txns"), { recursive: true });
  writeFileSync(join(dir, "base.json"), base);
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, "txns", name), body);
  return dir;
};

const scratch = (): string => mkdtempSync(join(tmpdir(), "zettel-state-sweeper-"));

// THE GATE THAT MATTERS. An ANSWER alone would pass just as well if this ran in the caller's own
// loop, which is the entire defect this process exists to prevent. A pid that is not ours is the
// only observable difference between "off the thread" and "off the thread in the comments".
test("the sweep runs in a process that is not this one", async () => {
  const root = scratch();
  const dir = recordWith(join(root, "a.zettel"), {});
  const sweeper = createStateSweeper();
  try {
    assert.equal(sweeper.pid(), null, "nothing is spawned before the first question");
    await sweeper.conversationsFor([dir], "julian");
    const pid = sweeper.pid();
    assert.notEqual(pid, null, "a question starts a sweeper");
    assert.notEqual(pid, process.pid, "and it is not this process");
  } finally {
    sweeper.close();
    rmSync(root, { recursive: true, force: true });
  }
});

// ABSENCE REFUSES. A record that will not load is reported as UNKNOWN against its own path --
// never omitted, and never zeroed into "nothing is happening here".
test("a record that will not load reports unknown, not an empty conversation", async () => {
  const root = scratch();
  const good = recordWith(join(root, "good.zettel"), {});
  const bad = recordWith(join(root, "bad.zettel"), {}, "{ this is not json");
  const sweeper = createStateSweeper();
  try {
    const answer = await sweeper.conversationsFor([good, bad], "julian");
    assert.equal(answer.size, 2, "every path asked about comes back");
    const badState = answer.get(bad);
    assert.ok(badState !== undefined && "unknown" in badState, "the bad record is unknown");
    const goodState = answer.get(good);
    assert.ok(goodState !== undefined && !("unknown" in goodState), "the good record is not");
  } finally {
    sweeper.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("title reads stay off-thread and one unreadable record degrades only itself", async () => {
  const root = scratch();
  const title = serialize(doc(
    marker(pid("julian", 0), "heading"), text(pid("julian", 1), "The quiet shelf"),
  ));
  const good = recordWith(join(root, "good.zettel"), {}, title);
  const bad = recordWith(join(root, "bad.zettel"), {}, "{ this is not json");
  const sweeper = createStateSweeper();
  try {
    const answer = await sweeper.titlesFor([good, bad]);
    assert.equal(answer.get(good), "The quiet shelf");
    const badTitle = answer.get(bad);
    assert.ok(typeof badTitle === "object" && badTitle !== null && "unknown" in badTitle);
    assert.notEqual(sweeper.pid(), process.pid);
  } finally {
    sweeper.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("two unchanged title reads replay once and make one sweeper round-trip", async () => {
  const root = scratch();
  const dir = recordWith(join(root, "a.zettel"), {});
  const sweeper = createStateSweeper();
  try {
    await sweeper.titlesFor([dir]);
    await sweeper.titlesFor([dir]);
    assert.equal(sweeper.replays(), 1, "the unchanged record was materialized once");
    assert.equal(sweeper.roundTrips(), 1, "the cache hit never crossed into the child");
  } finally {
    sweeper.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("a title landing invalidates that record alone, including a namespaced landing", async () => {
  const root = scratch();
  const changed = recordWith(join(root, "changed.zettel"), {});
  const untouched = recordWith(join(root, "untouched.zettel"), {});
  const sweeper = createStateSweeper();
  try {
    await sweeper.titlesFor([changed, untouched]);
    mkdirSync(join(changed, "txns", "cc"), { recursive: true });
    writeFileSync(join(changed, "txns", "cc", "serve-snappy.0.json"), "{}");
    await sweeper.titlesFor([changed, untouched]);
    assert.equal(sweeper.replays(), 3, "two cold records plus changed, never untouched twice");
    assert.equal(sweeper.roundTrips(), 2, "the changed subset crossed once");
  } finally {
    sweeper.close();
    rmSync(root, { recursive: true, force: true });
  }
});

// A CLOSED SWEEPER REFUSES; it does not quietly respawn and answer as if nothing happened.
test("a closed sweeper refuses the next question", async () => {
  const sweeper = createStateSweeper();
  sweeper.close();
  await assert.rejects(() => sweeper.conversationsFor([], "julian"), /closed/);
});

// THE CACHE IS KEYED BY TXN COUNT -- the only cheap thing that changes when a record changes.
// A re-poll of an unchanged shelf must not replay anything, which is observable as the child
// reporting the work it actually did.
test("a second question about an unchanged record does no second replay", async () => {
  const root = scratch();
  const dir = recordWith(join(root, "a.zettel"), {});
  const sweeper = createStateSweeper();
  try {
    const first = await sweeper.conversationsFor([dir], "julian");
    const second = await sweeper.conversationsFor([dir], "julian");
    assert.deepEqual(second.get(dir), first.get(dir), "the same answer");
    assert.equal(sweeper.replays(), 1, "and it was replayed once, not twice");
  } finally {
    sweeper.close();
    rmSync(root, { recursive: true, force: true });
  }
});

// A NEW TXN INVALIDATES IT, or the cache is a lie that gets more wrong the longer a server runs.
test("a landed txn re-reads that record", async () => {
  const root = scratch();
  const dir = recordWith(join(root, "a.zettel"), {});
  const sweeper = createStateSweeper();
  try {
    await sweeper.conversationsFor([dir], "julian");
    writeFileSync(join(dir, "txns", "julian.0.json"), "{}");
    await sweeper.conversationsFor([dir], "julian");
    assert.equal(sweeper.replays(), 2, "the count moved, so the record was re-read");
  } finally {
    sweeper.close();
    rmSync(root, { recursive: true, force: true });
  }
});

// A NAMESPACED SEAT'S TXN IS A LANDED TXN TOO. Every agent seat in this repository writes to
// `txns/<namespace>/<seat>.<range>.json` -- one directory level below the flat files the other
// cache tests write. If the cache key only counted TOP-LEVEL entries, this write would leave the
// key unchanged and the sweeper would keep serving the pre-reply answer for the rest of the
// server's life, which is exactly the headline case this feature exists to report: an agent
// replied, and you owe a turn. Fix-round-1 finding CRITICAL 1, 2026-09-01.
test("a txn landed in a namespaced seat's subdirectory re-reads that record", async () => {
  const root = scratch();
  const dir = recordWith(join(root, "a.zettel"), {});
  const sweeper = createStateSweeper();
  try {
    await sweeper.conversationsFor([dir], "julian");
    mkdirSync(join(dir, "txns", "cc"), { recursive: true });
    writeFileSync(join(dir, "txns", "cc", "gloss-review.0.json"), "{}");
    await sweeper.conversationsFor([dir], "julian");
    assert.equal(sweeper.replays(), 2, "the nested file moved the count, so the record was re-read");
  } finally {
    sweeper.close();
    rmSync(root, { recursive: true, force: true });
  }
});

// THE VIEWER IS PART OF THE KEY. "What does julian owe" and "what does atlas owe" are different
// questions about the same bytes, and a cache that forgets this answers the wrong person.
test("a different viewer is a different question", async () => {
  const root = scratch();
  const dir = recordWith(join(root, "a.zettel"), {});
  const sweeper = createStateSweeper();
  try {
    await sweeper.conversationsFor([dir], "julian");
    await sweeper.conversationsFor([dir], "atlas");
    assert.equal(sweeper.replays(), 2, "the second viewer got their own reading");
  } finally {
    sweeper.close();
    rmSync(root, { recursive: true, force: true });
  }
});

// THE THRASH THE PREVIOUS TEST CANNOT SEE (fix round 2, finding F5). "A different viewer is a
// different question" only proves two viewers MISS on their first ask each -- that is true both
// before and after this fix, and stays green even with a dir-only cache key. What it cannot catch
// is what happens on the THIRD ask: with a cache keyed on dir alone (viewer merely compared), seat
// B's read overwrites the one slot for `dir`, so seat A's SECOND ask misses too, even though
// nothing about the record or seat A's own prior answer changed. Keyed by (viewer, dir), seat A's
// entry is untouched by seat B ever asking, so this must cost exactly two replays -- A's first ask
// and B's first ask -- not three.
test("a returning viewer does not thrash the cache seat B disturbed", async () => {
  const root = scratch();
  const dir = recordWith(join(root, "a.zettel"), {});
  const sweeper = createStateSweeper();
  try {
    await sweeper.conversationsFor([dir], "julian");
    await sweeper.conversationsFor([dir], "atlas");
    await sweeper.conversationsFor([dir], "julian");
    assert.equal(sweeper.replays(), 2, "julian, atlas, julian again: two replays, not three");
  } finally {
    sweeper.close();
    rmSync(root, { recursive: true, force: true });
  }
});

// THE OTHER HALF OF F5: eviction. A record that leaves the shelf must not go on holding a cache
// slot forever -- `conversationsFor` is always called with the FULL current shelf, so a dir
// missing from a later call is a dir that left, not a dir this particular poll happened to skip.
test("a record that leaves the shelf is evicted, and its slot is not reused by mistake", async () => {
  const root = scratch();
  const staying = recordWith(join(root, "staying.zettel"), {});
  const leaving = recordWith(join(root, "leaving.zettel"), {});
  const sweeper = createStateSweeper();
  try {
    await sweeper.conversationsFor([staying, leaving], "julian");
    assert.equal(sweeper.replays(), 2, "both records read once");
    // `leaving` drops off the shelf; only `staying` is asked about from here on.
    await sweeper.conversationsFor([staying], "julian");
    assert.equal(sweeper.replays(), 2, "the unchanged, still-present record is still cached");
    // If `leaving` re-appears later (undeleted, or a different record lands at the same path),
    // it must be read fresh rather than answered from a slot that should have been evicted.
    await sweeper.conversationsFor([staying, leaving], "julian");
    assert.equal(sweeper.replays(), 3, "the returning record was re-read, not served stale");
  } finally {
    sweeper.close();
    rmSync(root, { recursive: true, force: true });
  }
});

// ---- The channel's own failures, against a stand-in child --------------------------------
//
// A REAL child cannot be made to answer short or lie about its work without racing it, and these
// properties are about the near end of the channel, not the far one. `stub` is a
// ChildProcess-shaped emitter: it records what was sent and answers when told to. Mirrors
// links-sweeper.test.ts's own stub, deliberately.

interface Stub {
  readonly child: ChildProcess;
  readonly sent: unknown[];
  reply(message: unknown): void;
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
  };
};

const spawning = (one: Stub): SpawnSweeper => () => one.child;

// A SHORT REPLY IS REFUSED, NOT PATCHED OVER. `StateReply`'s own doc comment promises "one entry
// per path asked about... never short, never reordered" -- this is what makes that promise real
// rather than aspirational. Fix-round-1 finding IMPORTANT 3, 2026-09-01.
test("a reply with fewer states than paths asked about is rejected, not silently short", async () => {
  const one = stub();
  const sweeper = createStateSweeper(spawning(one));
  const asked = sweeper.conversationsFor(["/a.zettel", "/b.zettel"], "julian");
  one.reply({ id: 0, states: [{ owedCount: 0, counterpart: null, counterparts: 0, openCount: 0 }], replays: 1 });
  await assert.rejects(asked, (err: Error) => /1 record\(s\) for a question about 2/.test(err.message));
  sweeper.close();
});

test("a title reply cannot omit a record", async () => {
  const one = stub();
  const sweeper = createStateSweeper(spawning(one));
  const asked = sweeper.titlesFor(["/a.zettel", "/b.zettel"]);
  one.reply({ id: 0, titles: ["A"], replays: 1 });
  await assert.rejects(asked, /1 record\(s\) for a question about 2/);
  sweeper.close();
});

// A malformed `replays` COUNT DOES NOT POISON THE RUNNING TOTAL. One reply with a missing or
// non-integer `replays` must not turn every later `replays()` read into NaN, which would make the
// cache-cost gate silently pass anything ever after. Fix-round-1 finding IMPORTANT 4, 2026-09-01.
test("a reply with a non-integer replays count is ignored, not added", async () => {
  const one = stub();
  const sweeper = createStateSweeper(spawning(one));
  const asked = sweeper.conversationsFor(["/a.zettel"], "julian");
  one.reply({ id: 0, states: [{ owedCount: 0, counterpart: null, counterparts: 0, openCount: 0 }], replays: "not a number" });
  await asked;
  assert.equal(sweeper.replays(), 0, "the malformed count contributed nothing, not NaN");
  sweeper.close();
});

test("a scoped title read retains already loaded archives without replaying them", async () => {
  const root = scratch();
  const active = recordWith(join(root, 'active.zettel'), {});
  const archived = recordWith(join(root, 'archived.zettel'), {});
  const all = [active, archived];
  const sweeper = createStateSweeper();
  try {
    await sweeper.titlesFor(all);
    const before = sweeper.replays();
    await sweeper.titlesFor([active], all);
    await sweeper.titlesFor(all);
    assert.equal(sweeper.replays(), before, 'active-only polling must not evict archived titles');
  } finally { sweeper.close(); rmSync(root, { recursive: true, force: true }); }
});

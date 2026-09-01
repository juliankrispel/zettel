import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStateSweeper } from "../src/state-sweeper.ts";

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

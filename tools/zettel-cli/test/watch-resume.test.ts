import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { createButler } from "../../butler/src/server.ts";
import { runWatch, parseResume, type Watcher } from "../src/watch/index.ts";
import type { Wake } from "../src/watch/decide.ts";

// Task 7's own gate: a mention that lands while a seat is PARKED (Tasks 1-6) must still wake the
// watcher that returns to claim it. `runWatch` seeds `seen` from `listTxnFiles` at startup and
// used to drop any mention already on disk as "archive" — correct at a cold start, wrong the
// instant the butler retained and can replay it. These three tests are a REAL butler
// (`createButler`) and a REAL `runWatch`: a stub on either side would model the defect away, since
// the bug lives in the seam between the two, not in either process alone.

const BASE_JSON = '{"markOps":[],"runs":[],"v":1}';

const delay = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const settle = (): Promise<void> => delay(60);

const until = async (cond: () => boolean, ms = 3_000): Promise<void> => {
  const deadline = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error("condition never became true");
    await delay(20);
  }
};

/**
 * A minimal txn envelope that mentions `to`.
 *
 * The shape is NOT free-form: `mentionedSeats` (packages/marginalia/src/mentions.ts:182) reads
 * `op.insert.content[]` and counts a run only when `kind === "inline-object"` and
 * `objectType === "mention"` with a non-empty `props.seat`. A `meta.mentions` array — the shape
 * one would reach for — mentions nobody, and the resulting test would watch a doorbell that was
 * never rung.
 */
const writeMentionTxn = (docDir: string, name: string, to: string, seq = 1): void =>
  writeFileSync(join(docDir, "txns", name), JSON.stringify({
    tv: 0, agent: "cc/b", seq,
    ops: [{ insert: { content: [{ kind: "inline-object", objectType: "mention", props: { seat: to } }] } }],
  }));

const listen = (dir: string): Promise<{ server: Server; url: string }> =>
  new Promise((resolvePromise) => {
    const server = createButler(dir, { eventSweepMs: 50 });
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as AddressInfo).port;
      resolvePromise({ server, url: `http://127.0.0.1:${port}` });
    });
  });

const closeServer = (server: Server): Promise<void> => {
  server.closeAllConnections?.();
  return new Promise((resolvePromise, reject) => {
    server.close((err) => (err ? reject(err) : resolvePromise()));
  });
};

// One record dir, and a butler that can be torn down and rebuilt on the SAME dir. Gate 4b needs a
// genuine restart — a new epoch, an empty in-memory event log, no park carried over — because the
// rule under test is keyed on the ANCHOR the butler hands back, not on "did the client reconnect".
// Keying it on reconnection instead would let a restarted butler (which has no drain bound at all)
// lift suppression and replay the whole on-disk archive as wakes: a storm. Only a real restart
// proves that does not happen; a fiat "pretend it restarted" state would not exercise the epoch
// mismatch that makes the fresh hello omit `anchor`.
const startButler = async (): Promise<{
  docDir: string;
  url: string;
  restart: () => Promise<{ url: string }>;
  cleanup: () => Promise<void>;
}> => {
  const docDir = mkdtempSync(join(tmpdir(), "watch-resume-"));
  mkdirSync(join(docDir, "txns"), { recursive: true });
  writeFileSync(join(docDir, "base.json"), BASE_JSON);
  let current = await listen(docDir);
  const restart = async (): Promise<{ url: string }> => {
    await closeServer(current.server);
    current = await listen(docDir);
    return { url: current.url };
  };
  return {
    docDir,
    url: current.url,
    restart,
    cleanup: async () => {
      await closeServer(current.server);
      rmSync(docDir, { recursive: true, force: true });
    },
  };
};

test("gate 3: a mention that lands during the park wakes the returning watcher", async () => {
  const { docDir, url, cleanup } = await startButler();
  let w1: Watcher | null = null;
  let w2: Watcher | null = null;
  try {
    const first: Wake[] = [];
    // wakeOnAgents: true — the mention's minting seat ("cc/b") is itself agent-shaped
    // (SEAT_RE in collab-proto/seat-grammar.ts), and the default agent-mention suppression
    // (`isAgentSeat`) is an orthogonal gate to the one under test here; without it every mention
    // in this file would be swallowed as "not auto-waking" before ever reaching the seen check.
    w1 = runWatch(docDir, "cc/a", { butler: url, wakeOnAgents: true, onNext: (w) => first.push(w) });
    await settle();
    writeMentionTxn(docDir, "cc-b.1.json", "cc/a");        // the first wake
    await until(() => first.length === 1);

    // The park is standing (the first watcher parked itself on delivery — see routeEvent's
    // `stop(false)`). This is the mention the old code ate: it hits disk, so the returning
    // watcher's `seen` seed suppresses it as archive.
    writeMentionTxn(docDir, "cc-b.2.json", "cc/a");
    await settle();

    const second: Wake[] = [];
    w2 = runWatch(docDir, "cc/a", { butler: url, wakeOnAgents: true, onNext: (w) => second.push(w) });
    await until(() => second.length === 1);
    assert.equal(second[0]!.file, "cc-b.2.json", "the gap mention must wake, not be suppressed as stale");
  } finally {
    w1?.stop();
    w2?.stop();
    await cleanup();
  }
});

test("gate 4c: the drain is not keyed on a live park", async () => {
  const { docDir, url, cleanup } = await startButler();
  let w1: Watcher | null = null;
  let w2: Watcher | null = null;
  try {
    const first: Wake[] = [];
    let token: string | null = null;
    w1 = runWatch(docDir, "cc/a", {
      butler: url, graceMs: 60, wakeOnAgents: true, onAnchor: (t) => { token = t; }, onNext: (x) => first.push(x),
    });
    await settle();
    writeMentionTxn(docDir, "cc-b.1.json", "cc/a");
    await until(() => first.length === 1);
    await delay(200);                                       // let the park EXPIRE
    writeMentionTxn(docDir, "cc-b.2.json", "cc/a", 2);
    await settle();

    const second: Wake[] = [];
    assert.ok(token, "the first watcher must have published its own word before exiting");
    w2 = runWatch(docDir, "cc/a", {
      butler: url, wakeOnAgents: true, resume: parseResume(token!)!, onNext: (x) => second.push(x),
    });
    await until(() => second.length === 1);
    assert.equal(second[0]!.file, "cc-b.2.json", "a same-epoch token anchors the drain with no park standing");
  } finally {
    w1?.stop();
    w2?.stop();
    await cleanup();
  }
});

test("gate 4b: after a butler RESTART the stale token is a cold start, not a replay storm", async () => {
  const { docDir, url, restart, cleanup } = await startButler();
  let w1: Watcher | null = null;
  let w2: Watcher | null = null;
  try {
    w1 = runWatch(docDir, "cc/a", { butler: url, wakeOnAgents: true, onNext: () => {} });
    await settle();
    writeMentionTxn(docDir, "cc-b.1.json", "cc/a");
    await settle();
    const stale = `${"0".repeat(8)}-0000-4000-8000-${"0".repeat(12)}.5`;   // an epoch this butler never had
    const fresh = await restart();                                        // new epoch, empty event log
    const wakes: Wake[] = [];
    w2 = runWatch(docDir, "cc/a", {
      butler: fresh.url, wakeOnAgents: true, resume: parseResume(stale)!, onNext: (w) => wakes.push(w),
    });
    await delay(300);
    assert.deepEqual(wakes, [], "suppression stays in force: no anchor, so the archive is not replayed as wakes");
  } finally {
    w1?.stop();
    w2?.stop();
    await cleanup();
  }
});

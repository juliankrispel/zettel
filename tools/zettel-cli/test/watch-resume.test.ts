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
import { routeOf, docName } from "./stub-routes.ts";

// Task 7's own gate: a mention that lands while a seat is PARKED (Tasks 1-6) must still wake the
// watcher that returns to claim it. `runWatch` seeds `seen` from `listTxnFiles` at startup and
// used to drop any mention already on disk as "archive" — correct at a cold start, wrong the
// instant the butler retained and can replay it. Gates 3 and 4c below run a REAL butler
// (`createButler`) and a REAL `runWatch`: a stub on either side would model the defect away, since
// the bug lives in the seam between the two, not in either process alone. Gate 4b (the over-fire
// proof) needs the OPPOSITE: a fully controlled stub, because it has to force two back-to-back
// connections — one anchored, one not — inside a single process and prove the first cannot leak
// its anchored state into the second. A real butler cannot be told to do that on demand.

const BASE_JSON = '{"markOps":[],"runs":[],"v":1}';

const delay = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const settle = (): Promise<void> => delay(60);

const until = async (cond: () => boolean | Promise<boolean>, ms = 3_000): Promise<void> => {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await cond()) return;
    await delay(20);
  }
  throw new Error("condition never became true");
};

/**
 * A minimal txn envelope that mentions `to`, from a plain HUMAN seat.
 *
 * `agent: "julian"` on purpose, not an agent-shaped seat like "cc/b": `isAgentSeat`
 * (index.ts) requires a "/" in the seat, so a human minting seat wakes under the DEFAULT
 * configuration with no `wakeOnAgents` flag needed. Using an agent-shaped minting seat here
 * was tried first and every gate below had to carry `wakeOnAgents: true` just to reach the
 * code this file actually tests — an orthogonal suppression masking the one under test. It is
 * also the more representative scenario: "a mention from a human, answered by an agent that
 * parks mid-answer" is the founding case Task 7 exists for.
 *
 * The shape is NOT free-form: `mentionedSeats` (packages/marginalia/src/mentions.ts:182) reads
 * `op.insert.content[]` and counts a run only when `kind === "inline-object"` and
 * `objectType === "mention"` with a non-empty `props.seat`. A `meta.mentions` array — the shape
 * one would reach for — mentions nobody, and the resulting test would watch a doorbell that was
 * never rung.
 */
const writeMentionTxn = (docDir: string, name: string, to: string, seq = 1): void =>
  writeFileSync(join(docDir, "txns", name), JSON.stringify({
    tv: 0, agent: "julian", seq,
    ops: [{ insert: { content: [{ kind: "inline-object", objectType: "mention", props: { seat: to } }] } }],
  }));

const listen = (dir: string): Promise<{ server: Server; url: string }> =>
  new Promise((resolvePromise) => {
    const server = createButler(dir, { eventSweepMs: 50 });
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as AddressInfo).port;
      // The document's name is part of the base URL now (butler serves every route under it), so
      // the restart below hands back a base that still addresses the SAME document -- which is
      // what makes "same dir, new process" the only thing that changed.
      resolvePromise({ server, url: `http://127.0.0.1:${port}/${docName(dir)}` });
    });
  });

const closeServer = (server: Server): Promise<void> => {
  server.closeAllConnections?.();
  return new Promise((resolvePromise, reject) => {
    server.close((err) => (err ? reject(err) : resolvePromise()));
  });
};

// A 423 ("already claimed by a live connection") is TERMINAL for `connectButlerEvents` — no
// retry, by design (index.ts's 423 branch aborts and returns). The FIRST watcher's `ac.abort()`
// on the client side is not synchronous with the BUTLER noticing the socket close and tearing
// down the LIVE registration (`book.seats`) a returning claim is checked against — a real, if
// usually fast, loopback round trip. A test that starts the second watcher exactly once and just
// waits can lose that race: the connection 423s, `connectButlerEvents` gives up for good, and the
// caller's own `until` times out looking exactly like Task 7's defect rather than a scheduling
// artifact.
//
// `/roster` cannot arbitrate this, and was tried first: `rosterSeats` (clients.ts) unions LIVE
// and PARKED seats into one list, so a parked seat — which is exactly gate 3's intended state
// for the returning connection to find — never leaves it. Polling for absence there doesn't
// detect "the live registration is gone, try again" at all; it waits for the full park GRACE
// instead, which is minutes, not milliseconds (proven empirically: it reliably timed out at 3s
// against a 120s default grace). Retrying the CONNECTION itself, on the wire-level signal
// `connectButlerEvents` already logs, is the actual fix.
const connectRetryingLiveClaim = async (
  make: (log: (l: string) => void, onNext: (w: Wake) => void) => Watcher,
  onWake: (wake: Wake) => void,
  ms = 3_000,
): Promise<Watcher> => {
  const deadline = Date.now() + ms;
  for (;;) {
    const lines: string[] = [];
    let woke = false;
    const w = make((l) => lines.push(l), (wake) => { woke = true; onWake(wake); });
    const refused = await (async (): Promise<boolean> => {
      const inner = Date.now() + 500;
      while (Date.now() < inner) {
        if (lines.some((l) => l.includes("seat claim refused"))) return true;
        if (woke) return false;
        await delay(15);
      }
      return false;
    })();
    if (!refused) return w;
    w.stop();
    if (Date.now() > deadline) {
      throw new Error("second connection kept losing the live-claim race against the first's still-closing socket");
    }
    await delay(100);
  }
};

// One record dir, and a butler that can be torn down and rebuilt on the SAME dir. The
// restart-shaped gate below needs a genuine restart — a new epoch, an empty in-memory event log,
// no park carried over — because the rule under test is keyed on the ANCHOR the butler hands
// back, not on "did the client reconnect". A fiat "pretend it restarted" state would not
// exercise the epoch mismatch that makes the fresh hello omit `anchor`.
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
    w1 = runWatch(docDir, "cc/a", { butler: url, onNext: (w) => first.push(w) });
    await settle();
    writeMentionTxn(docDir, "julian.1.json", "cc/a");       // the first wake
    await until(() => first.length === 1);

    // The park is standing (the first watcher parked itself on delivery — see routeEvent's
    // `stop(false)`). This is the mention the old code ate: it hits disk, so the returning
    // watcher's `seen` seed suppresses it as archive.
    writeMentionTxn(docDir, "julian.2.json", "cc/a");

    const second: Wake[] = [];
    w2 = await connectRetryingLiveClaim(
      (log, onNext) => runWatch(docDir, "cc/a", { butler: url, onNext, log }),
      (w) => second.push(w),
    );
    await until(() => second.length === 1);
    assert.equal(second[0]!.file, "julian.2.json", "the gap mention must wake, not be suppressed as stale");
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
      butler: url, graceMs: 60, onAnchor: (t) => { token = t; }, onNext: (x) => first.push(x),
    });
    await settle();
    writeMentionTxn(docDir, "julian.1.json", "cc/a");
    await until(() => first.length === 1);
    await delay(200);                                       // let the park EXPIRE
    writeMentionTxn(docDir, "julian.2.json", "cc/a", 2);

    const second: Wake[] = [];
    assert.ok(token, "the first watcher must have published its own word before exiting");
    // Same live-claim race as gate 3's, guarded the same way — see connectRetryingLiveClaim's
    // own comment. The park has already expired here (delay(200) above outlasts the 60ms grace),
    // so this window is smaller than gate 3's, but not provably zero.
    w2 = await connectRetryingLiveClaim(
      (log, onNext) => runWatch(docDir, "cc/a", { butler: url, resume: parseResume(token!)!, onNext, log }),
      (w) => second.push(w),
    );
    await until(() => second.length === 1);
    assert.equal(second[0]!.file, "julian.2.json", "a same-epoch token anchors the drain with no park standing");
  } finally {
    w1?.stop();
    w2?.stop();
    await cleanup();
  }
});

// ---- gate 4b: the over-fire proof ------------------------------------------------------------
//
// This is the gate the mutation check in the report is actually about: prove the rule does NOT
// over-fire. A restart-shaped version of this (further below) cannot prove it: `createButler`
// seeds `seenEvents` from disk at construction without publishing, so a restarted butler's
// `eventLog` is empty and its drain never runs at all — `assert.deepEqual(wakes, [])` in that
// shape passes whether `anchored` is wired correctly, hard-coded true, deleted outright, or `w2`
// never connects. A gate whose assertion holds under every one of those is not testing anything.
//
// The fix: a STUB butler in the `installFetch`/`stubButler` style of watch-verb.test.ts, run in
// ONE process (one `runWatch` call, one `connectButlerEvents` closure) across THREE connections.
// Two connections, not three, were tried first and caught only ONE of the two mutations that
// matter — recorded here because the reason is not obvious:
//
//   - hard-coding `anchored = event.anchor !== undefined` to a bare `true` is only observable on
//     a connection whose hello EXISTS and explicitly omits `anchor` — the mutated line has to run
//     and ignore what the hello said.
//   - hoisting `let anchored` out of the `while` loop is only observable on a connection that
//     never gets a hello parsed AT ALL — `anchored = event.anchor !== undefined` runs
//     unconditionally (both to `true` and to `false`) on every hello a connection DOES receive,
//     so a hello that arrives normally re-derives the right answer regardless of where `anchored`
//     is declared. Hoisting is provably inert against a connection that gets a normal cold hello
//     (confirmed empirically before this test had three connections: the hoist mutation left the
//     whole file green).
//
// Those are two different seams, and no single connection-transition exercises both — a
// connection with a valid anchor-less hello can't ALSO be the "no hello at all" case. Three
// connections isolate them cleanly:
const eventFrame = (event: string, payload: unknown): string =>
  `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;

test("gate 4b: an anchored connection's flag does not leak, and a cold hello is not ignored", async () => {
  const dir = mkdtempSync(join(tmpdir(), "watch-resume-overfire-"));
  mkdirSync(join(dir, "txns"), { recursive: true });
  writeFileSync(join(dir, "base.json"), BASE_JSON);
  // On disk BEFORE the watcher starts: what `seen` seeds with, and what any cold (unanchored)
  // connection must still treat as archive.
  writeFileSync(join(dir, "txns", "archived-a.json"), '{"tv":0,"agent":"julian","seq":1,"ops":[]}');
  writeFileSync(join(dir, "txns", "archived-b.json"), '{"tv":0,"agent":"julian","seq":1,"ops":[]}');

  // The stub answers only under this document's name, the same shape a real butler routes on.
  const name = docName(dir);
  const real = globalThis.fetch;
  let call = 0;
  globalThis.fetch = (async (url: string | URL | Request) => {
    const href = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
    const route = routeOf(href);
    if (route === `/${name}/roster`) return new Response("[]", { status: 200 });
    if (route !== `/${name}/events`) return new Response("not found", { status: 404 });
    call += 1;
    if (call === 1) {
      // Connection 1: ANCHORED (the butler says so explicitly) and delivers a mention for a
      // file that was never on disk — nothing here should be suppressed. Establishes the `true`
      // that a later connection must not inherit.
      return new Response(new ReadableStream({
        start(c) {
          c.enqueue(new TextEncoder().encode(
            eventFrame("hello", { event: "hello", seq: 0, epoch: "e1", anchor: "client" }),
          ));
          c.enqueue(new TextEncoder().encode(
            eventFrame("mention", { event: "mention", seq: 1, file: "fresh1.json", to: "cc/a", mintingSeat: "julian" }),
          ));
          c.close(); // a clean end — `connectButlerEvents` reconnects ~1s later
        },
      }), { status: 200 });
    }
    if (call === 2) {
      // Connection 2: catches the HOIST mutation (arm a). Deliberately NO hello frame at all —
      // this is the one shape where scope, not assignment logic, decides the outcome. Per-attempt
      // scoping starts this connection at its own fresh `false`; a hoisted binding is still
      // carrying connection 1's `true`.
      return new Response(new ReadableStream({
        start(c) {
          c.enqueue(new TextEncoder().encode(
            eventFrame("mention", { event: "mention", seq: 2, file: "archived-a.json", to: "cc/a", mintingSeat: "julian" }),
          ));
          c.close();
        },
      }), { status: 200 });
    }
    // Connection 3 (and any later retry): catches the HARD-CODE mutation (arm b). A real hello
    // arrives and explicitly omits `anchor` — the correct assignment reads that as `false`; a
    // hard-coded `anchored = true` ignores it.
    return new Response(new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode(eventFrame("hello", { event: "hello", seq: 2, epoch: "e1" })));
        c.enqueue(new TextEncoder().encode(
          eventFrame("mention", { event: "mention", seq: 3, file: "archived-b.json", to: "cc/a", mintingSeat: "julian" }),
        ));
        // Left open on purpose: a resident watcher never sees `done`, so there is nothing more
        // for this stub to do once the frame is written.
      },
    }), { status: 200 });
  }) as typeof fetch;

  const lines: string[] = [];
  let w: Watcher | null = null;
  try {
    w = runWatch(dir, "cc/a", {
      butler: `http://stub.test/${name}`,
      debounceMs: 10,
      log: (l) => lines.push(l),
      rosterOf: async () => ({ reachable: true, seats: new Set<string>(), failure: null }),
    });
    await until(() => lines.some((l) => l.includes("fresh1.json")));
    await until(() => lines.some((l) => l.includes("stale mention replay for archived-a.json")));
    await until(() => lines.some((l) => l.includes("stale mention replay for archived-b.json")));
    assert.equal(
      lines.some((l) => l.includes("archived-a.json") && !l.includes("stale mention replay")),
      false,
      "arm a: a connection with NO hello at all must not inherit a prior connection's anchored=true",
    );
    assert.equal(
      lines.some((l) => l.includes("archived-b.json") && !l.includes("stale mention replay")),
      false,
      "arm b: a hello that explicitly omits `anchor` must actually be read, not overridden to true",
    );
  } finally {
    w?.stop();
    globalThis.fetch = real;
    rmSync(dir, { recursive: true, force: true });
  }
});

// Supplementary, NOT the over-fire proof (see the block comment above gate 4b): a genuine butler
// restart is a real-world instance of "no anchor available", worth pinning on its own terms
// (new epoch, empty event log, the 409-free cold-start path), but its own assertion
// (`wakes` stays empty) holds for reasons that have nothing to do with `anchored` — the
// restarted butler's `eventLog` is empty, so its drain never runs regardless of the flag. Do not
// read a green result here as proof the rule resists over-firing; that proof is gate 4b above.
test("gate 4b-restart (supplementary): after a butler RESTART the stale token is a cold start", async () => {
  const { docDir, url, restart, cleanup } = await startButler();
  let w1: Watcher | null = null;
  let w2: Watcher | null = null;
  try {
    w1 = runWatch(docDir, "cc/a", { butler: url, onNext: () => {} });
    await settle();
    writeMentionTxn(docDir, "julian.1.json", "cc/a");
    await settle();
    const stale = `${"0".repeat(8)}-0000-4000-8000-${"0".repeat(12)}.5`;   // an epoch this butler never had
    const fresh = await restart();                                        // new epoch, empty event log
    const wakes: Wake[] = [];
    w2 = runWatch(docDir, "cc/a", { butler: fresh.url, resume: parseResume(stale)!, onNext: (w) => wakes.push(w) });
    await delay(300);
    assert.deepEqual(wakes, [], "no anchor after a restart, so the archive is not replayed as wakes");
  } finally {
    w1?.stop();
    w2?.stop();
    await cleanup();
  }
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { serveRoots } from "../src/serve.ts";

// PLAIN NODE LAW, same as `txn-door.test.ts`'s own rule for this package: no `@zettel/*` import
// anywhere in this file. `tools/butler` has no such dependency declared (see
// `zero-dependency.test.ts`), so the doc bytes below are hand-built JSON in the exact shape
// `@zettel/model`'s `serialize(doc(...))` produces -- checked once against the real library while
// writing this file -- rather than importing the library just for a test fixture.
const EMPTY_DOC = '{"markOps":[],"runs":[],"v":1}';

// `GET /.shelf/state` (shelf-says-what-is-owed, Task 4): the route that joins the state sweeper's
// answer (what the FILES say) with `ServedRecord.seatsHere()` (who is CONNECTED right now). These
// tests exercise the route over real HTTP, against a real server -- the same level `many-
// documents.test.ts` and `held-root.test.ts` already work at -- rather than calling `shelfStateFor`
// directly, which `shelf-state.test.ts` (zettel-cli) already covers in isolation.

// REALPATHED, same trap as every other fixture in this suite: mkdtemp hands back /var/... for
// /private/var/... on macOS, and `shelfFor` uses the realpath.
const bootRoot = (...names: readonly string[]): string => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "shelf-state-route-")));
  for (const name of names) {
    const dir = join(root, `${name}.zettel`);
    mkdirSync(join(dir, "txns"), { recursive: true });
    writeFileSync(join(dir, "base.json"), EMPTY_DOC);
  }
  return root;
};

/** One text run's worth of hand-built JSON, in the exact shape `@zettel/model`'s `text()` +
 *  `serialize()` produce -- see the `EMPTY_DOC` comment above for why this is spelled out by hand
 *  rather than imported. */
const textRun = (counter: number): object =>
  ({ attrs: {}, kind: "text", startId: { agent: "base", counter }, text: "some ordinary prose " });

/** A root with `count` records, each carrying `ops` text ops -- enough CRDT replay to keep a
 *  sweep of the whole shelf in flight for close to a second, which is what the mid-sweep-kill
 *  tests below need: a window to act in before the child answers on its own. Calibrated against
 *  a real `createStateSweeper()` while writing this file: 3 records * 50,000 ops each measured
 *  ~1.0-1.1s of wall time for the whole sweep on this machine. */
const heavyRoot = (count: number, ops: number): string => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "shelf-state-heavy-")));
  for (let n = 0; n < count; n++) {
    const dir = join(root, `heavy${n}.zettel`);
    mkdirSync(join(dir, "txns"), { recursive: true });
    const runs: object[] = [{ attrs: {}, id: { agent: "base", counter: 0 }, kind: "marker", markerType: "paragraph" }];
    for (let i = 1; i <= ops; i++) runs.push(textRun(i));
    writeFileSync(join(dir, "base.json"), JSON.stringify({ markOps: [], runs, v: 1 }));
  }
  return root;
};

const serving = async (
  root: string,
  opts: Parameters<typeof serveRoots>[1] = {},
): Promise<{ base: string; stop: () => Promise<void> }> => {
  const server: Server = serveRoots(() => ({ kind: "ok", roots: [root] }), opts);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const { port } = server.address() as AddressInfo;
  return {
    base: `http://127.0.0.1:${port}`,
    stop: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }),
  };
};

// ---- pid plumbing for the "closed with the server" and "failed sweep" gates -----------------
//
// The sweeper client `serveRoots` holds is private to its closure -- by design, the same way
// `records` is private to it (`seats-here.test.ts`'s own header explains why: `createRecord` is
// driven directly there for the same reason). There is no seam to inject a stub sweeper either
// (Task 4's brief: "no ServeOptions injection is needed"). So these two gates read the one thing
// that IS observable from outside: the real child's pid, via the same `pgrep -f` the task's own
// closing instruction uses to check for leaks.

/** Only this test process's children; parallel suites and live hosts also run sweepers. */
const sweeperPids = (): number[] => {
  try {
    return execFileSync("pgrep", ["-P", String(process.pid), "-f", "state-sweeper-child"]).toString().trim()
      .split("\n").filter(Boolean).map(Number);
  } catch {
    return [];
  }
};

/** Alive by the only definition that matters here: the OS still has a process under that pid. */
const alive = (target: number): boolean => {
  try { process.kill(target, 0); return true; } catch { return false; }
};

/** Waits for a sweeper pid absent from `before` to appear -- the one THIS request's route spawned. */
const newSweeperPid = async (before: ReadonlySet<number>, ms: number): Promise<number> => {
  const started = Date.now();
  while (Date.now() - started < ms) {
    const found = sweeperPids().find((p) => !before.has(p));
    if (found !== undefined) return found;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error(`no new state sweeper child appeared within ${ms}ms`);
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

const openEvents = async (base: string, name: string, as: string): Promise<{ close: () => void }> => {
  const ctrl = new AbortController();
  const res = await fetch(`${base}/${name}/events?as=${encodeURIComponent(as)}`, { signal: ctrl.signal });
  const reader = res.body!.getReader();
  void (async () => {
    try { for (;;) { const { done } = await reader.read(); if (done) return; } } catch { /* aborted */ }
  })();
  return { close: () => ctrl.abort() };
};

// --------------------------------------------------------------------------- the happy path

test("answers one state per record, and joins presence with the sweep", async () => {
  const root = bootRoot("margin", "roadmap");
  const { base, stop } = await serving(root);
  const conn = await openEvents(base, "margin", "cc/probe");
  try {
    // Give the SSE registration a moment to land -- same settle window `seats-here.test.ts` uses.
    await new Promise((r) => setTimeout(r, 80));
    const res = await fetch(`${base}/.shelf/state?as=julian`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { states: { record: string; waiting: boolean; reason: { rule: string; seats?: string[] } }[] };
    assert.deepEqual(body.states.map((s) => s.record).sort(), ["margin", "roadmap"], "one entry per record on the shelf");

    const margin = body.states.find((s) => s.record === "margin")!;
    assert.equal(margin.reason.rule, "here", "the record with a live seat reports rule 1");
    assert.deepEqual(margin.reason.seats, ["cc/probe"]);
    assert.equal(margin.waiting, false, "'here' is not the same as 'owed'");

    const roadmap = body.states.find((s) => s.record === "roadmap")!;
    assert.equal(roadmap.reason.rule, "silent", "empty, no seats, freshly written -- nothing to report");
    assert.equal(roadmap.waiting, false);
  } finally {
    conn.close();
    await stop();
  }
});

// --------------------------------------------------------------------------- refusals

test("a missing ?as= refuses with 400 -- guessing a seat would answer nobody's question", async () => {
  const { base, stop } = await serving(bootRoot("margin"));
  try {
    const res = await fetch(`${base}/.shelf/state`);
    assert.equal(res.status, 400);
    const body = (await res.json()) as { error: string };
    assert.match(body.error, /\?as=/);
  } finally {
    await stop();
  }
});

test("an empty ?as= is refused the same way as a missing one", async () => {
  const { base, stop } = await serving(bootRoot("margin"));
  try {
    const res = await fetch(`${base}/.shelf/state?as=`);
    assert.equal(res.status, 400);
  } finally {
    await stop();
  }
});

test("a non-GET method is refused with 405", async () => {
  const { base, stop } = await serving(bootRoot("margin"));
  try {
    const res = await fetch(`${base}/.shelf/state?as=julian`, { method: "POST" });
    assert.equal(res.status, 405);
    const body = (await res.json()) as { error: string };
    assert.match(body.error, /GET/);
  } finally {
    await stop();
  }
});

// --------------------------------------------------------------------------- the sweep itself

test("a failed sweep answers 503 with a sentence, never {states: []}", async () => {
  // Three records, 50,000 ops each -- ~1.1s of replay measured for this shape on this machine
  // (state-sweeper.test.ts's own fixtures are trivial and answer in milliseconds, too fast to
  // reliably act on between "the child exists" and "the child has already answered").
  const root = heavyRoot(3, 50_000);
  const before = new Set(sweeperPids());
  const { base, stop } = await serving(root);
  try {
    const pending = fetch(`${base}/.shelf/state?as=julian`);
    const spawned = await newSweeperPid(before, 3_000);
    // Long enough for the question to cross the channel and real replay to be underway; short
    // against the ~1.1s the whole sweep takes, so this lands mid-sweep rather than after.
    await new Promise((r) => setTimeout(r, 400));
    process.kill(spawned, "SIGKILL");
    const res = await pending;
    assert.equal(res.status, 503, "a killed sweep must not be answered as success");
    const body = (await res.json()) as { error: string };
    assert.match(body.error, /could not be swept/, `expected the refusal sentence, got: ${body.error}`);
    assert.doesNotMatch(JSON.stringify(body), /"states":\[\]/, "absence must refuse, never stand in as an empty answer");
  } finally {
    await stop();
    rmSync(root, { recursive: true, force: true });
  }
});

// --------------------------------------------------------------------------- the close gate

// TASK 4 OWNS THIS WIRING. Task 2's review found nothing yet called `StateSweeper.close()`; this
// route is the first and only caller of `createStateSweeper()` in the butler, so this is the one
// place that gate can be proven. Measured cost of skipping it: 8 orphaned processes found on this
// machine in one day, 7 of them sweeper children up to 10 days old (see task-4-brief.md).
test("the state sweeper is closed when the server closes", async () => {
  const before = new Set(sweeperPids());
  const { base, stop } = await serving(bootRoot("margin"));
  // NO EARLY RETURN WITHOUT `stop()`. A thrown assertion here must still close the server -- a
  // leaked listening socket keeps the runner's event loop alive with no test ever saying so,
  // which is a hang, not a red. (Found the hard way: an earlier draft of this test had no
  // try/finally, and a 404 from the not-yet-wired route left the process running forever.)
  try {
    const res = await fetch(`${base}/.shelf/state?as=julian`);
    assert.equal(res.status, 200);
    await res.json();
    const spawned = await newSweeperPid(before, 3_000);
    assert.ok(alive(spawned), `sanity: the sweeper (${spawned}) must be running right after it answered`);
    await stop();
    const took = await goneWithin(spawned, 5_000);
    assert.ok(took !== null, `the state sweeper (pid ${spawned}) outlived the server that closed -- it is an orphan`);
  } finally {
    await stop().catch(() => {});
  }
});

test("archives stay unreplayed until included, and archive changes invalidate the scoped index", async () => {
  const root = bootRoot('finished');
  let archived = true;
  const before = sweeperPids();
  const { base, stop } = await serving(root, {
    arrangement: () => ({ groups: [], unreadable: [], archives: [{
      root, name: 'finished', record: 'finished.zettel', archived, at: '2026-09-13T00:00:00.000Z', history: [],
    }] }),
  });
  try {
    const index = await fetch(base + '/?archived=0');
    assert.deepEqual((await index.json()).map((row: { name: string }) => row.name), ['finished'], 'identities remain available for record links');
    const state = await fetch(base + '/.shelf/state?as=julian&archived=0');
    assert.deepEqual(await state.json(), { states: [] });
    assert.deepEqual(sweeperPids(), before, 'neither request may start a replay worker for archived records');
    const same = await fetch(base + '/?archived=0', { headers: { 'if-none-match': index.headers.get('etag')! } });
    assert.equal(same.status, 304);
    archived = false;
    const unarchived = await fetch(base + '/?archived=0', { headers: { 'if-none-match': index.headers.get('etag')! } });
    assert.equal(unarchived.status, 200, 'unarchiving must trigger a sweep even when the target record has not changed');
    archived = true;
    const all = await fetch(base + '/.shelf/state?as=julian');
    assert.deepEqual((await all.json()).states.map((row: { record: string }) => row.record), ['finished'], 'explicit full-library callers retain their reach');
  } finally { await stop(); }
});

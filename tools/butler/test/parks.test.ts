import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { createButler } from "../src/server.ts";
import { RELEASE_MARK_TTL_MS } from "../src/clients.ts";

// `grace=<ms>` at the door of `GET /events`: a severed connection that declared grace gets its
// seat PARKED (still on the roster) for that window instead of dropped, and a returning claim on
// a parked seat is admitted and told which cursor anchored its drain.
//
// Harness mirrors roster.test.ts exactly (per-test `startWith` + `t.after(cleanup)`, and an
// `openEventsCapturing` that drains the stream in the BACKGROUND). Blocking on `reader.read()`
// instead hangs the runner: the seat is registered by the handler, not by the first frame
// arriving.

let docDir: string;
let server: Server;
// Origin PLUS the document's name: every route lives under it (see name-prefix.test.ts).
let base: string;

const BASE_JSON = '{"markOps":[],"runs":[],"v":1}';

// shelf.ts's rule, derived rather than spelled out: the last segment, `.zettel` stripped.
const nameOf = (dir: string): string => basename(dir, ".zettel");

// A minimal mention envelope, shaped exactly the way `mentionedSeats` (packages/marginalia/src/
// mentions.ts) reads it: a run with `kind: "inline-object"`, `objectType: "mention"`, and a
// non-empty `props.seat`. A `meta.mentions` array -- the shape one would naturally reach for --
// mentions nobody.
const MENTION_TXN = JSON.stringify({
  tv: 0,
  agent: "cc/b",
  seq: 1,
  ops: [{ insert: { content: [{ kind: "inline-object", objectType: "mention", props: { seat: "cc/a" } }] } }],
});

const listen = (srv: Server): Promise<number> =>
  new Promise((res) => srv.listen(0, () => res((srv.address() as AddressInfo).port)));

const startWith = async (opts?: Parameters<typeof createButler>[1]): Promise<void> => {
  docDir = mkdtempSync(join(tmpdir(), "parks-"));
  writeFileSync(join(docDir, "base.json"), BASE_JSON);
  mkdirSync(join(docDir, "txns"), { recursive: true });
  server = createButler(docDir, opts);
  base = `http://127.0.0.1:${await listen(server)}/${nameOf(docDir)}`;
};

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 60));
const delay = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const rosterAgents = async (): Promise<string[]> =>
  ((await (await fetch(`${base}/roster`)).json()) as { agent: string }[]).map((s) => s.agent);

const cleanup = () => {
  server?.close();
  if (docDir && existsSync(docDir)) rmSync(docDir, { recursive: true, force: true });
};

// Drains the SSE body in the background and keeps every non-comment frame verbatim, so a test
// can both grep the raw wire text (gate 4a's mention frame) and decode the `hello` frame's
// fields (grace/anchor/resumedFrom).
const openEventsCapturing = async (params: Record<string, string>): Promise<{
  close: () => void;
  frames: string[];
  hello: () => Record<string, unknown> | null;
}> => {
  const url = `${base}/events?${new URLSearchParams(params)}`;
  const ctrl = new AbortController();
  const res = await fetch(url, { signal: ctrl.signal });
  const frames: string[] = [];
  const reader = res.body!.getReader();
  void (async () => {
    const dec = new TextDecoder();
    let buf = "";
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        buf += dec.decode(value, { stream: true });
        for (const frame of buf.split("\n\n").slice(0, -1)) {
          if (frame.trim() === "" || frame.startsWith(":")) continue; // heartbeats/comments
          frames.push(frame);
        }
        buf = buf.slice(buf.lastIndexOf("\n\n") + 2);
      }
    } catch { /* aborted */ }
  })();
  const hello = (): Record<string, unknown> | null => {
    for (const f of frames) {
      const m = /^event: hello\ndata: (.*)$/m.exec(f);
      if (m) return JSON.parse(m[1]!) as Record<string, unknown>;
    }
    return null;
  };
  return { close: () => ctrl.abort(), frames, hello };
};

test("gate 1: the roster never blinks while a park stands", async (t) => {
  t.after(cleanup);
  await startWith();
  const c = await openEventsCapturing({ as: "cc/a", doc: docDir, grace: "50000" });
  await settle();
  c.close();
  await settle();
  const roster = await (await fetch(`${base}/roster`)).json();
  assert.deepEqual(roster.map((s: { agent: string }) => s.agent), ["cc/a"], "parked seat is still in the roster");
});

test("gate 1b: after the window, the seat is gone", async (t) => {
  t.after(cleanup);
  await startWith();
  const c = await openEventsCapturing({ as: "cc/a", doc: docDir, grace: "40" });
  await settle();
  c.close();
  // Observe INSIDE the window too, not only after it: an empty post-window roster is also what a
  // no-park server produces, so a test that checks only the end state cannot tell "parked, then
  // expired" from "never parked" -- it passes even with `grace: "40"` deleted entirely. Poll at
  // ~20ms (well inside the 40ms window, but past the async tick that turns the closed socket into
  // a `parks` entry) so this is the only assertion that actually exercises parking.
  await delay(20);
  assert.deepEqual(await rosterAgents(), ["cc/a"], "still parked mid-window");
  await delay(120);
  assert.deepEqual(await rosterAgents(), [], "gone once the window lapses");
});

test("gate 2: a claim on a parked seat is admitted, not 423'd, and `since` survives", async (t) => {
  t.after(cleanup);
  await startWith();
  const first = await openEventsCapturing({ as: "cc/a", doc: docDir, grace: "50000" });
  await settle();
  const age = (await (await fetch(`${base}/roster`)).json())[0].since;
  first.close();
  await settle();
  const back = await openEventsCapturing({ as: "cc/a", doc: docDir, grace: "50000" });
  try {
    await settle();
    assert.equal(back.hello()?.anchor, "butler", "no client token, so the butler's guess anchors");
    assert.equal((await (await fetch(`${base}/roster`)).json())[0].since, age, "the holder's age survives");
  } finally {
    // `finally`, not a trailing call: an assertion that throws must still close this connection,
    // or `t.after(cleanup)`'s `server.close()` blocks forever waiting for a socket that is never
    // going to end on its own -- exactly what turned this gate's RED into a 2-minute HANG while
    // proving these gates fail for the predicted reason. (`t.after` hooks run in REGISTRATION
    // order in this Node, so a hook added here would run AFTER `cleanup`, too late to help.)
    back.close();
  }
});

test("gate 6: without grace, a closed connection drops the seat immediately", async (t) => {
  t.after(cleanup);
  await startWith();
  const c = await openEventsCapturing({ as: "cc/a", doc: docDir });
  await settle();
  c.close();
  await settle();
  assert.deepEqual(await (await fetch(`${base}/roster`)).json(), []);
});

test("gate 8: grace above the ceiling is granted the ceiling, and hello says so", async (t) => {
  t.after(cleanup);
  await startWith();
  const c = await openEventsCapturing({ as: "cc/a", doc: docDir, grace: "86400000" });
  try {
    await settle();
    assert.equal(c.hello()?.grace, 300_000);
  } finally {
    c.close(); // see gate 2's comment: must run even when the assertion throws
  }
});

test("resident attention lease above the ceiling is granted the ceiling, and hello says so", async (t) => {
  t.after(cleanup);
  await startWith();
  const c = await openEventsCapturing({ as: "cc/a", doc: docDir, lease: "86400000" });
  try {
    await settle();
    assert.equal(c.hello()?.lease, 300_000);
  } finally {
    c.close();
  }
});

test("gate 4a: the client's word outranks the butler's guess", async (t) => {
  t.after(cleanup);
  await startWith();
  const c = await openEventsCapturing({ as: "cc/a", doc: docDir, grace: "50000" });
  await settle();
  const epoch = c.hello()!.epoch as string;
  writeFileSync(join(docDir, "txns", "cc-b.1.json"), MENTION_TXN); // publishes txn + mention events
  await settle();
  c.close();
  await settle();
  // Deliberately BELOW the butler's watermark: if the park's guess wins, the drain is empty.
  const back = await openEventsCapturing({ as: "cc/a", doc: docDir, since: "0", epoch });
  try {
    await settle();
    assert.equal(back.hello()?.anchor, "client");
    assert.ok(back.frames.some((f) => f.includes('"event":"mention"')), "drained from the client's seq");
  } finally {
    back.close(); // see gate 2's comment: must run even when the assertion throws
  }
});

test("gate 3: the park's watermark is read at CLOSE, not at request time", async (t) => {
  t.after(cleanup);
  await startWith();
  const c = await openEventsCapturing({ as: "cc/a", doc: docDir, grace: "50000" });
  await settle();
  // Published and DELIVERED while `c` is still live: `c` hears both the txn and the mention
  // frame over the open connection before it closes, so at close time the seat has already
  // heard through seq 2. Using the request-time `headSeq` snapshot (0, taken before either event
  // existed) instead of a close-time thunk would understate the watermark and hand the returning
  // connection a `resumedFrom` low enough to redeliver what it already got.
  writeFileSync(join(docDir, "txns", "cc-b.1.json"), MENTION_TXN);
  await settle();
  c.close();
  await settle();
  const back = await openEventsCapturing({ as: "cc/a", doc: docDir });
  try {
    await settle();
    assert.equal(back.hello()?.anchor, "butler");
    assert.equal(back.hello()?.resumedFrom, 2, "watermark taken at close (after both events), not at request (before either)");
    const replayed = back.frames.filter((f) => f.startsWith("event: txn") || f.startsWith("event: mention"));
    assert.deepEqual(replayed, [], "already heard live through seq 2; the drain must not redeliver it");
  } finally {
    back.close();
  }
});

test("gate 5a: release before close — the seat is gone at once, despite grace", async (t) => {
  t.after(cleanup);
  await startWith();
  const c = await openEventsCapturing({ as: "cc/a", doc: docDir, grace: "50000" });
  await settle();
  await fetch(`${base}/seat/release`, { method: "POST", body: JSON.stringify({ seat: "cc/a" }) });
  c.close();
  await settle();
  assert.deepEqual(await (await fetch(`${base}/roster`)).json(), []);
});

test("gate 5b: release after close expires the standing park", async (t) => {
  t.after(cleanup);
  await startWith();
  const c = await openEventsCapturing({ as: "cc/a", doc: docDir, grace: "50000" });
  await settle();
  c.close();
  await settle();
  assert.equal((await (await fetch(`${base}/roster`)).json()).length, 1, "parked first");
  await fetch(`${base}/seat/release`, { method: "POST", body: JSON.stringify({ seat: "cc/a" }) });
  await settle();
  assert.deepEqual(await (await fetch(`${base}/roster`)).json(), []);
});

test("gate 5c: a release does not disarm a LATER severance of the same connection", async (t) => {
  t.after(cleanup);
  await startWith();
  const c = await openEventsCapturing({ as: "cc/a", doc: docDir, grace: "50000" });
  await settle();
  await fetch(`${base}/seat/release`, { method: "POST", body: JSON.stringify({ seat: "cc/a" }) });
  await delay(RELEASE_MARK_TTL_MS + 50);   // the mark has expired; the connection is still up
  c.close();
  await settle();
  assert.equal((await (await fetch(`${base}/roster`)).json()).length, 1, "a stale mark must not convert a severance into a release");
});

test("gate 7: a park is a reason to exist; expiry lets the butler go", async (t) => {
  t.after(cleanup);
  docDir = mkdtempSync(join(tmpdir(), "parks-idle-"));
  writeFileSync(join(docDir, "base.json"), BASE_JSON);
  mkdirSync(join(docDir, "txns"), { recursive: true });
  let exited = 0;
  server = createButler(docDir, { idleExit: { afterMs: 60, onExit: () => { exited++; } } });
  base = `http://127.0.0.1:${await listen(server)}/${nameOf(docDir)}`;

  const c = await openEventsCapturing({ as: "cc/a", doc: docDir, grace: "400" });
  await settle();
  c.close();
  await delay(200);                       // well past the idle window, inside the park
  assert.equal(exited, 0, "a parked seat must hold the butler open");
  await delay(400);                       // park expires, then the countdown runs
  assert.equal(exited, 1, "once the park is gone there is no reason left");
});

test("gate 9: a park's watermark below the retained floor is dropped, not substituted", async (t) => {
  t.after(cleanup);
  // A tiny retention limit makes "the log outgrew the park's watermark" cheap to construct: park
  // at watermark 0, then publish past the limit so the floor advances well beyond it.
  await startWith({ eventRetentionLimit: 5 });
  const c = await openEventsCapturing({ as: "cc/a", doc: docDir, grace: "50000" });
  await settle(); // parked at watermark 0 -- nothing has been published yet
  c.close();
  await settle();
  // A bulk import while the seat is away: 8 mention envelopes, 2 events each (txn + mention) =
  // 16 events, published while nobody is connected to receive them live.
  for (let i = 1; i <= 8; i++) {
    writeFileSync(join(docDir, "txns", `cc-b.${i}.json`), MENTION_TXN);
  }
  await delay(150);
  // The DROP ITSELF must be observable (final review, MINOR 5): the hello this produces is shaped
  // exactly like an ordinary cold start, so without the butler saying so nothing anywhere records
  // that a drain was refused. Captured rather than eyeballed -- an unasserted log line rots.
  const realError = console.error;
  const logged: string[] = [];
  console.error = (...args: unknown[]) => { logged.push(args.map(String).join(" ")); };
  const back = await openEventsCapturing({ as: "cc/a", doc: docDir });
  try {
    await settle();
    const hello = back.hello();
    assert.equal(hello?.anchor, undefined, "the watermark (0) is behind the retention floor -- absence, not a guess");
    assert.equal(hello?.resumedFrom, undefined);
    const replayed = back.frames.filter((f) => f.startsWith("event: txn") || f.startsWith("event: mention"));
    assert.deepEqual(replayed, [], "no anchor means no drain -- starting from the floor would silently skip events 1-10");
    const dropped = logged.filter((l) => l.includes("dropped the park anchor"));
    assert.equal(dropped.length, 1, `the drop must be logged exactly once; saw ${JSON.stringify(logged)}`);
    assert.match(dropped[0]!, /cc\/a/, "the line must name the seat that lost its anchor");
    assert.match(dropped[0]!, /watermark 0\b/, "the line must name the watermark that was dropped");
    assert.match(dropped[0]!, /floor 11\b/, "the line must name the floor it fell below");
  } finally {
    console.error = realError;
    back.close();
  }
});

test("gate 9b: grace is not promised to a connection that holds no seat", async (t) => {
  t.after(cleanup);
  await startWith();
  // THE SEATLESS CONNECTION IS NOW THE ANONYMOUS ONE. This gate used to build its seatless case as
  // `as=` with a mismatched `doc=`, which `sameDoc` rejected; the document is chosen by the
  // `/<name>/` prefix now, so that construction cannot be written and the case it stood for would
  // have been deleted along with it. The claim is unchanged and still the MINOR 9 finding of the
  // final whole-branch review: a connection that holds no seat can never have anything parked for
  // it, so echoing a granted `grace` back to it is a promise the butler cannot keep.
  const c = await openEventsCapturing({ grace: "50000" });
  try {
    await settle();
    assert.equal(c.hello()?.grace, undefined, "no seat claimed, so no grace granted and none echoed");
    assert.deepEqual(await rosterAgents(), [], "and the connection is not in the roster at all");
  } finally {
    c.close();
  }
  await settle();
  assert.deepEqual(await rosterAgents(), [], "nothing parked once it closes, exactly as the absent grace said");
});

test("an attention lease is not promised to a connection that holds no seat", async (t) => {
  t.after(cleanup);
  await startWith();
  // SEATLESS IS NOW ANONYMOUS, the same translation gate 9b took. This built its no-seat case as
  // `as=` with no `doc=`, which `sameDoc` rejected; the document is chosen by the `/<name>/`
  // prefix now, so `as=` alone DOES claim a seat and that construction can no longer express
  // "holds no seat". The claim is untouched: a connection with no seat can have nothing parked
  // for it, so a granted lease echoed back to it is a promise that cannot be kept.
  const c = await openEventsCapturing({ lease: "50000" });
  try {
    await settle();
    assert.equal(c.hello()?.lease, undefined, "no seat claimed, so no lease granted and none echoed");
  } finally {
    c.close();
  }
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { createButler } from "../src/server.ts";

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
let base: string;

const BASE_JSON = '{"markOps":[],"runs":[],"v":1}';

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

const startWith = async (): Promise<void> => {
  docDir = mkdtempSync(join(tmpdir(), "parks-"));
  writeFileSync(join(docDir, "base.json"), BASE_JSON);
  mkdirSync(join(docDir, "txns"), { recursive: true });
  server = createButler(docDir);
  base = `http://127.0.0.1:${await listen(server)}`;
};

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 60));
const delay = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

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
  await delay(120);
  assert.deepEqual(await (await fetch(`${base}/roster`)).json(), []);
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

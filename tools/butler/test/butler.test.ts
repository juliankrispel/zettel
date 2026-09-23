import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { Server } from "node:http";
import { recordDir, serveOne } from "./one-record.ts";
import { createHash } from "node:crypto";

// Integration tests against real tmp directories. The butler is a dumb relay: it moves
// opaque JSON files and never interprets their content — every assertion here treats the
// document bodies as bytes that must survive round-trips verbatim.

let docDir: string;
let server: Server;
// EVERY ROUTE LIVES UNDER THE DOCUMENT'S NAME, so `base` is the origin PLUS that name -- the
// prefix every route in this file hangs off. See name-prefix.test.ts for the naming rule itself.
let base: string;

// A minimal-but-valid ADR-015 v1 body used purely as opaque payload here.
const BASE_JSON = '{"markOps":[],"runs":[],"v":1}';
const txnBytes = (n: number) => `{"markOps":[],"ops":[${n}]}`;
const mentionBytes = (agent: string, seat: string): string =>
  JSON.stringify({
    agent,
    markOps: [],
    ops: [
      {
        insert: {
          content: [
            { kind: "inline-object", objectType: "mention", props: { seat }, id: { agent, counter: 1 } },
          ],
        },
      },
    ],
  });

const threadReplyBytes = (agent: string, threadAgent: string, threadCounter: number, seat?: string): string =>
  JSON.stringify({
    agent,
    markOps: [],
    ops: [{
      path: [{ islandId: { agent: threadAgent, counter: threadCounter }, slotId: "body" }],
      insert: {
        content: seat === undefined
          ? [{ kind: "text", startId: { agent, counter: 1 }, text: "following reply" }]
          : [{ kind: "inline-object", objectType: "mention", props: { seat }, id: { agent, counter: 1 } }],
      },
    }],
  });

beforeEach(() => {
  docDir = recordDir();
});

const startWith = async (
  files: Record<string, string>,
  writeBase = true,
  opts?: Parameters<typeof serveOne>[1],
): Promise<void> => {
  if (writeBase) writeFileSync(join(docDir, "base.json"), BASE_JSON);
  const txns = join(docDir, "txns");
  mkdirSync(txns, { recursive: true });
  for (const [name, content] of Object.entries(files)) writeFileSync(join(txns, name), content);
  ({ server, base } = await serveOne(docDir, opts));
};

// Read SSE frames from a live connection. Returns a handle that accumulates `presence`
// payloads and can be closed — the butler drops a seat when the request closes.
const openEvents = async (
  as?: string,
  since?: number,
  doc: string | null | undefined = as === undefined ? undefined : docDir,
): Promise<{
  presence: unknown[][];
  txns: string[];
  mentions: unknown[];
  working: unknown[][];
  selections: unknown[][];
  events: { event: string; seq: number; file: string }[];
  close: () => void;
}> => {
  const params = new URLSearchParams();
  if (as !== undefined) params.set("as", as);
  if (since !== undefined) params.set("since", String(since));
  if (doc !== undefined && doc !== null) params.set("doc", doc);
  const url = `${base}/events${params.size === 0 ? "" : `?${params}`}`;
  const ctrl = new AbortController();
  const res = await fetch(url, { signal: ctrl.signal });
  const presence: unknown[][] = [];
  const txns: string[] = [];
  const mentions: unknown[] = [];
  const working: unknown[][] = [];
  const selections: unknown[][] = [];
  const events: { event: string; seq: number; file: string }[] = [];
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
          const m = /^event: presence\ndata: (.*)$/m.exec(frame);
          if (m) presence.push(JSON.parse(m[1]!) as unknown[]);
          const txn = /^event: txn\ndata: (.*)$/m.exec(frame);
          if (txn) {
            const payload = JSON.parse(txn[1]!) as { event?: unknown; seq?: unknown; file?: unknown };
            if (typeof payload.file === "string") txns.push(payload.file);
            if (typeof payload.event === "string" && typeof payload.seq === "number" && typeof payload.file === "string")
              events.push({ event: payload.event, seq: payload.seq, file: payload.file });
          }
          const mention = /^event: mention\ndata: (.*)$/m.exec(frame);
          if (mention) {
            const payload = JSON.parse(mention[1]!) as { event?: unknown; seq?: unknown; file?: unknown };
            mentions.push(payload);
            if (typeof payload.event === "string" && typeof payload.seq === "number" && typeof payload.file === "string")
              events.push({ event: payload.event, seq: payload.seq, file: payload.file });
          }
          const work = /^event: working\ndata: (.*)$/m.exec(frame);
          if (work) working.push(JSON.parse(work[1]!) as unknown[]);
          const selection = /^event: selection\ndata: (.*)$/m.exec(frame);
          if (selection) selections.push(JSON.parse(selection[1]!) as unknown[]);
        }
        buf = buf.slice(buf.lastIndexOf("\n\n") + 2);
      }
    } catch { /* aborted */ }
  })();
  return { presence, txns, mentions, working, selections, events, close: () => ctrl.abort() };
};

const parsedFrame = (frame: string): { event: string; data: unknown } | null => {
  if (frame.startsWith(":")) return null;
  const event = frame.split("\n").find((l) => l.startsWith("event: "))?.slice("event: ".length).trim();
  const data = frame.split("\n").find((l) => l.startsWith("data: "))?.slice("data: ".length).trim();
  return event && data ? { event, data: JSON.parse(data) as unknown } : null;
};

const readFramesFor = async (
  url: string,
  ms = 120,
): Promise<{ event: string; data: unknown }[]> => {
  const ctrl = new AbortController();
  const res = await fetch(url, { signal: ctrl.signal });
  assert.equal(res.status, 200);
  const frames: { event: string; data: unknown }[] = [];
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let buf = "";
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const parts = buf.split("\n\n");
      buf = parts.pop() ?? "";
      for (const frame of parts) {
        const parsed = parsedFrame(frame);
        if (parsed !== null) frames.push(parsed);
      }
    }
  } catch {
    /* expected when the deadline aborts the stream */
  } finally {
    clearTimeout(timer);
  }
  return frames;
};

const readRawFramesFor = async (
  url: string,
  ms = 120,
): Promise<string[]> => {
  const ctrl = new AbortController();
  const res = await fetch(url, { signal: ctrl.signal });
  assert.equal(res.status, 200);
  const frames: string[] = [];
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let buf = "";
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const parts = buf.split("\n\n");
      buf = parts.pop() ?? "";
      frames.push(...parts);
    }
  } catch {
    /* expected when the deadline aborts the stream */
  } finally {
    clearTimeout(timer);
  }
  return frames;
};

const readFirstFrame = async (url: string): Promise<{ event: string; data: unknown }> => {
  const frames = await readFramesFor(url, 100);
  assert.ok(frames[0], "expected a first SSE event frame");
  return frames[0]!;
};

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 60));
const until = async (ok: () => boolean, ms = 1000): Promise<void> => {
  const deadline = Date.now() + ms;
  for (;;) {
    if (ok()) return;
    if (Date.now() > deadline) throw new Error("timed out waiting for condition");
    await new Promise((r) => setTimeout(r, 20));
  }
};

after(() => {
  server?.close();
});

const cleanup = () => {
  server?.close();
  if (docDir && existsSync(docDir)) rmSync(docDir, { recursive: true, force: true });
};

const listAll = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir) : []);

test("GET /doc returns the base body + txn files ordered by name", async (t) => {
  t.after(cleanup);
  await startWith({ "b.0-0.json": txnBytes(2), "a.0-0.json": txnBytes(1) });
  const res = await fetch(`${base}/doc`);
  assert.equal(res.status, 200);
  const body = (await res.json()) as { base: unknown; txns: { name: string; content: unknown }[] };
  assert.deepEqual(body.base, { markOps: [], runs: [], v: 1 });
  assert.deepEqual(body.txns.map((t) => t.name), ["a.0-0.json", "b.0-0.json"]);
  assert.deepEqual(body.txns.map((t) => t.content), [{ markOps: [], ops: [1] }, { markOps: [], ops: [2] }]);
});

test("GET /doc with no txns directory returns an empty txn list", async (t) => {
  t.after(cleanup);
  writeFileSync(join(docDir, "base.json"), BASE_JSON);
  rmSync(join(docDir, "txns"), { recursive: true, force: true });   // the premise: no txns directory
  ({ server, base } = await serveOne(docDir));
  const res = await fetch(`${base}/doc`);
  assert.equal(res.status, 200);
  const body = (await res.json()) as { txns: unknown[] };
  assert.deepEqual(body.txns, []);
});

test("GET /doc returns 404 when base.json is missing", async (t) => {
  t.after(cleanup);
  await startWith({}, /* writeBase */ false);
  const res = await fetch(`${base}/doc`);
  assert.equal(res.status, 404);
});

test("GET /events sends idle heartbeats so long-lived SSE clients stay present", async (t) => {
  t.after(cleanup);
  await startWith({}, true, { eventHeartbeatMs: 20 });
  const frames = await readRawFramesFor(`${base}/events?as=cc/probe&doc=${encodeURIComponent(docDir)}`, 90);
  assert.ok(frames.some((f) => f === ": heartbeat"), `expected at least one heartbeat frame, got:\n${frames.join("\n---\n")}`);
  assert.ok(
    frames.some((f) => f.startsWith("event: presence")),
    "the heartbeat must supplement the normal presence frames, not replace them",
  );
});

test("POST /txn appends a new file with verbatim bytes", async (t) => {
  t.after(cleanup);
  await startWith({});
  const payload = txnBytes(7);
  const res = await fetch(`${base}/txn?name=julian.0-2.json`, { method: "POST", body: payload });
  assert.equal(res.status, 201);
  const onDisk = readFileSync(join(docDir, "txns", "julian.0-2.json"), "utf8");
  assert.equal(onDisk, payload, "bytes must be written verbatim, never re-serialized");
});

test("POST /txn rejects an overwrite with 409 and leaves the original untouched", async (t) => {
  t.after(cleanup);
  await startWith({ "julian.0-2.json": txnBytes(1) });
  const res = await fetch(`${base}/txn?name=julian.0-2.json`, { method: "POST", body: txnBytes(999) });
  assert.equal(res.status, 409);
  assert.equal(readFileSync(join(docDir, "txns", "julian.0-2.json"), "utf8"), txnBytes(1));
});

test("POST /txn allows an agent-namespaced name with a slash", async (t) => {
  t.after(cleanup);
  await startWith({});
  const res = await fetch(`${base}/txn?name=${encodeURIComponent("advisor/sess-1.0-9.json")}`, {
    method: "POST",
    body: txnBytes(3),
  });
  assert.equal(res.status, 201);
  assert.ok(existsSync(join(docDir, "txns", "advisor", "sess-1.0-9.json")));
});

test("POST /txn rejects malformed and traversal filenames with 400", async (t) => {
  t.after(cleanup);
  await startWith({});
  const bad = [
    "no-counter-range.json",
    "julian.0-2.txt",
    "julian.0-2",
    "../evil.json",
    "julian.0-2.json/../../escape.json",
    "/abs.0-2.json",
    "",
  ];
  for (const name of bad) {
    const res = await fetch(`${base}/txn?name=${encodeURIComponent(name)}`, { method: "POST", body: txnBytes(1) });
    assert.equal(res.status, 400, `expected 400 for ${JSON.stringify(name)}`);
  }
  // and nothing escaped the doc dir
  assert.ok(!existsSync(join(docDir, "..", "evil.json")));
});

test("POST /txn with no name returns 400", async (t) => {
  t.after(cleanup);
  await startWith({});
  const res = await fetch(`${base}/txn`, { method: "POST", body: txnBytes(1) });
  assert.equal(res.status, 400);
});

test("POST /asset stores image bytes under their SHA-256 and deduplicates repeats", async (t) => {
  t.after(cleanup);
  await startWith({});
  const bytes = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from("test-image-bytes"),
  ]);
  const expected = createHash("sha256").update(bytes).digest("hex");
  const upload = () => fetch(`${base}/asset`, {
    method: "POST",
    headers: { "content-type": "image/png" },
    body: bytes,
  });
  const first = await upload();
  assert.equal(first.status, 201);
  assert.deepEqual(await first.json(), { path: `assets/${expected}.png`, mime: "image/png", bytes: bytes.length });
  assert.deepEqual(readFileSync(join(docDir, "assets", `${expected}.png`)), bytes);

  const second = await upload();
  assert.equal(second.status, 201);
  assert.deepEqual(listAll(join(docDir, "assets")), [`${expected}.png`]);
});

test("POST /asset refuses unsupported content types without writing a file", async (t) => {
  t.after(cleanup);
  await startWith({});
  const response = await fetch(`${base}/asset`, {
    method: "POST",
    headers: { "content-type": "image/svg+xml" },
    body: "<svg/>",
  });
  assert.equal(response.status, 415);
  assert.deepEqual(listAll(join(docDir, "assets")), []);
});

test("POST /asset refuses bytes that do not match the declared image type", async (t) => {
  t.after(cleanup);
  await startWith({});
  const response = await fetch(`${base}/asset`, {
    method: "POST",
    headers: { "content-type": "image/png" },
    body: "this is not a png",
  });
  assert.equal(response.status, 415);
  assert.deepEqual(listAll(join(docDir, "assets")), []);
});

test("GET /txns returns a file that sorts earlier but arrived later", async (t) => {
  t.after(cleanup);
  // THE REASON `since` IS GONE. `julian.10-12.json` sorts BEFORE `julian.5-7.json` -- names are
  // seat plus counter range, compared as text -- and it arrived after it. A filename high-water
  // mark drops it silently, and the record opens missing edits with no error anywhere (row 171).
  await startWith({ "julian.5-7.json": txnBytes(1), "julian.10-12.json": txnBytes(2) });
  const res = await fetch(`${base}/txns`);
  assert.equal(res.status, 200);
  const body = (await res.json()) as { txns: { name: string }[] };
  assert.deepEqual(body.txns.map((t) => t.name).sort(), ["julian.10-12.json", "julian.5-7.json"]);
});

test("GET /txns?since= is refused by name, and the refusal names the remedy", async (t) => {
  t.after(cleanup);
  await startWith({ "a.0-0.json": txnBytes(1) });
  const res = await fetch(`${base}/txns?since=a.0-0.json`);
  assert.equal(res.status, 400);
  const text = await res.text();
  assert.match(text, /explicit set/);
  assert.match(text, /\/events\?since=/);
});

test("GET /txns with no since returns all files", async (t) => {
  t.after(cleanup);
  await startWith({ "a.0-0.json": txnBytes(1), "b.0-0.json": txnBytes(2) });
  const res = await fetch(`${base}/txns`);
  const body = (await res.json()) as { txns: { name: string }[] };
  assert.deepEqual(body.txns.map((t) => t.name), ["a.0-0.json", "b.0-0.json"]);
});

test("GET /events emits an SSE message when a new txn file appears", async (t) => {
  t.after(cleanup);
  await startWith({});
  const controller = new AbortController();
  const got: string[] = [];
  const done = (async () => {
    const res = await fetch(`${base}/events`, { signal: controller.signal });
    assert.equal(res.headers.get("content-type"), "text/event-stream");
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const frames = buf.split("\n\n");
      buf = frames.pop() ?? "";
      for (const f of frames) {
        const line = f.split("\n").find((l) => l.startsWith("data:"));
        if (line) {
          const payload = JSON.parse(line.slice("data:".length).trim()) as { file?: unknown };
          if (typeof payload.file === "string") got.push(payload.file);
        }
      }
      if (got.includes("julian.0-2.json")) return;
    }
  })();
  // Give the watcher a moment to attach, then append a file through the API.
  await new Promise((r) => setTimeout(r, 100));
  await fetch(`${base}/txn?name=julian.0-2.json`, { method: "POST", body: txnBytes(1) });
  await Promise.race([done, new Promise((_, rej) => setTimeout(() => rej(new Error("SSE timeout")), 3000))]);
  controller.abort();
  assert.ok(got.includes("julian.0-2.json"), `expected the new txn name in ${JSON.stringify(got)}`);
});

test("every /events connection opens with a hello frame carrying epoch and head seq", async (t) => {
  t.after(cleanup);
  await startWith({});

  const first = await readFirstFrame(`${base}/events?as=julian`);
  const second = await readFirstFrame(`${base}/events?as=cc%2Fprobe`);

  assert.equal(first.event, "hello");
  assert.equal(second.event, "hello");
  const a = first.data as { event?: unknown; epoch?: unknown; seq?: unknown };
  const b = second.data as { event?: unknown; epoch?: unknown; seq?: unknown };
  assert.equal(a.event, "hello");
  assert.equal(b.event, "hello");
  assert.equal(typeof a.epoch, "string");
  assert.equal(a.epoch, b.epoch, "all connections to one butler process share an epoch");
  assert.equal(a.seq, 0);
  assert.equal(b.seq, 0);
});

test("GET /events ignores a since cursor from a foreign epoch", async (t) => {
  t.after(cleanup);
  await startWith({}, true, { eventWatch: false, eventSweepMs: 20 });
  const post = await fetch(`${base}/txn?name=julian.0-0.json`, {
    method: "POST",
    body: mentionBytes("julian", "cc/probe"),
  });
  assert.equal(post.status, 201);

  const frames = await readFramesFor(`${base}/events?as=cc%2Fprobe&since=0&epoch=not-this-instance`, 150);

  assert.equal(frames[0]?.event, "hello");
  assert.deepEqual(
    frames.filter((f) => f.event === "txn" || f.event === "mention"),
    [],
    "a foreign epoch cursor must not replay this process's retained event log",
  );
});

test("GET /events reconciles txn files missed by fs.watch", async (t) => {
  t.after(cleanup);
  await startWith({}, true, { eventWatch: false, eventSweepMs: 20 });
  const events = await openEvents();
  writeFileSync(join(docDir, "txns", "julian.0-2.json"), txnBytes(1));
  await until(() => events.txns.includes("julian.0-2.json"));
  events.close();
});

test("GET /events?since drains missed txn and mention frames by event sequence", async (t) => {
  t.after(cleanup);
  await startWith({}, true, { eventWatch: false, eventSweepMs: 20 });
  const first = await openEvents("julian");
  await fetch(`${base}/txn?name=julian.0-2.json`, { method: "POST", body: txnBytes(1) });
  await until(() => first.txns.includes("julian.0-2.json"));
  first.close();

  const cursor = 1;
  await fetch(`${base}/txn?name=julian.3-4.json`, { method: "POST", body: mentionBytes("julian", "cc/probe") });
  const catchup = await openEvents("julian", cursor);
  await until(() => catchup.txns.includes("julian.3-4.json") && catchup.mentions.length === 1);
  assert.deepEqual(
    catchup.events.map((e) => `${e.seq}:${e.event}:${e.file}`),
    ["2:txn:julian.3-4.json", "3:mention:julian.3-4.json"],
    "since=<seq> drains only events above the cursor, exactly once and in seq order",
  );
  const mention = catchup.mentions[0] as {
    seq: number;
    file: string;
    to: string;
    mintingSeat: string;
    pointer: {
      kind: "txns";
      seat: string;
      dir: string;
      wakes: { file: string; from: string }[];
      manners: string;
      mandate: string;
      stopCondition: string;
    };
  };
  assert.equal(mention.file, "julian.3-4.json");
  assert.equal(mention.to, "cc/probe");
  assert.equal(mention.mintingSeat, "julian");
  assert.ok(mention.seq > cursor, "the reconnect cursor advances over txn and mention events");
  assert.equal(mention.pointer.kind, "txns");
  assert.equal(mention.pointer.seat, "cc/probe");
  assert.equal(mention.pointer.dir, docDir);
  assert.deepEqual(mention.pointer.wakes, [{ file: "julian.3-4.json", from: "julian" }]);
  assert.match(mention.pointer.manners, /reconcile every thread involving this seat/i);
  assert.match(mention.pointer.manners, /do not survey unrelated threads/i);
  assert.match(mention.pointer.mandate, /zettel read/);
  assert.match(mention.pointer.mandate, /--unanswered/);
  assert.match(mention.pointer.stopCondition, /zettel .* settle/);
  assert.match(mention.pointer.stopCondition, /assigned work/i);
  assert.doesNotMatch(mention.pointer.stopCondition, /Post one reply, then stop/);
  catchup.close();
});

test("sealed event routing derives mentions from the host view while disk stays opaque", async (t) => {
  t.after(cleanup);
  await startWith({}, true, { readView: (dir) => ({
    baseJson: BASE_JSON,
    txns: readdirSync(join(dir, "txns")).map((name) => ({ name, json: mentionBytes("julian", "cc/probe") })),
  }) });
  const watcher = await openEvents("cc/probe");
  t.after(watcher.close);
  const response = await fetch(`${base}/txn?name=julian.0-1.json`, {
    method: "POST", body: '{"agent":"julian","enc":"opaque"}',
  });
  assert.equal(response.status, 201);
  await until(() => watcher.mentions.length === 1);
  assert.equal((watcher.mentions[0] as { to: string }).to, "cc/probe");
  assert.doesNotMatch(readFileSync(join(docDir, "txns/julian.0-1.json"), "utf8"), /mention|cc\/probe/);
});

test("a mention subscribes its seated agent to every later reply in that thread", async (t) => {
  t.after(cleanup);
  await startWith({});
  const watcher = await openEvents("cc/probe");

  const mentioned = await fetch(`${base}/txn?name=julian.0-1.json`, {
    method: "POST",
    body: threadReplyBytes("julian", "julian", 99, "cc/probe"),
  });
  assert.equal(mentioned.status, 201);
  await until(() => watcher.mentions.some((m) => (m as { file?: unknown; to?: unknown }).file === "julian.0-1.json"));

  const followUp = await fetch(`${base}/txn?name=julian.2-3.json`, {
    method: "POST",
    body: threadReplyBytes("julian", "julian", 99),
  });
  assert.equal(followUp.status, 201);
  await until(() => watcher.mentions.some((m) => (m as { file?: unknown; to?: unknown }).file === "julian.2-3.json"));

  const followUpWake = watcher.mentions.find((m) => (m as { file?: unknown }).file === "julian.2-3.json") as { to?: unknown };
  assert.equal(followUpWake.to, "cc/probe");
  watcher.close();
});

test("GET /events?since drains retained stale cursor frames once, then continues live without a seam duplicate", async (t) => {
  t.after(cleanup);
  await startWith({}, true, { eventWatch: false, eventSweepMs: 20 });
  await fetch(`${base}/txn?name=julian.0-0.json`, { method: "POST", body: txnBytes(1) });

  // since=0 is stale but still inside the process-retained log. The contract is full drain from
  // retained history, not a silent gap.
  const stream = await openEvents("julian", 0);
  await until(() => stream.events.length === 1);
  await fetch(`${base}/txn?name=julian.1-1.json`, { method: "POST", body: mentionBytes("julian", "cc/probe") });
  await until(() => stream.events.length === 3);
  await settle();

  assert.deepEqual(
    stream.events.map((e) => `${e.seq}:${e.event}:${e.file}`),
    [
      "1:txn:julian.0-0.json",
      "2:txn:julian.1-1.json",
      "3:mention:julian.1-1.json",
    ],
    "catch-up and live frames must be seq-ordered exactly once, with no duplicate at the seam",
  );
  stream.close();
});

test("GET /events?since at the retained floor drains the bounded event tail", async (t) => {
  t.after(cleanup);
  await startWith({}, true, { eventWatch: false, eventSweepMs: 20, eventRetentionLimit: 2 });
  await fetch(`${base}/txn?name=julian.0-0.json`, { method: "POST", body: txnBytes(1) });
  await fetch(`${base}/txn?name=julian.1-1.json`, { method: "POST", body: txnBytes(2) });
  await fetch(`${base}/txn?name=julian.2-2.json`, { method: "POST", body: txnBytes(3) });

  const stream = await openEvents("julian", 1);
  await until(() => stream.events.length === 2);

  assert.deepEqual(
    stream.events.map((e) => `${e.seq}:${e.event}:${e.file}`),
    ["2:txn:julian.1-1.json", "3:txn:julian.2-2.json"],
    "a cursor at retainedFloor drains every retained frame without replaying dropped history",
  );
  stream.close();
});

test("GET /events?since older than the retained floor refuses loudly", async (t) => {
  t.after(cleanup);
  await startWith({}, true, { eventWatch: false, eventSweepMs: 20, eventRetentionLimit: 2 });
  await fetch(`${base}/txn?name=julian.0-0.json`, { method: "POST", body: txnBytes(1) });
  await fetch(`${base}/txn?name=julian.1-1.json`, { method: "POST", body: txnBytes(2) });
  await fetch(`${base}/txn?name=julian.2-2.json`, { method: "POST", body: txnBytes(3) });

  const res = await fetch(`${base}/events?as=julian&since=0`);
  assert.equal(res.status, 409);
  assert.match(res.headers.get("content-type") ?? "", /application\/json/);
  const body = (await res.json()) as { error?: string; retainedFloor?: number; since?: number };
  assert.equal(body.since, 0);
  assert.equal(body.retainedFloor, 1);
  assert.match(body.error ?? "", /older than retained event floor/);
  assert.match(body.error ?? "", /reconnect without since/);
});

test("unknown routes return 404", async (t) => {
  t.after(cleanup);
  await startWith({});
  assert.equal((await fetch(`${base}/nope`)).status, 404);
});

// The OPTIONS-preflight half of this test died with createButler: the 204 was its own top-router
// special case, and no browser ever issues the preflight — the one cross-origin consumer (the
// collab-proto playground, itself since retired by row 74) sent CORS-simple requests only.
// The response headers come from createRecord and survive. Ledger:
// docs/superpowers/audits/2026-08-22-butler-lifecycle-gate-ledger.md.
test("responses carry permissive CORS", async (t) => {
  t.after(cleanup);
  await startWith({});
  const doc = await fetch(`${base}/doc`);
  assert.equal(doc.headers.get("access-control-allow-origin"), "*");
});

test("presence: a named connection appears in the roster", async () => {
  await startWith({});
  const a = await openEvents("julian");
  await settle();
  const latest = a.presence.at(-1) as { agent: string }[];
  assert.deepEqual(latest.map((s) => s.agent), ["julian"]);
  a.close();
  cleanup();
});

test("presence: a second seat is broadcast to the first", async () => {
  await startWith({});
  const a = await openEvents("julian");
  await settle();
  const b = await openEvents("cc/confident-pasteur");
  await settle();
  const latest = a.presence.at(-1) as { agent: string }[];
  assert.deepEqual(latest.map((s) => s.agent).sort(), ["cc/confident-pasteur", "julian"]);
  a.close(); b.close();
  cleanup();
});

test("presence: closing a connection drops its seat", async () => {
  await startWith({});
  const a = await openEvents("julian");
  const b = await openEvents("cc/x");
  await settle();
  b.close();
  await settle();
  const latest = a.presence.at(-1) as { agent: string }[];
  assert.deepEqual(latest.map((s) => s.agent), ["julian"]);
  a.close();
  cleanup();
});

test("presence: a live seat cannot be claimed by a second connection", async () => {
  await startWith({});
  const watcher = await openEvents("julian");
  await settle();
  const res = await fetch(`${base}/events?as=julian&doc=${encodeURIComponent(docDir)}`);
  assert.equal(res.status, 423);
  assert.equal((await res.json() as { error: string }).error, 'seat "julian" is already claimed by a live connection');
  const seats = watcher.presence.at(-1) as { agent: string }[];
  assert.deepEqual(seats.map((s) => s.agent), ["julian"]);
  watcher.close();
  cleanup();
});

test("presence: a seat can be claimed again after its connection closes", async () => {
  await startWith({});
  const first = await openEvents("julian");
  await settle();
  first.close();
  await settle();
  const second = await openEvents("julian");
  await settle();
  const seen = second.presence.at(-1) as { agent: string }[];
  assert.deepEqual(seen.map((s) => s.agent), ["julian"]);
  second.close();
  cleanup();
});

test("presence: an anonymous connection gets the roster but contributes nothing", async () => {
  await startWith({});
  const named = await openEvents("julian");
  await settle();
  const anon = await openEvents();
  await settle();
  const seen = anon.presence.at(-1) as { agent: string }[];
  assert.deepEqual(seen.map((s) => s.agent), ["julian"], "snapshot on connect, no self-entry");
  named.close(); anon.close();
  cleanup();
});

test("presence: no file is written to the doc directory on any presence path", async () => {
  await startWith({});
  const before = readFileSync(join(docDir, "base.json"), "utf8");
  const a = await openEvents("julian");
  const b = await openEvents("cc/x");
  await settle();
  b.close();
  await settle();
  a.close();
  assert.deepEqual(listAll(join(docDir, "txns")), [], "presence never appends a txn");
  assert.equal(readFileSync(join(docDir, "base.json"), "utf8"), before, "base.json untouched");
  cleanup();
});

test("working claims are ephemeral SSE state and can be cleared", async () => {
  await startWith({});
  const events = await openEvents("julian");
  await settle();
  assert.deepEqual(events.working.at(-1), [], "new connections get an empty working snapshot");

  const claim = await fetch(`${base}/working`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ seat: "cc/codex", thread: "1234.anVsaWFu", file: "julian.1-2.json" }),
  });
  assert.equal(claim.status, 200);
  await until(() => events.working.some((w) => w.length === 1));
  const latest = events.working.at(-1) as { seat: string; thread: string; file: string; since: number }[];
  assert.deepEqual(
    latest.map(({ seat, thread, file }) => ({ seat, thread, file })),
    [{ seat: "cc/codex", thread: "1234.anVsaWFu", file: "julian.1-2.json" }],
  );
  assert.equal(typeof latest[0]!.since, "number");

  const clear = await fetch(`${base}/working/clear`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ seat: "cc/codex", file: "julian.1-2.json" }),
  });
  assert.equal(clear.status, 200);
  await until(() => (events.working.at(-1) as unknown[]).length === 0);
  assert.deepEqual(listAll(join(docDir, "txns")), [], "working status never appends a txn");
  events.close();
  cleanup();
});

// The frame carries NAMES (position id + bias), never offsets -- see
// `tools/newsprint/web/selection-presence.ts` for why offsets on this wire were two field bugs
// rather than one. The butler's job is to hold the latest frame per seat and hand it back
// UNINTERPRETED: it has no document, so it could not resolve an anchor even if it wanted to, and
// that is the point rather than a limitation.
const anchor = (counter: number, bias: "before" | "after") => ({ ref: { agent: "julian", counter }, bias });

test("selection claims are ephemeral SSE state and clear on request or disconnect", async () => {
  await startWith({});
  const events = await openEvents("julian");
  await settle();
  assert.deepEqual(events.selections.at(-1), [], "new connections get an empty selection snapshot");

  const claim = await fetch(`${base}/selection`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ seat: "julian", from: anchor(2, "before"), to: anchor(5, "after") }),
  });
  assert.equal(claim.status, 200);
  await until(() => events.selections.some((s) => s.length === 1));
  const latest = events.selections.at(-1) as { seat: string; from: unknown; to: unknown; since: number }[];
  assert.deepEqual(
    latest.map(({ seat, from, to }) => ({ seat, from, to })),
    [{ seat: "julian", from: anchor(2, "before"), to: anchor(5, "after") }],
    "the anchors are relayed exactly as posted -- no normalization, no reordering, no interpretation",
  );
  assert.equal(typeof latest[0]!.since, "number");

  // An offset-shaped frame is REFUSED rather than coerced. Repairing it would mean guessing which
  // document version its integers referred to, which is the guess that produced the ghost.
  const legacy = await fetch(`${base}/selection`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ seat: "julian", from: 2, to: 5 }),
  });
  assert.equal(legacy.status, 400, "an offset frame is not a selection claim any more");

  const clear = await fetch(`${base}/selection/clear`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ seat: "julian" }),
  });
  assert.equal(clear.status, 200);
  await until(() => (events.selections.at(-1) as unknown[]).length === 0);

  const claimAgain = await fetch(`${base}/selection`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ seat: "julian", from: anchor(3, "before"), to: anchor(3, "before") }),
  });
  assert.equal(claimAgain.status, 200);
  await until(() => events.selections.some((s) => (s as unknown[]).length === 1));
  events.close();
  await settle();
  const observer = await openEvents();
  await settle();
  assert.deepEqual(observer.selections.at(-1), [], "closing a claimed seat clears its cursor/selection");
  assert.deepEqual(listAll(join(docDir, "txns")), [], "selection status never appends a txn");
  observer.close();
  cleanup();
});

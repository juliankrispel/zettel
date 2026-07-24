import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { createButler } from "../src/server.ts";

// Integration tests against real tmp directories. The butler is a dumb relay: it moves
// opaque JSON files and never interprets their content — every assertion here treats the
// document bodies as bytes that must survive round-trips verbatim.

let docDir: string;
let server: Server;
let base: string;

const listen = (srv: Server): Promise<number> =>
  new Promise((res) => srv.listen(0, () => res((srv.address() as AddressInfo).port)));

// A minimal-but-valid ADR-015 v1 body used purely as opaque payload here.
const BASE_JSON = '{"markOps":[],"runs":[],"v":1}';
const txnBytes = (n: number) => `{"markOps":[],"ops":[${n}]}`;

beforeEach(() => {
  docDir = mkdtempSync(join(tmpdir(), "butler-"));
});

const startWith = async (files: Record<string, string>, writeBase = true): Promise<void> => {
  if (writeBase) writeFileSync(join(docDir, "base.json"), BASE_JSON);
  const txns = join(docDir, "txns");
  mkdirSync(txns, { recursive: true });
  for (const [name, content] of Object.entries(files)) writeFileSync(join(txns, name), content);
  server = createButler(docDir);
  const port = await listen(server);
  base = `http://127.0.0.1:${port}`;
};

after(() => {
  server?.close();
});

const cleanup = () => {
  server?.close();
  if (docDir && existsSync(docDir)) rmSync(docDir, { recursive: true, force: true });
};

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
  server = createButler(docDir);
  base = `http://127.0.0.1:${await listen(server)}`;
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

test("GET /txns?since filters to lexicographically-newer files", async (t) => {
  t.after(cleanup);
  await startWith({ "a.0-0.json": txnBytes(1), "b.0-0.json": txnBytes(2), "c.0-0.json": txnBytes(3) });
  const res = await fetch(`${base}/txns?since=a.0-0.json`);
  assert.equal(res.status, 200);
  const body = (await res.json()) as { txns: { name: string }[] };
  assert.deepEqual(body.txns.map((t) => t.name), ["b.0-0.json", "c.0-0.json"]);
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
        if (line) got.push(line.slice("data:".length).trim());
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

test("unknown routes return 404", async (t) => {
  t.after(cleanup);
  await startWith({});
  assert.equal((await fetch(`${base}/nope`)).status, 404);
});

test("responses carry permissive CORS and OPTIONS preflight returns 204", async (t) => {
  t.after(cleanup);
  await startWith({});
  const doc = await fetch(`${base}/doc`);
  assert.equal(doc.headers.get("access-control-allow-origin"), "*");
  const pre = await fetch(`${base}/txn?name=julian.0-0.json`, { method: "OPTIONS" });
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get("access-control-allow-methods"), "GET, POST, OPTIONS");
});

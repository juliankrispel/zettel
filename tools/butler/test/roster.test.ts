import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { createButler } from "../src/server.ts";

// `GET /roster` is the dispatch table `zettel watch` routes on (spec Part B): a ONE-SHOT read of
// the same in-memory roster the `presence` SSE frames carry. The watcher must stay
// connectionless -- holding /events open purely to learn who is connected would reintroduce the
// reconnect concern the directory-watch transport exists to delete.
//
// Harness mirrors butler.test.ts exactly (per-test `startWith` + `t.after(cleanup)`, and an
// `openEvents` that drains the stream in the BACKGROUND). Blocking on `reader.read()` instead
// hangs the runner: the seat is registered by the handler, not by the first frame arriving.

let docDir: string;
let server: Server;
// Origin PLUS the document's name: every route lives under it (see name-prefix.test.ts).
let base: string;

const BASE_JSON = '{"markOps":[],"runs":[],"v":1}';

// shelf.ts's rule, derived rather than spelled out: the last segment, `.zettel` stripped.
const nameOf = (dir: string): string => basename(dir, ".zettel");

const listen = (srv: Server): Promise<number> =>
  new Promise((res) => srv.listen(0, () => res((srv.address() as AddressInfo).port)));

const startWith = async (): Promise<void> => {
  docDir = mkdtempSync(join(tmpdir(), "roster-"));
  writeFileSync(join(docDir, "base.json"), BASE_JSON);
  mkdirSync(join(docDir, "txns"), { recursive: true });
  server = createButler(docDir);
  base = `http://127.0.0.1:${await listen(server)}/${nameOf(docDir)}`;
};

const openEvents = async (as?: string, doc: string | null | undefined = as === undefined ? undefined : docDir): Promise<{ close: () => void }> => {
  const params = new URLSearchParams();
  if (as !== undefined) params.set("as", as);
  if (doc !== undefined && doc !== null) params.set("doc", doc);
  const url = `${base}/events${params.size === 0 ? "" : `?${params}`}`;
  const ctrl = new AbortController();
  const res = await fetch(url, { signal: ctrl.signal });
  const reader = res.body!.getReader();
  void (async () => {
    try {
      for (;;) {
        const { done } = await reader.read();
        if (done) return;
      }
    } catch { /* aborted */ }
  })();
  return { close: () => ctrl.abort() };
};

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 60));

const cleanup = () => {
  server?.close();
  if (docDir && existsSync(docDir)) rmSync(docDir, { recursive: true, force: true });
};

const roster = async (): Promise<{ agent: string; since: number }[]> =>
  (await (await fetch(`${base}/roster`)).json()) as { agent: string; since: number }[];

test("GET /roster is empty when nobody is connected", async (t) => {
  t.after(cleanup);
  await startWith();
  const res = await fetch(`${base}/roster`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type")?.includes("application/json"), true);
  assert.deepEqual(await res.json(), []);
});

test("GET /roster names a connected seat", async (t) => {
  t.after(cleanup);
  await startWith();
  const conn = await openEvents("cc/probe");
  await settle();
  assert.deepEqual((await roster()).map((s) => s.agent), ["cc/probe"]);
  conn.close();
});

// TRANSLATED, NOT DELETED. This gate used to prove that a `?doc=` naming another record claimed
// no seat here -- the only way, when one process served one record, to catch a client aimed
// somewhere else. The document is now chosen by the `/<name>/` prefix, so a connection cannot
// reach this record while meaning another one and that construction is unwritable.
//
// The property did not go away; it moved. Its cross-document half is
// `many-documents.test.ts` :: "a roster names only the seats connected to that document", where
// two records are served by one process and each roster names only its own. What remains HERE is
// the half that is still about one record: a connection that names no seat is in no roster.
test("GET /roster lists only connections that named a seat", async (t) => {
  t.after(cleanup);
  await startWith();
  const anonymous = await openEvents(undefined);
  const named = await openEvents("cc/current-record");
  try {
    await settle();
    assert.deepEqual((await roster()).map((s) => s.agent), ["cc/current-record"]);
  } finally {
    anonymous.close();
    named.close();
  }
});

// The property `zettel watch` leans on: an absent seat means nobody is holding it, so the
// watcher may spawn. If a closed connection lingered in the roster, watch would stand down
// forever waiting for a session that had gone.
test("a seat leaves the roster when its connection closes", async (t) => {
  t.after(cleanup);
  await startWith();
  const conn = await openEvents("cc/probe");
  await settle();
  assert.equal((await roster()).length, 1);

  conn.close();
  for (let i = 0; i < 50; i++) {
    if ((await roster()).length === 0) return;
    await settle();
  }
  assert.fail("seat was still in the roster long after the connection closed");
});

test("GET /roster carries the same seats as the presence frames, both connections included", async (t) => {
  t.after(cleanup);
  await startWith();
  const a = await openEvents("julian");
  const b = await openEvents("cc/probe");
  await settle();
  assert.deepEqual((await roster()).map((s) => s.agent).sort(), ["cc/probe", "julian"]);
  a.close();
  b.close();
});

// § 5 fence, asserted rather than assumed -- the form row 14 used for presence.
test("GET /roster writes no record byte", async (t) => {
  t.after(cleanup);
  await startWith();
  const txns = join(docDir, "txns");
  const before = readdirSync(txns).length;
  await fetch(`${base}/roster`);
  assert.equal(readdirSync(txns).length, before);
});

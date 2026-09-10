import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createRecord, type ServedRecord } from "../src/server.ts";
import { idleWatch } from "../src/idle.ts";

// `ServedRecord.seatsHere()` is the in-process presence read Task 4's shelf state line consumes.
// It is NOT the same claim `GET /roster` makes (that route also reads `rosterSeats(book)`, but
// through the HTTP surface, over a book this test cannot reach). This exercises the accessor
// itself, directly on the object `createRecord` returns, so a future refactor that detaches
// `seatsHere` from `book` -- leaving `/roster` correct and `seatsHere` stale -- cannot pass
// silently.
//
// `createRecord` is driven directly (not through `serveRoots`) precisely so the test can hold the
// `ServedRecord` instance and call `seatsHere()` on it; `serveRoots` keeps its `records` map
// private. A bare `http.Server` re-dispatches to `record.handle` the same way `serveRoots` does,
// which is enough surface to open a real SSE connection and seat a client.

const recordDir = (): string => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "seats-here-")));
  const dir = join(root, "rec.zettel");
  mkdirSync(join(dir, "txns"), { recursive: true });
  writeFileSync(join(dir, "base.json"), '{"markOps":[],"runs":[],"v":1}');
  return dir;
};

let docDir: string;
let server: Server;
let record: ServedRecord;
let base: string;

const start = async (): Promise<void> => {
  docDir = recordDir();
  record = createRecord(docDir, { epoch: "test-epoch", idle: idleWatch(undefined), eventWatch: false });
  server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (!record.handle(req, res, url.pathname, url)) {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  base = `http://127.0.0.1:${port}`;
};

const cleanup = () => {
  // `record.close()` is normally `serveRoots`'s job (its own `server.on("close", ...)` calls it
  // for every record it made) -- driving `createRecord` directly here means this test owns that
  // call too. Skipping it leaves the sweep interval (`setInterval`, unconditional even with
  // `eventWatch: false`) running forever, which keeps the event loop alive and the runner hangs
  // after the last "ok" line with no summary ever printed.
  record?.close();
  server?.closeAllConnections?.();
  server?.close();
  if (docDir && existsSync(docDir)) rmSync(docDir, { recursive: true, force: true });
};

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 60));

// A background-draining SSE connection, same shape as one-record.ts's `openEvents`: registration
// happens the moment the handler runs, not on the first frame arriving, so a blocking read here
// would hang the runner rather than let the seat show up.
const openEvents = async (as: string, shared = false): Promise<{ close: () => void }> => {
  const ctrl = new AbortController();
  const res = await fetch(`${base}/events?as=${encodeURIComponent(as)}${shared ? "&shared=1" : ""}`, { signal: ctrl.signal });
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

test("a record nobody has connected to reports an empty roster, not an error", async (t) => {
  t.after(cleanup);
  await start();
  assert.deepEqual(record.seatsHere(), []);
});

test("seatsHere names a seat the moment its connection is registered", async (t) => {
  t.after(cleanup);
  await start();
  const conn = await openEvents("cc/probe");
  await settle();
  assert.deepEqual(record.seatsHere(), ["cc/probe"]);
  conn.close();
});

test("seatsHere reflects two live seats, and drops one when its connection closes", async (t) => {
  t.after(cleanup);
  await start();
  const a = await openEvents("julian");
  const b = await openEvents("cc/probe");
  await settle();
  assert.deepEqual([...record.seatsHere()].sort(), ["cc/probe", "julian"]);

  a.close();
  for (let i = 0; i < 50; i++) {
    if (!record.seatsHere().includes("julian")) break;
    await settle();
  }
  assert.deepEqual(record.seatsHere(), ["cc/probe"]);
  b.close();
});


test("seatsHere lists a shared seat once until its last tab closes", async (t) => {
  t.after(cleanup);
  await start();
  const first = await openEvents("julian", true);
  const second = await openEvents("julian", true);
  try {
    assert.deepEqual(record.seatsHere(), ["julian"]);
    first.close();
    await settle();
    assert.deepEqual(record.seatsHere(), ["julian"]);
    second.close();
    for (let i = 0; i < 50 && record.seatsHere().length > 0; i++) await settle();
    assert.deepEqual(record.seatsHere(), []);
  } finally { first.close(); second.close(); }
});

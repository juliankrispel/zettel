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

const startWith = async (opts?: Parameters<typeof createButler>[1]): Promise<void> => {
  docDir = mkdtempSync(join(tmpdir(), "roster-"));
  writeFileSync(join(docDir, "base.json"), BASE_JSON);
  mkdirSync(join(docDir, "txns"), { recursive: true });
  server = createButler(docDir, opts);
  base = `http://127.0.0.1:${await listen(server)}/${nameOf(docDir)}`;
};

const openEvents = async (
  as?: string,
  doc: string | null | undefined = as === undefined ? undefined : docDir,
  leaseMs?: number,
  wakeOnAgents = false,
): Promise<{ close: () => void; alive: () => boolean; status: number }> => {
  const params = new URLSearchParams();
  if (as !== undefined) params.set("as", as);
  if (doc !== undefined && doc !== null) params.set("doc", doc);
  if (leaseMs !== undefined) params.set("lease", String(leaseMs));
  if (wakeOnAgents) params.set("wakeAgents", "1");
  const url = `${base}/events${params.size === 0 ? "" : `?${params}`}`;
  const ctrl = new AbortController();
  const res = await fetch(url, { signal: ctrl.signal });
  const reader = res.body!.getReader();
  let alive = true;
  void (async () => {
    try {
      for (;;) {
        const { done } = await reader.read();
        if (done) { alive = false; return; }
      }
    } catch { alive = false; /* aborted */ }
  })();
  return { close: () => ctrl.abort(), alive: () => alive, status: res.status };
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

test("a delivered wake expires an unattended resident lease instead of leaving false-green presence", async (t) => {
  t.after(cleanup);
  await startWith({ eventWatch: false, eventSweepMs: 10 });
  const unattended = await openEvents("agent/unattended", docDir, 100);
  try {
    await new Promise((resolve) => setTimeout(resolve, 160));
    assert.equal(unattended.alive(), true, "an idle doorbell has nothing outstanding and stays ready");
    assert.deepEqual((await roster()).map((s) => s.agent), ["agent/unattended"]);

    writeFileSync(join(docDir, "txns", "julian.1.json"), JSON.stringify({
      tv: 0,
      agent: "julian",
      seq: 1,
      ops: [{ insert: { content: [{ kind: "inline-object", objectType: "mention", props: { seat: "agent/unattended" } }] } }],
    }));
    for (let i = 0; i < 30 && unattended.alive(); i++) await new Promise((resolve) => setTimeout(resolve, 20));

    assert.equal(unattended.alive(), false, "the unacknowledged wake ends the lying resident stream");
    assert.deepEqual(await roster(), [], "no acknowledgement means the socket no longer claims attention");

    const replacement = await openEvents("agent/unattended");
    try {
      assert.equal(replacement.status, 200, "an expired claim must not 423 a session that will actually answer");
    } finally {
      replacement.close();
    }
  } finally {
    unattended.close();
  }
});

test("acknowledging the delivered wake keeps the resident seat live until another wake goes unread", async (t) => {
  t.after(cleanup);
  await startWith({ eventWatch: false, eventSweepMs: 10 });
  const attended = await openEvents("agent/attended", docDir, 140);
  try {
    writeFileSync(join(docDir, "txns", "julian.1.json"), JSON.stringify({
      tv: 0,
      agent: "julian",
      seq: 1,
      ops: [{ insert: { content: [{ kind: "inline-object", objectType: "mention", props: { seat: "agent/attended" } }] } }],
    }));
    let acknowledged = false;
    for (let i = 0; i < 30; i++) {
      const res = await fetch(`${base}/seat/ack`, {
        method: "POST",
        body: JSON.stringify({ seat: "agent/attended", file: "julian.1.json" }),
      });
      const reply = await res.json() as { result?: string };
      if (res.ok && reply.result === "acknowledged") { acknowledged = true; break; }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(acknowledged, true, "the wake reached the acknowledgement door");
    await new Promise((resolve) => setTimeout(resolve, 220));
    assert.equal(attended.alive(), true, "an acknowledged wake leaves the resident watcher ready");
    assert.deepEqual((await roster()).map((s) => s.agent), ["agent/attended"]);

    writeFileSync(join(docDir, "txns", "julian.2.json"), JSON.stringify({
      tv: 0,
      agent: "julian",
      seq: 2,
      ops: [{ insert: { content: [{ kind: "inline-object", objectType: "mention", props: { seat: "agent/attended" } }] } }],
    }));
    for (let i = 0; i < 30 && attended.alive(); i++) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(attended.alive(), false, "the next unacknowledged wake still expires the lease");
    assert.deepEqual(await roster(), []);
  } finally {
    attended.close();
  }
});

test("an older acknowledgement cannot hide a newer unread wake", async (t) => {
  t.after(cleanup);
  await startWith({ eventWatch: false, eventSweepMs: 10 });
  const resident = await openEvents("agent/burst", docDir, 180);
  try {
    for (const seq of [1, 2]) {
      writeFileSync(join(docDir, "txns", `julian.${seq}.json`), JSON.stringify({
        tv: 0,
        agent: "julian",
        seq,
        ops: [{ insert: { content: [{ kind: "inline-object", objectType: "mention", props: { seat: "agent/burst" } }] } }],
      }));
    }
    await new Promise((resolve) => setTimeout(resolve, 80));
    const staleAck = await fetch(`${base}/seat/ack`, {
      method: "POST",
      body: JSON.stringify({ seat: "agent/burst", file: "julian.1.json" }),
    });
    assert.equal(staleAck.status, 409, "acknowledging burst item one must not acknowledge item two");
    for (let i = 0; i < 30 && resident.alive(); i++) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(resident.alive(), false);
    assert.deepEqual(await roster(), []);
  } finally {
    resident.close();
  }
});

test("acknowledgement does not depend on the wake remaining in the bounded replay log", async (t) => {
  t.after(cleanup);
  await startWith({ eventWatch: false, eventSweepMs: 10, eventRetentionLimit: 1 });
  const resident = await openEvents("agent/busy", docDir, 220);
  try {
    writeFileSync(join(docDir, "txns", "julian.1.json"), JSON.stringify({
      tv: 0,
      agent: "julian",
      seq: 1,
      ops: [{ insert: { content: [{ kind: "inline-object", objectType: "mention", props: { seat: "agent/busy" } }] } }],
    }));
    await new Promise((resolve) => setTimeout(resolve, 60));
    for (let seq = 2; seq <= 5; seq++) {
      writeFileSync(join(docDir, "txns", `julian.${seq}.json`), JSON.stringify({
        tv: 0,
        agent: "julian",
        seq,
        ops: [],
      }));
    }
    await new Promise((resolve) => setTimeout(resolve, 60));
    const ack = await fetch(`${base}/seat/ack`, {
      method: "POST",
      body: JSON.stringify({ seat: "agent/busy", file: "julian.1.json" }),
    });
    assert.equal(ack.status, 200, await ack.text());
    await new Promise((resolve) => setTimeout(resolve, 180));
    assert.equal(resident.alive(), true, "retention churn cannot turn a real answer into false expiry");
  } finally {
    resident.close();
  }
});

test("agent-minted wakes arm a lease only when the resident opted in to agent wakes", async (t) => {
  t.after(cleanup);
  await startWith({ eventWatch: false, eventSweepMs: 10 });
  const defaultPolicy = await openEvents("agent/default", docDir, 100);
  const optedIn = await openEvents("agent/opted-in", docDir, 100, true);
  try {
    mkdirSync(join(docDir, "txns", "agent"), { recursive: true });
    writeFileSync(join(docDir, "txns", "agent/peer.1.json"), JSON.stringify({
      tv: 0,
      agent: "agent/peer",
      seq: 1,
      ops: [{ insert: { content: [
        { kind: "inline-object", objectType: "mention", props: { seat: "agent/default" } },
        { kind: "inline-object", objectType: "mention", props: { seat: "agent/opted-in" } },
      ] } }],
    }));
    for (let i = 0; i < 30 && optedIn.alive(); i++) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(optedIn.alive(), false, "the opt-in policy treats an agent wake as real attention");
    assert.equal(defaultPolicy.alive(), true, "a suppressed wake cannot start a timer the client never sees");
    assert.deepEqual((await roster()).map((seat) => seat.agent), ["agent/default"]);
  } finally {
    defaultPolicy.close();
    optedIn.close();
  }
});

test("connections that did not request a lease keep their existing presence semantics", async (t) => {
  t.after(cleanup);
  await startWith({ eventWatch: false, eventSweepMs: 10 });
  const browser = await openEvents("julian");
  try {
    writeFileSync(join(docDir, "txns", "peer.1.json"), JSON.stringify({
      tv: 0,
      agent: "peer",
      seq: 1,
      ops: [{ insert: { content: [{ kind: "inline-object", objectType: "mention", props: { seat: "julian" } }] } }],
    }));
    await new Promise((resolve) => setTimeout(resolve, 260));
    assert.equal(browser.alive(), true, "browser/unleased presence is not subject to the CLI acknowledgement protocol");
    assert.deepEqual((await roster()).map((s) => s.agent), ["julian"]);
    const ack = await fetch(`${base}/seat/ack`, {
      method: "POST",
      body: JSON.stringify({ seat: "julian", file: "peer.1.json" }),
    });
    assert.equal(ack.status, 200, "one-shot/browser answers have no lease to clear and are not errors");
    assert.equal((await ack.json() as { result: string }).result, "absent");
  } finally {
    browser.close();
  }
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

test("POST /seat/ack writes no record byte", async (t) => {
  t.after(cleanup);
  await startWith();
  const txns = join(docDir, "txns");
  const before = readdirSync(txns).length;
  const ack = await fetch(`${base}/seat/ack`, {
    method: "POST",
    body: JSON.stringify({ seat: "agent/absent", file: "julian.1.json" }),
  });
  assert.equal(ack.status, 200, "an absent lease is already clear");
  assert.equal((await ack.json() as { result: string }).result, "absent");
  assert.equal(readdirSync(txns).length, before, "acknowledgement is ephemeral Butler state");
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { serveRoots } from "../src/serve.ts";

// ONE SERVER, MANY DOCUMENTS.
//
// Every gate here asserts something that is UNCONSTRUCTIBLE while one process serves one record,
// which is why none of them existed before: with a single document there is no second document to
// leak into. That also makes them the whole risk surface of this change — a registry that shares
// one record's state across names fails exactly here and nowhere else.

// REALPATHED, because `shelfFor` is: on macOS mkdtemp hands back /var/... for /private/var/...,
// so a fixture comparing the two strings fails on the shelf being right. Third sighting of this
// exact trap in this codebase — `shelf.test.ts` has the same helper for the same reason.
const bootRoot = (...names: readonly string[]): string => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "many-docs-")));
  for (const name of names) {
    const dir = join(root, `${name}.zettel`);
    mkdirSync(join(dir, "txns"), { recursive: true });
    writeFileSync(join(dir, "base.json"), JSON.stringify({ blocks: [] }));
  }
  return root;
};

const servingFrom = async (
  roots: readonly string[],
  opts: Parameters<typeof serveRoots>[1] = {},
): Promise<{ base: string; stop: () => Promise<void> }> => {
  const server: Server = serveRoots(() => ({ kind: "ok", roots }), opts);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const { port } = server.address() as AddressInfo;
  return {
    base: `http://127.0.0.1:${port}`,
    stop: () => new Promise<void>((r) => server.close(() => r())),
  };
};

const serving = (root: string, opts: Parameters<typeof serveRoots>[1] = {}) =>
  servingFrom([root], opts);

/** Read SSE frames for a bounded window, then hang up. Never waits on a frame that may not come. */
const framesFor = async (url: string, ms = 250): Promise<{ event: string; data: any }[]> => {
  const ctrl = new AbortController();
  const res = await fetch(url, { signal: ctrl.signal });
  assert.equal(res.status, 200, `${url} did not open a stream`);
  const out: { event: string; data: any }[] = [];
  const reader = res.body!.getReader();
  const done = new Promise<void>((resolve) => setTimeout(resolve, ms));
  const pump = (async () => {
    let buf = "";
    for (;;) {
      const { value, done: end } = await reader.read().catch(() => ({ value: undefined, done: true as const }));
      if (end) return;
      buf += new TextDecoder().decode(value);
      for (const chunk of buf.split("\n\n").slice(0, -1)) {
        const event = /^event: (.*)$/m.exec(chunk)?.[1] ?? "";
        const raw = /^data: (.*)$/m.exec(chunk)?.[1];
        if (raw !== undefined) out.push({ event, data: JSON.parse(raw) });
      }
      buf = buf.slice(buf.lastIndexOf("\n\n") + 2);
    }
  })();
  await done;
  ctrl.abort();
  await pump.catch(() => {});
  return out;
};

const postTxn = (base: string, name: string, file: string, body: unknown) =>
  fetch(`${base}/${name}/txn?name=${encodeURIComponent(file)}`, { method: "POST", body: JSON.stringify(body) });

// --------------------------------------------------------------------------- routing

test("one server serves every document under its roots, each at its own name", async () => {
  const { base, stop } = await serving(bootRoot("margin", "roadmap"));
  try {
    assert.equal((await fetch(`${base}/margin/doc`)).status, 200);
    assert.equal((await fetch(`${base}/roadmap/doc`)).status, 200);
  } finally { await stop(); }
});

test("a name that is not on the shelf is refused, and the refusal does not serve a neighbour", async () => {
  const { base, stop } = await serving(bootRoot("margin", "roadmap"));
  try {
    const miss = await fetch(`${base}/nowhere/doc`);
    assert.equal(miss.status, 404);
    const body = (await miss.json()) as { error?: string };
    assert.match(body.error ?? "", /no document named/i, "the refusal must name the miss, not 404 blankly");
  } finally { await stop(); }
});

test("no encoding of a name reaches a document outside the roots", async () => {
  // THE PROPERTY IS CONTAINMENT, not the rejection of dots. `/%2e%2e/margin/doc` is normalised by
  // the URL parser to `/margin/doc` and correctly serves margin — that is what a browser does too,
  // and asserting "must not be 200" would have failed on correct behaviour. What must never happen
  // is REACHING A RECORD THE ROOTS DO NOT CONTAIN, so the gate puts a real, valid record just
  // outside the root and tries to name it.
  const root = bootRoot("inside");
  const outsideHome = realpathSync(mkdtempSync(join(tmpdir(), "outside-")));
  const outside = join(outsideHome, "secret.zettel");
  mkdirSync(join(outside, "txns"), { recursive: true });
  writeFileSync(join(outside, "base.json"), JSON.stringify({ blocks: [] }));

  const { base, stop } = await serving(root);
  try {
    // Prove the fixture: the gate can reach a document when it is meant to, so a later refusal
    // means containment rather than a broken request.
    assert.equal((await fetch(`${base}/inside/doc`)).status, 200, "the fixture reaches a served document");
    for (const attempt of [
      "/secret/doc",
      `/..${encodeURIComponent(`/${outsideHome.split("/").pop()}`)}/secret/doc`,
      "/%2e%2e/secret/doc",
      "/../secret/doc",
    ]) {
      const res = await fetch(`${base}${attempt}`);
      assert.notEqual(res.status, 200, `${attempt} reached a record outside the roots`);
    }
  } finally { await stop(); }
});

test("GET / is the shelf: every document in the roots, worked out from disk", async () => {
  const root = bootRoot("margin", "roadmap");
  const { base, stop } = await serving(root);
  try {
    const shelf = (await (await fetch(`${base}/`)).json()) as { name: string; path: string; root: string }[];
    assert.deepEqual(shelf.map((d) => d.name).sort(), ["margin", "roadmap"]);
    assert.ok(shelf.every((d) => d.path.startsWith(root)), "every path is under the roots it was asked about");
    assert.ok(shelf.every((d) => d.root === root), "every row names the configured root that owns it");
  } finally { await stop(); }
});

test("GET / adds a derived title without dropping old fields or losing unreadable neighbours", async () => {
  const root = bootRoot("titled", "untitled", "unreadable");
  writeFileSync(join(root, "titled.zettel", "base.json"), JSON.stringify({
    markOps: [],
    runs: [
      { attrs: {}, id: { agent: "julian", counter: 0 }, kind: "marker", markerType: "heading" },
      { attrs: {}, kind: "text", startId: { agent: "julian", counter: 1 }, text: "A readable title" },
    ],
    v: 1,
  }));
  writeFileSync(join(root, "unreadable.zettel", "base.json"), "{ not json");
  const { base, stop } = await serving(root);
  try {
    const shelf = (await (await fetch(`${base}/`)).json()) as {
      name: string; title?: string; path: string; root: string; seat: string | null; active: string | null;
    }[];
    assert.equal(shelf.find((doc) => doc.name === "titled")?.title, "A readable title");
    assert.equal(shelf.find((doc) => doc.name === "untitled")?.title, undefined);
    assert.equal(shelf.find((doc) => doc.name === "unreadable")?.title, undefined);
    assert.ok(shelf.every((doc) =>
      "name" in doc && "path" in doc && "root" in doc && "seat" in doc && "active" in doc,
    ));
  } finally { await stop(); }
});

test("GET / carries a body validator, answers an unchanged conditional read with no body, and changes it with the shelf", async () => {
  const root = bootRoot("margin");
  const { base, stop } = await serving(root);
  try {
    const first = await fetch(`${base}/`);
    const etag = first.headers.get("etag");
    assert.ok(etag);
    await first.arrayBuffer();

    const unchanged = await fetch(`${base}/`, { headers: { "if-none-match": etag } });
    assert.equal(unchanged.status, 304);
    assert.equal(await unchanged.text(), "");

    mkdirSync(join(root, "late.zettel", "txns"), { recursive: true });
    writeFileSync(join(root, "late.zettel", "base.json"), JSON.stringify({ blocks: [] }));
    const changed = await fetch(`${base}/`, { headers: { "if-none-match": etag } });
    assert.equal(changed.status, 200);
    assert.notEqual(changed.headers.get("etag"), etag);
  } finally { await stop(); }
});

test("GET / does not answer 304 when a title-changing landing shares the previous mtime", async () => {
  const root = bootRoot("margin");
  const record = join(root, "margin.zettel");
  const baseFile = join(record, "base.json");
  const landedAt = new Date("2026-09-04T12:00:00.000Z");
  writeFileSync(baseFile, JSON.stringify({
    markOps: [],
    runs: [
      { attrs: {}, id: { agent: "julian", counter: 0 }, kind: "marker", markerType: "heading" },
      { attrs: {}, kind: "text", startId: { agent: "julian", counter: 1 }, text: "Old title" },
    ],
    v: 1,
  }));
  utimesSync(baseFile, landedAt, landedAt);
  const { base, stop } = await serving(root);
  try {
    const first = await fetch(`${base}/`);
    const etag = first.headers.get("etag");
    assert.ok(etag);
    assert.equal(((await first.json()) as { title?: string }[])[0]?.title, "Old title");

    const txnFile = join(record, "txns", "julian.10-13.json");
    writeFileSync(txnFile, JSON.stringify({
      agent: "julian",
      meta: { agent: "julian", door: "test", origin: "test", time: 0 },
      ops: [{
        deleteIds: [],
        insert: {
          after: { agent: "julian", counter: 0 },
          content: [{ attrs: {}, kind: "text", startId: { agent: "julian", counter: 10 }, text: "New " }],
        },
        op: "splice",
      }],
      range: "10-13",
      seq: 1,
      tv: 0,
    }));
    utimesSync(txnFile, landedAt, landedAt);

    const changed = await fetch(`${base}/`, { headers: { "if-none-match": etag } });
    assert.equal(changed.status, 200);
    assert.equal(((await changed.json()) as { title?: string }[])[0]?.title, "New Old title");
  } finally { await stop(); }
});

test("GET / preserves configured ownership when the shelf spans more than one root", async () => {
  const notes = bootRoot("margin", "ideas");
  const projects = bootRoot("roadmap");
  const { base, stop } = await servingFrom([notes, projects]);
  try {
    const shelf = (await (await fetch(`${base}/`)).json()) as { name: string; root: string }[];
    const rootsByName = new Map(shelf.map((doc) => [doc.name, doc.root]));
    assert.equal(rootsByName.get("margin"), notes);
    assert.equal(rootsByName.get("ideas"), notes);
    assert.equal(rootsByName.get("roadmap"), projects);
  } finally { await stop(); }
});

test("a document created after the server started appears without a restart", async () => {
  // "It starts on first use and stays. Nothing to restart" is an acceptance criterion, and a shelf
  // read once at boot quietly breaks it. The shelf is cached and re-read ON A MISS, so the first
  // request for a new document is what refreshes it -- hits stay free, and nothing goes stale for
  // longer than one lookup.
  const root = bootRoot("margin");
  const { base, stop } = await serving(root);
  try {
    assert.equal((await fetch(`${base}/latecomer/doc`)).status, 404, "not there yet");
    mkdirSync(join(root, "latecomer.zettel", "txns"), { recursive: true });
    writeFileSync(join(root, "latecomer.zettel", "base.json"), JSON.stringify({ blocks: [] }));
    assert.equal((await fetch(`${base}/latecomer/doc`)).status, 200, "and now it is, with no restart");
    const shelf = (await (await fetch(`${base}/`)).json()) as { name: string }[];
    assert.deepEqual(shelf.map((d) => d.name).sort(), ["latecomer", "margin"]);
  } finally { await stop(); }
});

test("known document routes and cached shelf reads do not re-walk the roots", async () => {
  const root = bootRoot("margin");
  const { base, stop } = await serving(root);
  try {
    mkdirSync(join(root, "latecomer.zettel", "txns"), { recursive: true });
    writeFileSync(join(root, "latecomer.zettel", "base.json"), JSON.stringify({ blocks: [] }));

    assert.equal((await fetch(`${base}/margin/doc`)).status, 200);
    const cached = (await (await fetch(`${base}/?cached=1`)).json()) as { name: string }[];
    assert.deepEqual(cached.map((d) => d.name), ["margin"]);

    assert.equal((await fetch(`${base}/latecomer/doc`)).status, 200, "an unknown document still refreshes the shelf");
  } finally { await stop(); }
});

// --------------------------------------------------------------------------- isolation

test("a seat held in one document does not block the same seat in another", async () => {
  // THE SeatBook MUST BE KEYED BY NAME. One book across the process would 423 a seat that is
  // merely busy elsewhere, and the failure would look like an unrelated flake in the watcher.
  const { base, stop } = await serving(bootRoot("margin", "roadmap"));
  const ctrl = new AbortController();
  try {
    const held = await fetch(`${base}/margin/events?as=cc/one`, { signal: ctrl.signal });
    assert.equal(held.status, 200, "the seat is held in margin");
    const elsewhere = await fetch(`${base}/roadmap/events?as=cc/one`, { signal: ctrl.signal });
    assert.equal(elsewhere.status, 200, "the same seat in another document must be admitted");
    // ...and the refusal still works WITHIN one document, or the gate above proves only that
    // nothing refuses anything.
    const again = await fetch(`${base}/margin/events?as=cc/one`, { signal: ctrl.signal });
    assert.equal(again.status, 423, "a second claim on the SAME document is still refused");
  } finally { ctrl.abort(); await stop(); }
});

test("a roster names only the seats connected to that document", async () => {
  const { base, stop } = await serving(bootRoot("margin", "roadmap"));
  const ctrl = new AbortController();
  try {
    await fetch(`${base}/margin/events?as=cc/only-margin`, { signal: ctrl.signal });
    await new Promise((r) => setTimeout(r, 80));
    const inMargin = (await (await fetch(`${base}/margin/roster`)).json()) as { agent: string }[];
    const inRoadmap = (await (await fetch(`${base}/roadmap/roster`)).json()) as { agent: string }[];
    assert.deepEqual(inMargin.map((s) => s.agent), ["cc/only-margin"]);
    assert.deepEqual(inRoadmap.map((s) => s.agent), [], "the other document's roster must be empty");
  } finally { ctrl.abort(); await stop(); }
});

test("a transaction in one document produces no frame on another's stream", async () => {
  const { base, stop } = await serving(bootRoot("margin", "roadmap"), { eventSweepMs: 20 });
  try {
    const quiet = framesFor(`${base}/roadmap/events`, 400);
    await new Promise((r) => setTimeout(r, 60));
    const wrote = await postTxn(base, "margin", "julian.1-1.json", { tv: 0, seq: 1, ops: [] });
    assert.ok(wrote.ok || wrote.status === 409, `writing to margin: ${wrote.status}`);
    const heard = await quiet;
    // Every stream opens with its OWN snapshot — hello, then presence/working/selection — so the
    // absence being asserted is of the frames a write produces, named explicitly. Filtering
    // "everything except hello" called this document's own opening state a leak.
    const OPENING = new Set(["hello", "presence", "working", "selection"]);
    const leaked = heard.filter((f) => !OPENING.has(f.event));
    assert.deepEqual(leaked, [], "roadmap's stream must hear nothing about margin");
  } finally { await stop(); }
});

// --------------------------------------------------------------------------- epoch and seq

test("the epoch is per PROCESS: one server, one epoch, every document", async () => {
  // The epoch names this process's memory -- the event log and parks die together, at process
  // exit, so every document's cursor is checked against the same fact. Minting one per document
  // would carry no information this does not, and would hide a log rebuilt for one and not another.
  const { base, stop } = await serving(bootRoot("margin", "roadmap"));
  try {
    const [a] = await framesFor(`${base}/margin/events`, 150);
    const [b] = await framesFor(`${base}/roadmap/events`, 150);
    assert.equal(a?.event, "hello");
    assert.equal(b?.event, "hello");
    assert.equal(a?.data.epoch, b?.data.epoch, "one process, one epoch");
    assert.ok(typeof a?.data.epoch === "string" && a.data.epoch.length > 0);
  } finally { await stop(); }
});

test("seq is per DOCUMENT: a busy document does not advance a quiet one's cursor", async () => {
  const { base, stop } = await serving(bootRoot("margin", "roadmap"), { eventSweepMs: 20 });
  try {
    for (let i = 1; i <= 5; i++) await postTxn(base, "margin", `julian.${i}-${i}.json`, { tv: 0, seq: i, ops: [] });
    await new Promise((r) => setTimeout(r, 120));
    const [quiet] = await framesFor(`${base}/roadmap/events`, 150);
    assert.equal(quiet?.event, "hello");
    assert.equal(quiet?.data.seq, 0, "a quiet document's head is its OWN head, not the server's");
  } finally { await stop(); }
});

test("retention is per DOCUMENT: a busy sibling cannot evict a quiet document's tail", async () => {
  // THE GATE THAT DISTINGUISHES THE RULING. Under a single global seq and a single retention
  // window, traffic in `margin` walks `roadmap`'s floor past its reader's cursor and the reader
  // is told to cold-start -- losing a tail it had every right to. Red under a global seq, green
  // under per-document. No test could tell these apart before one process held two documents.
  const { base, stop } = await serving(bootRoot("margin", "roadmap"), { eventSweepMs: 20, eventRetentionLimit: 4 });
  try {
    // roadmap says one thing, and its reader is at seq 0 having heard nothing yet.
    await postTxn(base, "roadmap", "julian.1-1.json", { tv: 0, seq: 1, ops: [] });
    await new Promise((r) => setTimeout(r, 100));
    // margin then floods well past the retention limit.
    for (let i = 1; i <= 12; i++) await postTxn(base, "margin", `julian.${i}-${i}.json`, { tv: 0, seq: i, ops: [] });
    await new Promise((r) => setTimeout(r, 200));
    // roadmap's reader resumes from the beginning. Its own window is nowhere near full.
    const res = await fetch(`${base}/roadmap/events?since=0`);
    assert.equal(res.status, 200, "a quiet document must not be told its cursor is too old because a sibling was busy");
    res.body?.cancel();
  } finally { await stop(); }
});

// --------------------------------------------------------------------------- assets

test("an asset posted to one document lands in THAT document's directory", async () => {
  // POST /<name>/asset is the only asset route butler has -- reading them belongs to the static
  // server, which is a later phase. Containment on the WRITE side is what one server makes newly
  // losable: `servedDocDir` used to be the process's single record, and now it must be chosen by
  // the name in the path.
  const root = bootRoot("margin", "roadmap");
  const { base, stop } = await serving(root);
  // A one-pixel PNG: the handler checks the signature, so bytes that are not really a PNG are
  // refused before anything about routing is exercised.
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  );
  try {
    const wrote = await fetch(`${base}/roadmap/asset`, {
      method: "POST", headers: { "content-type": "image/png" }, body: png,
    });
    // Read the body ONCE. `assert.equal(x, y, await res.text())` evaluates its message eagerly,
    // so the body was consumed before `.json()` ran and the failure was "Body is unusable" —
    // a test-harness error wearing the costume of a product one.
    const body = await wrote.text();
    assert.equal(wrote.status, 201, body);
    const { path: stored } = JSON.parse(body) as { path: string };
    assert.match(stored, /^assets\//, "the receipt names a record-relative path");
    assert.ok(existsSync(join(root, "roadmap.zettel", stored)), "the asset is in roadmap");
    assert.ok(!existsSync(join(root, "margin.zettel", stored)), "and NOT in the other document");
  } finally { await stop(); }
});

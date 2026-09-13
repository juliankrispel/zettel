import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { serveRoots, type RelayHandlers } from "../src/serve.ts";

// ROUTE-LEVEL FAKE, exactly the shape lifecycle.test.ts's fakeCustody is: this file's subject is
// the ROUTES — method dispatch, parameter parsing (especially a `<name>` carrying its own `/`),
// status/body passthrough, and the two "no relay at all" refusals (no handlers injected, and an
// unrecognised relay path). The REAL gate (chain validity, idempotency, collisions, containment)
// is unit-tested against real files in tools/zettel-cli/test/relay.test.ts, which this file's
// zero-dependency law (butler stays `import type` only) forbids importing here.
// `eventsSince`/`subscribe` are the one pair with real STATE behind the fake (the SSE route
// calls both, in order, and the live-push half has to actually notify a real listener) — `land`
// is this fake's own control knob, letting a test push a name into a recordId's history AND
// fire any subscribers, exactly like `relayHandlers`'s own `notify` does after a real landing.
// `missingId` names ONE recordId `eventsSince` answers 404 for — the fake's way of driving "no
// such mailbox" without needing a whole store.
const MISSING_ID = "no-such-mailbox";
const fakeRelay = (): RelayHandlers & { readonly calls: string[]; readonly land: (recordId: string, name: string) => void } => {
  const calls: string[] = [];
  const eventsByRecord = new Map<string, string[]>();
  const subscribersByRecord = new Map<string, Set<(name: string) => void>>();
  const land = (recordId: string, name: string): void => {
    const list = eventsByRecord.get(recordId) ?? [];
    list.push(name);
    eventsByRecord.set(recordId, list);
    for (const onEvent of subscribersByRecord.get(recordId) ?? []) onEvent(name);
  };
  return {
    calls,
    land,
    create: (body) => {
      calls.push(`create ${JSON.stringify(body)}`);
      return { status: 201, body: { recordId: "rid-1" } };
    },
    manifest: (recordId) => {
      calls.push(`manifest ${recordId}`);
      return { status: 200, body: { manifest: [{ name: "a.0.json", hash: "h" }] } };
    },
    base: (recordId) => {
      calls.push(`base ${recordId}`);
      return { status: 200, body: { base: "{}" } };
    },
    txnGet: (recordId, name) => {
      calls.push(`txnGet ${recordId} ${name}`);
      return { status: 200, body: { name, json: "{}" } };
    },
    txnPost: (recordId, body) => {
      calls.push(`txnPost ${recordId} ${JSON.stringify(body)}`);
      return { status: 201, body: { ok: true } };
    },
    joinPost: (recordId, body) => {
      calls.push(`joinPost ${recordId} ${JSON.stringify(body)}`);
      return { status: 201, body: { ok: true } };
    },
    joinList: (recordId) => {
      calls.push(`joinList ${recordId}`);
      return { status: 200, body: { joins: ["claim-1"] } };
    },
    eventsSince: (recordId, cursor) => {
      calls.push(`eventsSince ${recordId} ${cursor}`);
      if (recordId === MISSING_ID) return { status: 404, body: { error: `no such mailbox: ${JSON.stringify(recordId)}` } };
      const events = eventsByRecord.get(recordId) ?? [];
      return { status: 200, body: { cursor: events.length, names: events.slice(cursor) } };
    },
    subscribe: (recordId, onEvent) => {
      calls.push(`subscribe ${recordId}`);
      const set = subscribersByRecord.get(recordId) ?? new Set();
      set.add(onEvent);
      subscribersByRecord.set(recordId, set);
      return () => { set.delete(onEvent); };
    },
  };
};

const record = (dir: string): string => {
  mkdirSync(join(dir, "txns"), { recursive: true });
  writeFileSync(join(dir, "base.json"), JSON.stringify({ blocks: [] }));
  return dir;
};
const tmp = (label: string): string => realpathSync(mkdtempSync(join(tmpdir(), label)));

const serving = async (opts: Parameters<typeof serveRoots>[1] = {}): Promise<{ base: string; stop: () => Promise<void> }> => {
  const root = tmp("relay-route-root-"); record(join(root, "margin.zettel"));
  const server: Server = serveRoots(() => ({ kind: "ok", roots: [root] }), opts);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const { port } = server.address() as AddressInfo;
  return {
    base: `http://127.0.0.1:${port}`,
    stop: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }),
  };
};

const RELAY = "/.well-known/zettel/relay/records";
const post = (base: string, path: string, body: unknown): Promise<Response> =>
  fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

test("no relay injected: every relay route is a 404, not a 503", async () => {
  const { base, stop } = await serving({}); // no `relay`
  try {
    assert.equal((await fetch(`${base}${RELAY}`)).status, 404);
    assert.equal((await post(base, RELAY, { base: "{}", founding: { name: "a.0.json", json: "{}" } })).status, 404);
    assert.equal((await fetch(`${base}${RELAY}/rid/manifest`)).status, 404);
    assert.equal((await fetch(`${base}${RELAY}/rid/base`)).status, 404);
    assert.equal((await fetch(`${base}${RELAY}/rid/txns/a.0.json`)).status, 404);
    assert.equal((await post(base, `${RELAY}/rid/txns`, { name: "a.0.json", json: "{}" })).status, 404);
    assert.equal((await fetch(`${base}${RELAY}/rid/joins`)).status, 404);
    assert.equal((await post(base, `${RELAY}/rid/joins`, { claim: "x" })).status, 404);
    assert.equal((await fetch(`${base}${RELAY}/rid/events`)).status, 404);
  } finally { await stop(); }
});

test("an unrecognised relay path is a 404, handlers injected or not", async () => {
  const relay = fakeRelay();
  const { base, stop } = await serving({ relay });
  try {
    assert.equal((await fetch(`${base}${RELAY}/rid/nonsense`)).status, 404);
    assert.equal((await fetch(`${base}${RELAY}/rid`)).status, 404, "a bare record id, no sub-resource named, matches no route");
    assert.equal(relay.calls.length, 0, "an unrecognised path never reaches a handler");
  } finally { await stop(); }
});

test("POST records creates a mailbox, dispatching create with the parsed body", async () => {
  const relay = fakeRelay();
  const { base, stop } = await serving({ relay });
  try {
    const res = await post(base, RELAY, { base: "{\"blocks\":[]}", founding: { name: "julian.0.json", json: "{\"tv\":1}" } });
    assert.equal(res.status, 201);
    assert.deepEqual(await res.json(), { recordId: "rid-1" });
    assert.deepEqual(relay.calls, [
      'create {"base":"{\\"blocks\\":[]}","founding":{"name":"julian.0.json","json":"{\\"tv\\":1}"}}',
    ]);
    assert.equal((await fetch(`${base}${RELAY}`, { method: "GET" })).status, 405, "GET is not answered at the creation route");
  } finally { await stop(); }
});

test("POST records refuses a malformed body before it reaches the handler", async () => {
  const relay = fakeRelay();
  const { base, stop } = await serving({ relay });
  try {
    assert.equal((await post(base, RELAY, { founding: { name: "a.0.json", json: "{}" } })).status, 400, "no base");
    assert.equal((await post(base, RELAY, { base: "{}" })).status, 400, "no founding");
    assert.equal((await post(base, RELAY, { base: "{}", founding: { name: "a.0.json" } })).status, 400, "founding.json missing");
    assert.equal(relay.calls.length, 0, "a malformed body never reaches create");
  } finally { await stop(); }
});

test("GET manifest and base dispatch with the record id, and refuse the wrong method", async () => {
  const relay = fakeRelay();
  const { base, stop } = await serving({ relay });
  try {
    const manifest = await fetch(`${base}${RELAY}/rid-42/manifest`);
    assert.equal(manifest.status, 200);
    assert.deepEqual(await manifest.json(), { manifest: [{ name: "a.0.json", hash: "h" }] });

    const baseRes = await fetch(`${base}${RELAY}/rid-42/base`);
    assert.equal(baseRes.status, 200);
    assert.deepEqual(await baseRes.json(), { base: "{}" });

    assert.deepEqual(relay.calls, ["manifest rid-42", "base rid-42"]);

    assert.equal((await post(base, `${RELAY}/rid-42/manifest`, {})).status, 405);
    assert.equal((await post(base, `${RELAY}/rid-42/base`, {})).status, 405);
  } finally { await stop(); }
});

test("GET a txn file passes a name carrying its own '/' through whole, unsplit", async () => {
  const relay = fakeRelay();
  const { base, stop } = await serving({ relay });
  try {
    const res = await fetch(`${base}${RELAY}/rid-9/txns/cc%2Fgloss-review.5-9.json`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { name: "cc/gloss-review.5-9.json", json: "{}" });
    assert.deepEqual(relay.calls, ["txnGet rid-9 cc/gloss-review.5-9.json"]);
  } finally { await stop(); }
});

test("POST a txn dispatches txnPost with the record id and parsed {name, json}", async () => {
  const relay = fakeRelay();
  const { base, stop } = await serving({ relay });
  try {
    const res = await post(base, `${RELAY}/rid-7/txns`, { name: "julian.1.json", json: "{\"tv\":1}" });
    assert.equal(res.status, 201);
    assert.deepEqual(await res.json(), { ok: true });
    assert.deepEqual(relay.calls, ['txnPost rid-7 {"name":"julian.1.json","json":"{\\"tv\\":1}"}']);
    assert.equal((await fetch(`${base}${RELAY}/rid-7/txns`)).status, 405, "GET is not answered at the collection route");
  } finally { await stop(); }
});

test("POST a txn refuses a body missing name or json before it reaches the handler", async () => {
  const relay = fakeRelay();
  const { base, stop } = await serving({ relay });
  try {
    assert.equal((await post(base, `${RELAY}/rid/txns`, { json: "{}" })).status, 400);
    assert.equal((await post(base, `${RELAY}/rid/txns`, { name: "a.0.json" })).status, 400);
    assert.equal(relay.calls.length, 0);
  } finally { await stop(); }
});

test("joins: GET lists, POST appends, wrong method refuses", async () => {
  const relay = fakeRelay();
  const { base, stop } = await serving({ relay });
  try {
    const list = await fetch(`${base}${RELAY}/rid-3/joins`);
    assert.equal(list.status, 200);
    assert.deepEqual(await list.json(), { joins: ["claim-1"] });

    const posted = await post(base, `${RELAY}/rid-3/joins`, { claim: "blob" });
    assert.equal(posted.status, 201);
    assert.deepEqual(await posted.json(), { ok: true });

    assert.deepEqual(relay.calls, ["joinList rid-3", 'joinPost rid-3 {"claim":"blob"}']);

    const wrong = await fetch(`${base}${RELAY}/rid-3/joins`, { method: "DELETE" });
    assert.equal(wrong.status, 405);
  } finally { await stop(); }
});

// A streamed SSE body, read chunk-by-chunk (never a bare sleep) until a wanted pattern has
// arrived, or `ms` passes -- `reader.read()` itself blocks on real bytes, so this IS the
// "until"-style wait the fix round asked for, built on the stream's own backpressure rather
// than a polled probe function. ONE reader for the body's whole life (a `ReadableStream` allows
// only one at a time): `waitFor` is called repeatedly against the SAME accumulating buffer, so a
// test can assert the catch-up arrived and then, on the same connection, that a LATER live push
// arrives too.
const sseReader = (body: ReadableStream<Uint8Array>): { waitFor: (pattern: string, ms?: number) => Promise<string> } => {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  return {
    waitFor: async (pattern: string, ms = 5000): Promise<string> => {
      const deadline = Date.now() + ms;
      while (!buf.includes(pattern)) {
        if (Date.now() >= deadline) throw new Error(`timed out waiting for ${JSON.stringify(pattern)} in:\n${buf}`);
        const { value, done } = await reader.read();
        if (done) throw new Error(`stream ended before ${JSON.stringify(pattern)} arrived:\n${buf}`);
        buf += decoder.decode(value, { stream: true });
      }
      return buf;
    },
  };
};

test("events: a 200 from eventsSince opens a real SSE stream — content-type, and an immediate replay of names past the cursor", async () => {
  const relay = fakeRelay();
  relay.land("rid-5", "a.0.json");
  relay.land("rid-5", "b.0.json");
  const { base, stop } = await serving({ relay });
  try {
    const res = await fetch(`${base}${RELAY}/rid-5/events?cursor=1`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "text/event-stream");
    assert.ok(res.body, "an SSE route answers with a streamed body, not a buffered one");

    // cursor=1 means "only what landed after the first" -- b.0.json replays, a.0.json does not.
    const buf = await sseReader(res.body!).waitFor("b.0.json");
    assert.match(buf, /event: txn\ndata: \{"name":"b\.0\.json"\}\n\n/);
    assert.doesNotMatch(buf, /a\.0\.json/, "the catch-up respects the cursor, it is not a full replay");
    assert.deepEqual(relay.calls, ["eventsSince rid-5 1", "subscribe rid-5"], "subscribe follows the catch-up, in the same request");
  } finally { await stop(); }
});

test("events: cursor defaults to 0 when absent", async () => {
  const relay = fakeRelay();
  relay.land("rid-8", "only.0.json");
  const { base, stop } = await serving({ relay });
  try {
    const res = await fetch(`${base}${RELAY}/rid-8/events`);
    assert.equal(res.status, 200);
    await sseReader(res.body!).waitFor("only.0.json");
    assert.deepEqual(relay.calls, ["eventsSince rid-8 0", "subscribe rid-8"]);
  } finally { await stop(); }
});

test("events: a txn landed WHILE the connection is open arrives as a live frame, with no second request", async () => {
  const relay = fakeRelay();
  const { base, stop } = await serving({ relay });
  try {
    const res = await fetch(`${base}${RELAY}/rid-6/events`);
    assert.equal(res.status, 200);
    const stream = sseReader(res.body!);
    // Nothing landed before connecting, so the only thing on the wire so far is the
    // "connected" comment frame -- confirms the stream is open and live before anything new
    // lands, so the frame that follows can only be the LIVE push, not a leftover replay.
    await stream.waitFor(": connected");

    relay.land("rid-6", "live.0.json"); // lands entirely through the fake, no second HTTP call
    const buf = await stream.waitFor("live.0.json");
    assert.match(buf, /event: txn\ndata: \{"name":"live\.0\.json"\}\n\n/);
  } finally { await stop(); }
});

test("events: a non-200 from eventsSince (an unknown mailbox) answers as plain JSON, never opens a stream", async () => {
  const relay = fakeRelay();
  const { base, stop } = await serving({ relay });
  try {
    const res = await fetch(`${base}${RELAY}/${MISSING_ID}/events`);
    assert.equal(res.status, 404);
    assert.notEqual(res.headers.get("content-type"), "text/event-stream");
    assert.deepEqual(await res.json(), { error: `no such mailbox: ${JSON.stringify(MISSING_ID)}` });
    assert.deepEqual(relay.calls, [`eventsSince ${MISSING_ID} 0`], "a refused catch-up never subscribes");
  } finally { await stop(); }
});

test("events: POST is not answered here", async () => {
  const relay = fakeRelay();
  const { base, stop } = await serving({ relay });
  try {
    assert.equal((await post(base, `${RELAY}/rid-5/events`, {})).status, 405);
  } finally { await stop(); }
});

// A RELAY MUST NOT DRESS AS THE READING APP. The first hosted relay served Colophon's front door
// — masthead, "New document", a Create button, an instruction to run `zettel seat --global` — to
// anyone who opened its URL in a browser. Every one of those was inert (no custody, no MCP, no
// shelf), which made it a lie rather than a hole; a public endpoint that makes its own operator
// ask "is that right?" is answering the wrong question.
//
// Keyed on ROOTS, not on the document count, and both arms are asserted: a reading host with no
// records yet is still a reading host and still wants its front door.
const rootless = async (opts: Parameters<typeof serveRoots>[1] = {}): Promise<{ base: string; stop: () => Promise<void> }> => {
  const server: Server = serveRoots(() => ({ kind: "ok", roots: [] }), opts);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const { port } = server.address() as AddressInfo;
  return {
    base: `http://127.0.0.1:${port}`,
    stop: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }),
  };
};

test("a relay with no roots says what it is, and offers nothing to type into", async () => {
  const { base, stop } = await rootless({ relay: fakeRelay() });
  try {
    const page = await fetch(`${base}/`, { headers: { accept: "text/html" } });
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /Colophon relay/u);
    assert.match(html, /mailbox server/u);
    // The three things that made the front door a lie here.
    assert.doesNotMatch(html, /New document/u);
    assert.doesNotMatch(html, /<input/u);
    assert.doesNotMatch(html, /zettel seat/u);

    // And a machine asking the same URL is told the same thing in its own dialect.
    const json = await (await fetch(`${base}/`, { headers: { accept: "application/json" } })).json() as Record<string, unknown>;
    assert.equal(json["relay"], true);
    assert.equal(typeof json["protocol"], "number");
  } finally { await stop(); }
});

test("a READING host with no records still gets its front door", async () => {
  // The arm that stops this fix reaching too far: emptiness is not what makes a server a relay.
  const { base, stop } = await serving();
  try {
    const html = await (await fetch(`${base}/`, { headers: { accept: "text/html" } })).text();
    // The reading app announces itself with its own title and its web-app manifest; a relay has
    // neither. Asserted on what this host actually serves rather than on the empty state, which
    // this fixture does not reach — it has a record.
    assert.match(html, /<title>Colophon<\/title>/u);
    assert.match(html, /manifest\.webmanifest/u);
    assert.doesNotMatch(html, /Colophon relay/u);
  } finally { await stop(); }
});

test("a rootless server WITHOUT a relay is not mistaken for one", async () => {
  const { base, stop } = await rootless();
  try {
    const html = await (await fetch(`${base}/`, { headers: { accept: "text/html" } })).text();
    assert.doesNotMatch(html, /Colophon relay/u);
  } finally { await stop(); }
});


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
const fakeRelay = (): RelayHandlers & { readonly calls: string[] } => {
  const calls: string[] = [];
  return {
    calls,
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
      return { status: 200, body: { cursor: cursor + 1, names: ["a.0.json"] } };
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

test("events: GET dispatches eventsSince with a numeric cursor, defaulting to 0", async () => {
  const relay = fakeRelay();
  const { base, stop } = await serving({ relay });
  try {
    const bare = await fetch(`${base}${RELAY}/rid-5/events`);
    assert.equal(bare.status, 200);
    assert.deepEqual(await bare.json(), { cursor: 1, names: ["a.0.json"] });

    const withCursor = await fetch(`${base}${RELAY}/rid-5/events?cursor=4`);
    assert.equal(withCursor.status, 200);
    assert.deepEqual(await withCursor.json(), { cursor: 5, names: ["a.0.json"] });

    assert.deepEqual(relay.calls, ["eventsSince rid-5 0", "eventsSince rid-5 4"]);

    assert.equal((await post(base, `${RELAY}/rid-5/events`, {})).status, 405);
  } finally { await stop(); }
});

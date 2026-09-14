import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { serveRoots, type ServeOptions } from "../src/serve.ts";

// THE PLUMBING, PROVEN WITH A FAKE (spec §4/§5, §3a/§7). Real signing/verification is a
// `@zettel/collaboration` concern (tools/zettel-cli/src/txn-door.ts, identity-door.ts) which this
// package must not import (butler stays a zero-dependency relay) -- so this file proves only the
// WIRING: an injected `acceptTxn`/`grantAtDoor` is called at the right point with the right
// arguments, its answer decides what happens, and absence is verbatim/503 exactly as documented.
// PLAIN NODE LAW: no `@zettel/*` import anywhere in this file, value or type.

const record = (dir: string): string => {
  mkdirSync(join(dir, "txns"), { recursive: true });
  writeFileSync(join(dir, "base.json"), JSON.stringify({ blocks: [] }));
  return dir;
};
const tmp = (label: string): string => realpathSync(mkdtempSync(join(tmpdir(), label)));
const serving = async (
  rootsNow: () => { kind: "ok"; roots: readonly string[] },
  opts: Parameters<typeof serveRoots>[1] = {},
): Promise<{ base: string; stop: () => Promise<void> }> => {
  const server: Server = serveRoots(rootsNow, opts);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const { port } = server.address() as AddressInfo;
  return {
    base: `http://127.0.0.1:${port}`,
    stop: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }),
  };
};

// --------------------------------------------------------------------------------------------
// POST /txn's acceptTxn hook
// --------------------------------------------------------------------------------------------

/** Uppercases whatever it is handed, unless the body contains "REFUSE" -- deliberately dumb,
 *  so this file's assertions are about PLUMBING (is the hook called, with what, and does its
 *  answer land), never about any real signing rule. */
const fakeAcceptTxn = (calls: { docDir: string; name: string; body: string }[]): ServeOptions["acceptTxn"] =>
  (docDir, name, body) => {
    calls.push({ docDir, name, body });
    if (body.includes("REFUSE")) return { ok: false, refusal: "fake door: this body says REFUSE" };
    return { ok: true, bytes: body.toUpperCase() };
  };

test("acceptTxn, when injected, is called between validation and the write, and its bytes are what lands", async () => {
  const root = tmp("txn-door-accept-");
  const dir = record(join(root, "margin.zettel"));
  const calls: { docDir: string; name: string; body: string }[] = [];
  const { base, stop } = await serving(() => ({ kind: "ok", roots: [root] }), { acceptTxn: fakeAcceptTxn(calls) });
  try {
    const res = await fetch(`${base}/margin/txn?name=julian.0-2.json`, { method: "POST", body: '{"ok":true}' });
    assert.equal(res.status, 201);
    assert.deepEqual(await res.json(), { name: "julian.0-2.json" });
    assert.equal(readFileSync(join(dir, "txns", "julian.0-2.json"), "utf8"), '{"OK":TRUE}');
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0], { docDir: dir, name: "julian.0-2.json", body: '{"ok":true}' });
  } finally { await stop(); }
});

test("acceptTxn's refusal answers 403 with the sentence, and nothing is written", async () => {
  const root = tmp("txn-door-refuse-");
  const dir = record(join(root, "margin.zettel"));
  const { base, stop } = await serving(() => ({ kind: "ok", roots: [root] }), { acceptTxn: fakeAcceptTxn([]) });
  try {
    const res = await fetch(`${base}/margin/txn?name=julian.0-2.json`, { method: "POST", body: '{"REFUSE":1}' });
    assert.equal(res.status, 403);
    assert.deepEqual(await res.json(), { error: "fake door: this body says REFUSE" });
    assert.equal(existsSync(join(dir, "txns", "julian.0-2.json")), false, "a refusal writes nothing");
  } finally { await stop(); }
});

test("acceptTxn absent: the write is verbatim, byte-identical to today, for every existing caller", async () => {
  const root = tmp("txn-door-absent-");
  const dir = record(join(root, "margin.zettel"));
  const { base, stop } = await serving(() => ({ kind: "ok", roots: [root] }), {}); // no acceptTxn at all
  try {
    const payload = '{"markOps":[],"ops":[1]}';
    const res = await fetch(`${base}/margin/txn?name=julian.0-2.json`, { method: "POST", body: payload });
    assert.equal(res.status, 201);
    assert.equal(readFileSync(join(dir, "txns", "julian.0-2.json"), "utf8"), payload, "verbatim -- no door means no change");
  } finally { await stop(); }
});

test("a still-invalid filename is 400 before acceptTxn is ever consulted", async () => {
  const root = tmp("txn-door-badname-");
  record(join(root, "margin.zettel"));
  const calls: { docDir: string; name: string; body: string }[] = [];
  const { base, stop } = await serving(() => ({ kind: "ok", roots: [root] }), { acceptTxn: fakeAcceptTxn(calls) });
  try {
    const res = await fetch(`${base}/margin/txn?name=${encodeURIComponent("not a real name")}`, { method: "POST", body: "{}" });
    assert.equal(res.status, 400);
    assert.equal(calls.length, 0, "a bad name refuses before the door is ever asked");
  } finally { await stop(); }
});

// --------------------------------------------------------------------------------------------
// POST /.well-known/zettel/records/grant
// --------------------------------------------------------------------------------------------

const GRANT = "/.well-known/zettel/records/grant";
const post = (base: string, path: string, body: unknown): Promise<Response> =>
  fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

test("the grant route hands the parsed body straight to the injected door, and its receipt is the response", async () => {
  const root = tmp("grant-route-ok-");
  record(join(root, "margin.zettel"));
  const calls: unknown[] = [];
  const { base, stop } = await serving(() => ({ kind: "ok", roots: [root] }), {
    grantAtDoor: (args) => {
      calls.push(args);
      return { ok: true, receipt: JSON.stringify({ granted: args.grantee, by: args.seat }) };
    },
  });
  try {
    const res = await post(base, GRANT, { record: "margin", seat: "julian", grantee: "nik" });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { granted: "nik", by: "julian" });
    assert.deepEqual(calls, [{ record: "margin", seat: "julian", grantee: "nik" }]);
  } finally { await stop(); }
});

test("the grant route's refusal answers 403 with the sentence, and a well-formed 'key' rides along", async () => {
  const root = tmp("grant-route-refuse-");
  record(join(root, "margin.zettel"));
  const { base, stop } = await serving(() => ({ kind: "ok", roots: [root] }), {
    grantAtDoor: (args) => {
      assert.equal(args.key, "some-pubkey");
      return { ok: false, refusal: "fake door: refused" };
    },
  });
  try {
    const res = await post(base, GRANT, { record: "margin", seat: "julian", grantee: "nik", key: "some-pubkey" });
    assert.equal(res.status, 403);
    assert.deepEqual(await res.json(), { error: "fake door: refused" });
  } finally { await stop(); }
});

test("the grant route validates required fields with 400 before the door is ever consulted", async () => {
  const root = tmp("grant-route-badbody-");
  record(join(root, "margin.zettel"));
  let called = false;
  const { base, stop } = await serving(() => ({ kind: "ok", roots: [root] }), {
    grantAtDoor: () => { called = true; return { ok: true, receipt: "{}" }; },
  });
  try {
    assert.equal((await post(base, GRANT, { seat: "julian", grantee: "nik" })).status, 400, "no record");
    assert.equal((await post(base, GRANT, { record: "margin", grantee: "nik" })).status, 400, "no seat");
    assert.equal((await post(base, GRANT, { record: "margin", seat: "julian" })).status, 400, "no grantee");
    assert.equal((await post(base, GRANT, { record: "margin", seat: "julian", grantee: "nik", key: 7 })).status, 400, "key must be a string");
    assert.equal(
      (await fetch(`${base}${GRANT}`, { method: "POST", headers: { "content-type": "application/json" }, body: "not json" })).status,
      400, "malformed JSON",
    );
    assert.equal(called, false, "a malformed request never reaches the door");
  } finally { await stop(); }
});

test("the grant route is 503-with-a-sentence when no door was injected, and 405 on the wrong method", async () => {
  const root = tmp("grant-route-none-");
  record(join(root, "margin.zettel"));
  const { base, stop } = await serving(() => ({ kind: "ok", roots: [root] }), {});
  try {
    const res = await post(base, GRANT, { record: "margin", seat: "julian", grantee: "nik" });
    assert.equal(res.status, 503);
    const body = await res.json() as { error: string };
    assert.match(body.error, /grant door/);

    assert.equal((await fetch(`${base}${GRANT}`)).status, 405, "granting is a POST");
  } finally { await stop(); }
});

test("the method rule outranks configuration: a GET to the grant route is still 405 with no door injected", async () => {
  const root = tmp("grant-route-405-first-");
  record(join(root, "margin.zettel"));
  const { base, stop } = await serving(() => ({ kind: "ok", roots: [root] }), {});
  try {
    assert.equal((await fetch(`${base}${GRANT}`)).status, 405);
  } finally { await stop(); }
});

test("a name-like record cannot smuggle 'records/grant' as a real document name — the route is unconstructible", async () => {
  const root = tmp("grant-route-unconstructible-");
  record(join(root, "margin.zettel"));
  const { base, stop } = await serving(() => ({ kind: "ok", roots: [root] }), {
    grantAtDoor: () => ({ ok: true, receipt: "{}" }),
  });
  try {
    // Even with no matching document, the route answers as the grant route (503 with no
    // door would be a lie here since one WAS injected -- so success/refusal, never 404).
    const res = await post(base, GRANT, { record: "nonexistent-record-name", seat: "julian", grantee: "nik" });
    assert.notEqual(res.status, 404, "the grant route is matched before any shelf lookup, never treated as a document path");
  } finally { await stop(); }
});

// --------------------------------------------------------------------------------------------
// POST /.well-known/zettel/records/revoke -- the grant route's mirror, for the same page callers
// --------------------------------------------------------------------------------------------

const REVOKE = "/.well-known/zettel/records/revoke";

test("the revoke route hands the parsed body straight to the injected door, and its receipt is the response", async () => {
  const root = tmp("revoke-route-ok-");
  record(join(root, "margin.zettel"));
  const calls: unknown[] = [];
  const { base, stop } = await serving(() => ({ kind: "ok", roots: [root] }), {
    revokeAtDoor: (args) => {
      calls.push(args);
      return { ok: true, receipt: JSON.stringify({ revoked: args.target, by: args.seat }) };
    },
  });
  try {
    const res = await post(base, REVOKE, { record: "margin", seat: "julian", target: "cc/fresh" });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { revoked: "cc/fresh", by: "julian" });
    assert.deepEqual(calls, [{ record: "margin", seat: "julian", target: "cc/fresh" }]);
  } finally { await stop(); }
});

test("the revoke route's refusal answers 403 with the sentence; a malformed body 400s by field; GET 405s; no door 503s", async () => {
  const root = tmp("revoke-route-refuse-");
  record(join(root, "margin.zettel"));
  const { base, stop } = await serving(() => ({ kind: "ok", roots: [root] }), {
    revokeAtDoor: () => ({ ok: false, refusal: "revoke: the record changed before confirmation" }),
  });
  try {
    const refused = await post(base, REVOKE, { record: "margin", seat: "julian", target: "cc/fresh" });
    assert.equal(refused.status, 403);
    assert.deepEqual(await refused.json(), { error: "revoke: the record changed before confirmation" });
    const noTarget = await post(base, REVOKE, { record: "margin", seat: "julian" });
    assert.equal(noTarget.status, 400);
    assert.match(((await noTarget.json()) as { error: string }).error, /names the seat being revoked/);
    const got = await fetch(`${base}${REVOKE}`);
    assert.equal(got.status, 405);
  } finally { await stop(); }
  const { base: bare, stop: stopBare } = await serving(() => ({ kind: "ok", roots: [root] }), {});
  try {
    const res = await post(bare, REVOKE, { record: "margin", seat: "julian", target: "cc/fresh" });
    assert.equal(res.status, 503);
  } finally { await stopBare(); }
});

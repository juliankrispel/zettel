import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { classifyRecord } from "@zettel/collaboration";
import { serveRoots } from "../../butler/src/serve.ts";
import { relayHandlers } from "../src/relay-handlers.ts";
import { cmdServe } from "../src/serve-verb.ts";
import { addRoot } from "../src/roots.ts";
import { birthAsPerson, writeAsPerson, postAsPerson, clientAsPerson } from "./person-doors.ts";
import { readDir } from "../src/doc-io.ts";
import { readStoredSeat } from "../src/seat.ts";
import { parseInvite } from "../src/invite.ts";
import { hasKeyFor, introduceSeat } from "../src/keystore.ts";

test("People → invitation → another host: sealed content, concurrent reopen, real writes and revocation", { timeout: 60000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "colophon-invitations-"));
  const handlers = relayHandlers(join(root, "relay"));
  let refuseClaim = true;
  const relay = serveRoots(() => ({ kind: "ok", roots: [] }), { relay: { ...handlers, joinPost: (id, body) => {
    if (refuseClaim) { refuseClaim = false; return { status: 503, body: { error: "temporary outage" } }; }
    return handlers.joinPost(id, body);
  } } });
  const bodies: string[] = [];
  const logs: string[] = [];
  relay.on("request", req => { if (req.method !== "POST") return; const chunks: Buffer[] = []; req.on("data", c => chunks.push(c)); req.on("end", () => bodies.push(Buffer.concat(chunks).toString())); });
  await new Promise<void>(resolve => relay.listen(0, "127.0.0.1", resolve));
  const relayUrl = `http://127.0.0.1:${(relay.address() as AddressInfo).port}`;
  const host = async (id: string) => {
    const base = join(root, id), configDir = join(base, "config"), heldRoot = join(base, "held"), keysRoot = join(base, "keys");
    const files = join(base, "files"), staticDir = join(base, "static");
    mkdirSync(files, { recursive: true }); mkdirSync(staticDir, { recursive: true });
    writeFileSync(join(staticDir, "index.html"), "<!doctype html><title>Colophon</title>");
    addRoot(files, { configDir });
    writeFileSync(join(configDir, "sharing.json"), JSON.stringify({ relay: relayUrl }));
    const serving = await cmdServe({ configDir, heldRoot, keysRoot, staticDir, stateDir: join(base, "state"), syncRoot: join(base, "sync"), port: 0, noBrowser: true, log: line => logs.push(line), countersignPollMs: 50, onSyncDone: (_dir, report) => { if (report.refused.length) logs.push(JSON.stringify(report)); } });
    return { ...serving, configDir, heldRoot, keysRoot };
  };
  const a = await host("a"), b = await host("b"), c = await host("c");
  const request = async (origin: string, action: string, args: unknown, expected = 200) => {
    const response = await fetch(`${origin}/.well-known/zettel/invitations/${action}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(args) });
    const value = await response.json(); assert.equal(response.status, expected, JSON.stringify(value)); return value;
  };
  try {
    birthAsPerson(a.heldRoot, a.keysRoot, "notes", "julian");
    const dir = join(a.heldRoot, "notes.zettel");
    await writeAsPerson(a.origin, "notes", dir, a.keysRoot, "julian", c => c.append("A private sentence.", "seed", 0));
    const args = { record: "notes", seat: "julian" };
    const foreign = await fetch(`${a.origin}/.well-known/zettel/invitations/invite`, { method: "POST", headers: { "content-type": "application/json", origin: "https://elsewhere.example" }, body: JSON.stringify({ ...args, invitee: "nik" }) });
    assert.equal(foreign.status, 403);
    const people = await request(a.origin, "people", args);
    assert.equal(people.canInvite, true); assert.equal(people.canGrant, true); assert.equal(people.founder, "julian"); assert.equal(people.regime, "sealed");
    introduceSeat("cc/reviewer", "reviews this test record", a.keysRoot);
    const agentGrant = await fetch(`${a.origin}/.well-known/zettel/records/grant`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...args, grantee: "cc/reviewer" }) });
    assert.equal(agentGrant.status, 200, await agentGrant.text());
    assert.ok((await request(a.origin, "people", args)).people.some((p: { seat: string; state: string }) => p.seat === "cc/reviewer" && p.state === "joined"));
    const agentRevoke = await fetch(`${a.origin}/.well-known/zettel/records/revoke`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...args, target: "cc/reviewer" }) });
    assert.equal(agentRevoke.status, 200, await agentRevoke.text());
    assert.ok((await request(a.origin, "people", args)).people.some((p: { seat: string; state: string }) => p.seat === "cc/reviewer" && p.state === "revoked"));
    await request(a.origin, "invite", { ...args, seat: "nik", invitee: "sam" }, 400);
    const { url } = await request(a.origin, "invite", { ...args, invitee: "nik" });
    const link = new URL(url); assert.equal(link.search, ""); assert.equal(link.protocol, "colophon:");
    const blob = link.hash.slice(1), invite = parseInvite(blob);
    assert.equal(invite.relay, relayUrl);
    assert.equal(readdirSync(a.keysRoot).some(n => n.startsWith("nik")), false, "inviter must not mint the invitee's key");
    await request(b.origin, "join", { blob }, 400);
    assert.equal(readdirSync(b.heldRoot).length, 1, "a failed claim retains its pending copy");
    const [joined, again] = await Promise.all([request(b.origin, "join", { blob }), request(b.origin, "join", { blob })]);
    assert.deepEqual(again, joined); assert.equal(readdirSync(b.heldRoot).length, 1);
    const local = join(b.heldRoot, `${joined.name}.zettel`);
    assert.equal(readStoredSeat(local, { configDir: b.configDir })?.seat, "nik");
    await assert.doesNotReject(async () => {
      const deadline = Date.now() + 15000;
      for (;;) {
        const state = await request(b.origin, "people", { record: joined.name, seat: "nik" });
        if (state.people.some((p: { seat: string; state: string }) => p.seat === "nik" && p.state === "joined")) break;
        assert.ok(Date.now() < deadline, `inviter did not countersign: ${logs.join("\n")}`);
        await new Promise(resolve => setTimeout(resolve, 50));
      }
    });
    assert.equal(readdirSync(b.keysRoot).some(n => n.startsWith("julian")), false);
    const joinedPeople = await request(b.origin, "people", { record: joined.name, seat: "nik" });
    assert.equal(joinedPeople.canInvite, false); assert.equal(joinedPeople.canGrant, true);
    const client = clientAsPerson(local, b.keysRoot, "nik");
    await postAsPerson(b.origin, joined.name, client.append("I joined from the invitation.", "reply", 0));
    assert.equal((await request(b.origin, "find", { recordId: invite.recordId, seat: "nik" })).found, true);
    assert.deepEqual(await request(b.origin, "join", { blob }), joined);
    assert.match((await request(c.origin, "join", { blob }, 400)).error, /one seat, one key/);
    assert.equal(readdirSync(c.heldRoot).length, 0, "a used invitation must not leave an unreadable copy on another Mac");
    assert.equal(bodies.some(body => body.includes(invite.secret) || body.includes("A private sentence.")), false);
    assert.equal(readFileSync(join(b.configDir, "seats.json"), "utf8").includes(blob), false);
    const bad = Buffer.from(JSON.stringify({ v: 1, secret: "PRIVATE_SENTINEL" })).toString("base64url");
    const refused = await request(b.origin, "join", { blob: bad }, 400);
    assert.ok(!refused.error.includes(bad) && !refused.error.includes("PRIVATE_SENTINEL"));
    const writeDeadline = Date.now() + 5000;
    while (!readDir(dir).txns.some(t => t.name.startsWith("nik."))) {
      assert.ok(Date.now() < writeDeadline, "the reply did not sync to the inviter");
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    const revoked = await fetch(`${a.origin}/.well-known/zettel/records/revoke`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...args, target: "nik" }) });
    assert.equal(revoked.status, 200);
    const deadline = Date.now() + 15000;
    while ((await request(b.origin, "people", { record: joined.name, seat: "nik" })).people.find((p: { seat: string }) => p.seat === "nik")?.state !== "revoked") {
      assert.ok(Date.now() < deadline, "revocation did not sync"); await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.match((await request(b.origin, "join", { blob }, 400)).error, /revoked/);
    const csp = (await fetch(a.origin)).headers.get("content-security-policy");
    assert.match(csp ?? "", /connect-src 'self' ipc: http:\/\/ipc.localhost/);
  } finally {
    await a.stop(); await b.stop(); await c.stop(); relay.closeAllConnections();
    await new Promise<void>(resolve => relay.close(() => resolve()));
    rmSync(root, { recursive: true, force: true });
  }
});

test("hire introduces a seat and grants it, and stores no command", { timeout: 30000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "colophon-hire-"));
  const configDir = join(root, "config"), heldRoot = join(root, "held"), keysRoot = join(root, "keys");
  const files = join(root, "files"), staticDir = join(root, "static");
  mkdirSync(files, { recursive: true }); mkdirSync(staticDir, { recursive: true });
  writeFileSync(join(staticDir, "index.html"), "<!doctype html><title>Colophon</title>");
  addRoot(files, { configDir });
  const host = await cmdServe({ configDir, heldRoot, keysRoot, staticDir, stateDir: join(root, "state"), syncRoot: join(root, "sync"), port: 0, noBrowser: true, log: () => {} });
  try {
    birthAsPerson(heldRoot, keysRoot, "notes", "julian");
    const res = await fetch(`${host.origin}/.well-known/zettel/invitations/hire`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ record: "notes", seat: "julian", name: "brought", holder: "session", briefing: "reviews the release notes" }),
    });
    const body = await res.json();
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.equal(body.seat, "brought/session");
    // Hiring IS introducing (board row 180): the key the stranger gate reads is minted by the hire.
    assert.ok(hasKeyFor("brought/session", keysRoot), "the seat must be met after being hired");
    const cls = classifyRecord(readDir(join(heldRoot, "notes.zettel")).txns);
    assert.ok(cls.kind === "signed" && cls.authorized.has("brought/session"), "and granted in the record");
    assert.equal(existsSync(join(configDir, "runners.json")), false, "hiring must store no command");
  } finally { await host.stop(); rmSync(root, { recursive: true, force: true }); }
});

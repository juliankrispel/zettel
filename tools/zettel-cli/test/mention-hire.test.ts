import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { classifyRecord } from "@zettel/collaboration";
import { cmdServe } from "../src/serve-verb.ts";
import { addRoot } from "../src/roots.ts";
import { birthAsPerson, clientAsPerson, postAsPerson, grantAsPerson } from "./person-doors.ts";
import { readDir } from "../src/doc-io.ts";
import { hasKeyFor } from "../src/keystore.ts";
import { readRecord } from "../src/read-record.ts";
import { bodyReadings } from "../src/reading.ts";
import { notebookName } from "../src/notebooks.ts";

test("@ hire creates a granted session and one briefing; first wait returns it without a runner", { timeout: 30000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "colophon-mention-hire-"));
  const configDir = join(root, "config"), heldRoot = join(root, "held"), keysRoot = join(root, "keys");
  const staticDir = join(root, "static"), files = join(root, "files");
  mkdirSync(files); mkdirSync(staticDir); writeFileSync(join(staticDir, "index.html"), "<!doctype html>");
  addRoot(files, { configDir });
  const host = await cmdServe({ configDir, heldRoot, keysRoot, staticDir, stateDir: join(root, "state"), syncRoot: join(root, "sync"), port: 0, noBrowser: true, log: () => {} });
  const request = async (args: unknown, status = 200, origin?: string) => {
    const res = await fetch(`${host.origin}/.well-known/zettel/invitations/hire`, { method: "POST", headers: { "content-type": "application/json", ...(origin ? { origin } : {}) }, body: JSON.stringify(args) });
    const body = await res.json(); assert.equal(res.status, status, JSON.stringify(body)); return body;
  };
  const wait = async (seat: string, since?: string) => {
    const res = await fetch(`${host.origin}/.well-known/zettel/mcp`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "zettel_wait", arguments: { record: "notes", seat, maxSeconds: 0, ...(since ? { since } : {}) } } }) });
    const body = await res.json(); assert.equal(body.result?.isError, false, JSON.stringify(body)); return JSON.parse(body.result.content[0].text);
  };
  try {
    birthAsPerson(heldRoot, keysRoot, "notes", "julian");
    const args = { record: "notes", seat: "julian", name: "edith", holder: "session", briefing: "@edith/session keep it plain.\nDo not turn | tables into markdown." };
    await request(args, 403, "https://elsewhere.example");
    await request({ ...args, seat: "cc/stranger" }, 400);
    await request({ ...args, seat: "nik" }, 400);
    await request({ ...args, name: "../climb" }, 400);
    await request({ ...args, holder: "arbitrary-command" }, 400);
    await request({ ...args, name: "julian" }, 400);
    await request({ ...args, name: "runner", holder: "claude" }, 400);
    assert.equal(hasKeyFor("runner/claude", keysRoot), false);
    await request({ ...args, check: true });
    assert.equal(hasKeyFor("edith/session", keysRoot), false, "checking must not create a seat");
    assert.equal(existsSync(join(heldRoot, `${notebookName("edith/session")}.zettel`)), false);
    const prepared = await request(args);
    assert.equal(prepared.seat, "edith/session");
    const notebook = join(heldRoot, `${prepared.notebook}.zettel`);
    const count = readDir(notebook).txns.length;
    await request(args);
    assert.equal(bodyReadings(readRecord(notebook, { keysRoot }).doc).filter(row => row.text).map(row => row.text).join("\n"), args.briefing);
    // A retry neither duplicates the briefing nor spends another grant counter.
    assert.equal(readDir(notebook).txns.filter(file => JSON.parse(file.json).meta?.origin === "append").length, 1);
    assert.equal(readDir(notebook).txns.length, count);
    const cls = classifyRecord(readDir(join(heldRoot, "notes.zettel")).txns);
    assert.ok(cls.kind === "signed" && cls.authorized.has("edith/session"));
    assert.equal(existsSync(join(configDir, "runners.json")), false);
    await request({ ...args, briefing: "replace the existing instructions" }, 400);
    const first = await wait("edith/session");
    assert.equal(first.notebook.record, prepared.notebook); assert.match(first.notebook.text, /keep it plain/);
    assert.equal((await wait("edith/session", first.cursor)).notebook, undefined);
    const client = clientAsPerson(join(heldRoot, "notes.zettel"), keysRoot, "julian");
    const thread = client.recordThread("test", Date.now());
    const reply = client.replyMarkdown(thread.handle, args.briefing, "test", Date.now(), ["edith/session"]);
    await postAsPerson(host.origin, "notes", thread.file); await postAsPerson(host.origin, "notes", reply);
    const delivered = await wait("edith/session", first.cursor);
    assert.equal(delivered.event.thread, thread.handle); assert.match(delivered.event.lastText, /keep it plain/);
    // The native side may already have created an empty notebook before the page seeds it.
    const nativeSeat = "runner/claude", nativeBook = notebookName(nativeSeat);
    birthAsPerson(heldRoot, keysRoot, nativeBook, "julian", { clear: true });
    const config = JSON.stringify([{ seat: nativeSeat, argv: ["/usr/bin/true", "{prompt}"], timeoutMs: 1000, machine: { repos: [heldRoot], egress: "none" } }]);
    writeFileSync(join(configDir, "runners.json"), config);
    await grantAsPerson(host.origin, nativeBook, "julian", nativeSeat);
    const nativeArgs = { ...args, name: "runner", holder: "claude", briefing: "Keep replies short." };
    assert.equal((await request({ ...nativeArgs, check: true })).runnerReady, true);
    await request(nativeArgs); await request(nativeArgs);
    assert.equal(bodyReadings(readRecord(join(heldRoot, `${nativeBook}.zettel`), { keysRoot }).doc).filter(row => row.text).map(row => row.text).join("\n"), nativeArgs.briefing);
    await grantAsPerson(host.origin, "notes", "julian", "aaron");
    await request({ ...args, seat: "aaron", name: "zebra" }, 400);
    assert.equal(hasKeyFor("zebra/session", keysRoot), false, "rank refusal precedes key creation");
  } finally { await host.stop(); rmSync(root, { recursive: true, force: true }); }
});

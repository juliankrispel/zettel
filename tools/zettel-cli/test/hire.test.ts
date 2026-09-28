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
import { hasKeyFor, introductionOf } from "../src/keystore.ts";

// A hire founds no notebook any more (board row 180, task 5c: the memory abstraction is retired),
// so the name is spelled out here rather than imported -- `notebooks.ts` is gone, and the
// assertions below are that nothing under this name comes into existence.
const notebookName = (seat: string): string => `${seat.replace(/\//gu, "-")}'s notebook`;

test("@ hire introduces a granted session and founds no notebook; a mention of it is delivered on wait", { timeout: 30000 }, async () => {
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
    await request({ ...args, check: true });
    assert.equal(hasKeyFor("edith/session", keysRoot), false, "checking must not create a seat");
    assert.equal(existsSync(join(heldRoot, `${notebookName("edith/session")}.zettel`)), false);
    const prepared = await request(args);
    assert.equal(prepared.seat, "edith/session");
    assert.equal(prepared.notebook, undefined, "a hire names no notebook, because it founds none");
    // Hiring IS introducing: the key the stranger gate reads is minted here, by the hire itself.
    assert.ok(hasKeyFor("edith/session", keysRoot), "a hired seat is met");
    // THE BRIEFING'S ONLY HOME is the introduction's purpose. It used to be a notebook page too.
    assert.equal(introductionOf("edith/session", keysRoot)?.purpose, "@edith/session keep it plain. Do not turn | tables into markdown.");
    assert.equal(existsSync(join(heldRoot, `${notebookName("edith/session")}.zettel`)), false, "hiring founds no notebook");
    const count = readDir(join(heldRoot, "notes.zettel")).txns.length;
    await request(args);
    // A retry of the same hire spends no second grant counter and rewrites no introduction.
    assert.equal(readDir(join(heldRoot, "notes.zettel")).txns.length, count);
    assert.equal(introductionOf("edith/session", keysRoot)?.purpose, "@edith/session keep it plain. Do not turn | tables into markdown.");
    const cls = classifyRecord(readDir(join(heldRoot, "notes.zettel")).txns);
    assert.ok(cls.kind === "signed" && cls.authorized.has("edith/session"));
    assert.equal(existsSync(join(configDir, "runners.json")), false);
    // A RETRY IS IDEMPOTENT EVEN WHEN THE BRIEFING CARRIES SURROUNDING WHITESPACE -- which is what
    // a textarea hands you. The retry marker compares the purpose a hire COMPUTES against the one
    // the keystore STORED, and `introduceSeat` trims before storing; an untrimmed purpose never
    // equals it, so the second of the `@` menu's two posts would refuse a hire that had just
    // succeeded. The briefings above all happen to have no surrounding whitespace, so they cannot
    // tell the two spellings apart -- this one can.
    const spaced = { ...args, name: "mabel", briefing: "  keep it plain\n" };
    await request({ ...spaced, check: true });
    assert.equal((await request(spaced)).seat, "mabel/session");
    await request({ ...spaced, check: true });
    await request(spaced);
    assert.equal(introductionOf("mabel/session", keysRoot)?.purpose, "keep it plain");
    // A DIFFERENT briefing against a seat that already exists is not a retry: it refuses rather
    // than quietly rewriting what the agent was hired for.
    await request({ ...args, briefing: "replace the existing instructions" }, 400);
    const first = await wait("edith/session");
    assert.equal(first.event, null, "nothing is owed before the mention lands");
    const client = clientAsPerson(join(heldRoot, "notes.zettel"), keysRoot, "julian");
    const thread = client.recordThread("test", Date.now());
    const reply = client.replyMarkdown(thread.handle, args.briefing, "test", Date.now(), ["edith/session"]);
    await postAsPerson(host.origin, "notes", thread.file); await postAsPerson(host.origin, "notes", reply);
    const delivered = await wait("edith/session", first.cursor);
    assert.equal(delivered.event.thread, thread.handle); assert.match(delivered.event.lastText, /keep it plain/);
    // A claude-holder seat is hired the same way: no runner configured, no native step, no command.
    const nativeSeat = "runner/claude";
    const nativeArgs = { ...args, name: "runner", holder: "claude", briefing: "Keep replies short." };
    const ready = await request({ ...nativeArgs, check: true });
    assert.equal(ready.seat, nativeSeat);
    assert.equal(ready.runnerReady, undefined, "a hire reports no runner, because it configures none");
    assert.equal(hasKeyFor(nativeSeat, keysRoot), false, "checking must not create a seat");
    await request(nativeArgs); await request(nativeArgs);
    assert.ok(hasKeyFor(nativeSeat, keysRoot), "hiring introduces the seat");
    assert.equal(introductionOf(nativeSeat, keysRoot)?.purpose, nativeArgs.briefing);
    assert.equal(existsSync(join(heldRoot, `${notebookName(nativeSeat)}.zettel`)), false, "and founds no notebook");
    assert.equal(existsSync(join(configDir, "runners.json")), false, "hiring stores no command");
    await grantAsPerson(host.origin, "notes", "julian", "aaron");
    await request({ ...args, seat: "aaron", name: "zebra" }, 400);
    assert.equal(hasKeyFor("zebra/session", keysRoot), false, "rank refusal precedes key creation");
  } finally { await host.stop(); rmSync(root, { recursive: true, force: true }); }
});

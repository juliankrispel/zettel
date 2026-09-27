import { loadBinding } from "../src/sync-state.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { createServer, type Server } from "node:http";
import { PassThrough } from "node:stream";
import { Client, classifyCountForTests, loadDoc, recordIdOf, signTxnFile, type TxnFile } from "@zettel/collaboration";
import { readThreads } from "@zettel/marginalia";
import { relayHandlers } from "../src/relay-handlers.ts";
import { serveRoots, type RelayHandlers } from "../../butler/src/serve.ts";
import { relayClient } from "../src/relay-client.ts";
import { AGENT_TIMEOUT_RECEIPT, cmdServe, type ServeVerbOpts } from "../src/serve-verb.ts";
import { addRoot } from "../src/roots.ts";
import { readDir } from "../src/doc-io.ts";
import { hasKeyFor, introduceSeat, keyFor } from "../src/keystore.ts";
import { runnersPath, type RunnerEntry } from "../src/runners-config.ts";
import { bodyReadings } from "../src/reading.ts";
import { birthAsPerson, clientAsPerson, grantAsPerson, postAsPerson, writeAsPerson } from "./person-doors.ts";
import type { SpawnFn } from "../../butler/src/agent-supervisor.ts";
import type { Provenance } from "../src/identity-door.ts";

// TASK 6: THE `onLanded` SEAM, PROVED. Two producers ring one bell -- a local door write
// (`wrappedAcceptTxn`, `POST /txn`'s own success path) and a synced fetch (`runSync`'s wrapper,
// over `syncOnce`'s own `report.fetched`) -- and exactly ONE consumer exists so far, the outbound
// push, gated to the door arm only. This test drives BOTH producers against a real `cmdServe`
// host and a real in-process relay (mirroring `test/sync-tracer.test.ts`'s own harness, adapted
// to a single host: this task needs one producer of each kind, not a second replica), and proves:
//
//   1. a door write rings `onLanded(..., "door")`, and its push actually reaches the relay;
//   2. a synced fetch rings `onLanded(..., "sync")`, lands on disk, and — the provenance gate
//      itself — never queues an outbound push (`onPushObserved` never fires for it), which the
//      relay's own inbox corroborates: the fetched file is posted there exactly once, by this
//      test's own direct injection, never a second time by the host re-offering it.
//
// `heldRoot`/`keysRoot`/`syncRoot`/roots config all point at fresh temp dirs (never a real XDG
// path), exactly like every other serve-verb test in this suite.

const tmp = (label: string): string => realpathSync(mkdtempSync(join(tmpdir(), label)));

interface RelayFixture {
  readonly origin: string;
  /** Every name EVER posted to this relay, in order -- including this test's own direct
   *  injections. The one non-instrumented, "did it really cross the wire" observable this task's
   *  brief asks for: a re-push shows up here as a SECOND entry for the same name. */
  readonly postedNames: readonly string[];
  readonly stop: () => Promise<void>;
}

const startRelay = async (label: string): Promise<RelayFixture> => {
  const stateDir = tmp(label);
  const raw = relayHandlers(stateDir);
  const postedNames: string[] = [];
  const handlers: RelayHandlers = {
    ...raw,
    txnPost: (recordId, posted) => {
      postedNames.push(posted.name);
      return raw.txnPost(recordId, posted);
    },
  };
  const server: Server = serveRoots(() => ({ kind: "ok", roots: [] }), { relay: handlers });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    postedNames,
    stop: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
};

const MCP_PATH = "/.well-known/zettel/mcp";
let nextMcpId = 0;
const mcpCall = async (origin: string, method: string, params: unknown): Promise<Record<string, unknown>> => {
  const res = await fetch(`${origin}${MCP_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++nextMcpId, method, params }),
  });
  const parsed = (await res.json()) as { result?: Record<string, unknown>; error?: { message: string } };
  assert.equal(parsed.error, undefined, `MCP error from ${method}: ${parsed.error?.message}`);
  return parsed.result!;
};
const mcpTool = async (origin: string, name: string, args: Record<string, unknown>): Promise<string> => {
  const r = await mcpCall(origin, "tools/call", { name, arguments: args });
  const content = (r["content"] as { text: string }[])[0]!.text;
  assert.equal(r["isError"], false, `${name} refused: ${content}`);
  return content;
};

const withTimeout = <T,>(p: Promise<T>, ms: number, label: string): Promise<T> =>
  Promise.race([p, new Promise<never>((_, reject) => setTimeout(() => reject(new Error(label)), ms).unref())]);

/** No timers, no sleep-polls: a set of "wake me when the condition is now true" waiters, driven
 *  purely by `check` calls this test makes each time state it cares about changes -- an
 *  already-true condition resolves immediately, so registering a waiter after the fact can never
 *  miss a change that already landed. Mirrors `test/sync-tracer.test.ts`'s own `makeSyncWatcher`,
 *  generalized to any condition rather than only `onSyncDone`. */
const makeWatcher = (): { readonly poke: () => void; readonly waitUntil: (check: () => boolean, timeoutMs: number, label: string) => Promise<void> } => {
  const waiters: { readonly check: () => boolean; readonly resolve: () => void }[] = [];
  const poke = (): void => {
    for (const w of [...waiters]) {
      if (w.check()) {
        const i = waiters.indexOf(w);
        if (i !== -1) waiters.splice(i, 1);
        w.resolve();
      }
    }
  };
  const waitUntil = (check: () => boolean, timeoutMs: number, label: string): Promise<void> => {
    if (check()) return Promise.resolve();
    return withTimeout(new Promise<void>((resolve) => { waiters.push({ check, resolve }); }), timeoutMs, label);
  };
  return { poke, waitUntil };
};

test(
  "onLanded rings 'door' and pushes; 'sync' rings and does NOT push",
  { timeout: 60_000 },
  async () => {
    const relay = await startRelay("dispatch-relay-");
    const base = tmp("dispatch-roots-");
    const root = join(base, "root");
    mkdirSync(root, { recursive: true });
    assert.equal(addRoot(root, { configDir: join(base, "config") }).kind, "added");
    const heldRoot = join(base, "held");
    const keysRoot = join(base, "keys");
    const syncRoot = join(base, "sync");
    const staticDir = join(base, "static");
    mkdirSync(staticDir, { recursive: true });
    writeFileSync(join(staticDir, "index.html"), "<!doctype html><title>newsprint</title>");

    const landed: { readonly files: readonly string[]; readonly prov: Provenance }[] = [];
    const pushed: string[] = []; // dirs the outbound-push consumer actually queued a round for

    const watcher = makeWatcher();

    let host: Awaited<ReturnType<typeof cmdServe>> | null = null;
    try {
      host = await cmdServe({
        configDir: join(base, "config"), stateDir: join(base, "state"), staticDir,
        heldRoot, keysRoot, syncRoot, noBrowser: true, log: () => {},
        // Port 0 ALWAYS in tests: node runs test files concurrently, and an unpinned fixture would
        // claim the real default (9388) — colliding with sibling suites and with any live host on
        // the developer's machine (and, worse, ADOPTING one — Task 4). See the plan's global rule.
        port: 0,
        onLandedObserved: (dir, files, prov) => { landed.push({ files, prov }); watcher.poke(); },
        onPushObserved: (dir) => { pushed.push(dir); watcher.poke(); },
        // Pokes the watcher once per completed sync round -- the ONLY event correlated with
        // `relay.postedNames` actually changing (a push's own HTTP round-trip finishes strictly
        // inside a `syncOnce` call, well after `onPushObserved` merely QUEUED it): without this,
        // `waitUntil`'s condition can become true with no poke left to notice, and the wait hangs
        // to its timeout even though the underlying state is already correct.
        onSyncDone: () => { watcher.poke(); },
      });

      // `clear: true`, AND IT STAYS (task 10's ruling): dispatch reads the arriving file's mentions
      // from raw bytes, which a sealed record does not carry in the clear. Serving a sealed record
      // to the surfaces that fold for themselves is task 12; the sealed tracer is task 15.
      // BIRTH (signed by default -- `keysRoot` is configured) AND SHARE. Birth itself never
      // rings `onLanded` (`custody.ts`'s `birth` calls `writeTxn` directly, not `writeAtDoor`),
      // and `zettel_share` only pushes what ALREADY landed locally -- neither step should add to
      // `landed` at all, which the assertions below (exact provenance match) would catch if wrong.
      // The person births through the app's own door (`birthAsPerson` IS `custody.birth`); the
      // MCP door refuses a bare human seat since 2026-09-14.
      const birthReceipt = birthAsPerson(heldRoot, keysRoot, "dispatch", "julian", { clear: true });
      assert.equal(birthReceipt.regime, "clear");
      const dir = join(heldRoot, "dispatch.zettel");

      const shareReceipt = JSON.parse(await mcpTool(host.origin, "zettel_share", { record: "dispatch", relay: relay.origin })) as
        { readonly recordId: string };
      const recordId = shareReceipt.recordId;

      assert.equal(landed.length, 0, "birth + share ring nothing -- neither goes through writeAtDoor/wrappedAcceptTxn");

      // ---- PRODUCER 1 (door): a raw POST /txn, the SAME path Newsprint and every raw wire
      // write take. Posted UNSIGNED (tv:0) -- `acceptTxn` (txn-door.ts) signs it at the door with
      // julian's own already-authorized keystore key, exactly like a real client would rely on.
      const grown1 = readDir(dir);
      const doorWrite = new Client("julian", grown1.baseJson, grown1.txns).append("door text", "test/dispatch", 0);
      const doorPost = await fetch(
        `${host.origin}/dispatch/txn?name=${encodeURIComponent(doorWrite.name)}`,
        { method: "POST", body: doorWrite.json },
      );
      assert.equal(doorPost.status, 201, await doorPost.text());

      // The door ring is SYNCHRONOUS with the write (wrappedAcceptTxn calls onLanded right after
      // doorAcceptTxn accepts) -- no wait needed for THIS assertion.
      assert.ok(
        landed.some((l) => l.prov === "door" && l.files.includes(doorWrite.name)),
        "the door write never rang onLanded(..., \"door\")",
      );
      // The push itself is a queueMicrotask -- rung inside onLanded synchronously, BEFORE the
      // microtask that actually performs the sync round runs, so this is also immediate.
      assert.ok(pushed.includes(dir), "a door landing must queue an outbound push round");

      // The push round itself is fire-and-forget (a queueMicrotask), so THIS needs a real wait:
      // the relay only sees the file once that round's HTTP POST actually completes.
      await watcher.waitUntil(
        () => relay.postedNames.includes(doorWrite.name),
        30_000, "the door write's own push never reached the relay",
      );

      // ---- PRODUCER 2 (sync): a valid, signed txn injected DIRECTLY onto the relay -- bypassing
      // this host entirely, exactly as a second device's own already-pushed write would arrive.
      // Signed with julian's OWN keystore key (this test's `keysRoot`, the SAME root the host
      // itself signs with) so it chain-validates as an ordinary authorized write, continuing on
      // from the door write above (whose push already landed on the relay, confirmed above, so
      // this host's own local state and the relay's mailbox agree before this append is built).
      const grown2 = readDir(dir);
      const kp = keyFor("julian", keysRoot);
      const unsignedExternal = new Client("julian", grown2.baseJson, grown2.txns).append("external text", "test/dispatch", 0);
      const external = signTxnFile(unsignedExternal, { key: kp.publicKey }, kp.privateKeyPem);

      const injected = await relayClient(relay.origin).postTxn(recordId, { name: external.name, json: external.json });
      assert.equal(injected.status, 201, JSON.stringify(injected.body));
      // This test's own direct injection is itself a post to the relay -- named here so the
      // "exactly once" assertion below reads honestly against a KNOWN baseline.
      assert.equal(relay.postedNames.filter((n) => n === external.name).length, 1);

      // The host's live SSE subscription (opened by `zettel_share` above, via `onShared`) sees
      // the relay's own notify() for this post and fetches it -- no host-side trigger needed.
      await watcher.waitUntil(
        () => landed.some((l) => l.prov === "sync" && l.files.includes(external.name)),
        30_000, "the synced fetch never rang onLanded(..., \"sync\")",
      );
      assert.ok(existsSync(join(dir, "txns", external.name)), "the fetched file never actually landed on disk");

      // ---- THE GATE ITSELF: a sync landing must never queue an outbound push.
      assert.equal(pushed.filter((d) => d === dir).length, 1, "a sync landing queued a SECOND push round -- the provenance gate is not holding");
      // ---- THE OBSERVABLE FORM (this task's brief): the fetched file is on the relay exactly
      // once -- this test's own injection, never re-offered by the host that just fetched it.
      assert.equal(
        relay.postedNames.filter((n) => n === external.name).length, 1,
        "the synced file was re-pushed back to the relay -- exactly the loop the door-only gate exists to forbid",
      );
    } finally {
      if (host) await host.stop();
      await relay.stop();
    }
  },
);

// TASK 7: the real process supervisor, with child creation replaced by an in-memory fake. These
// gates exercise the actual door and sync producers without launching an agent or touching a live
// record.
class FakeChild extends EventEmitter {
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly kills: NodeJS.Signals[] = [];
  constructor(readonly pid: number) { super(); }
  kill(signal: NodeJS.Signals): boolean { this.kills.push(signal); return true; }
  close(code: number | null = 0, signal: NodeJS.Signals | null = null): void {
    this.stdout.end(); this.stderr.end(); this.emit("close", code, signal);
  }
}

const processRecorder = () => {
  const calls: { cmd: string; args: readonly string[]; opts: Parameters<SpawnFn>[2]; child: FakeChild }[] = [];
  const spawn: SpawnFn = (cmd, args, opts) => {
    const child = new FakeChild(2000 + calls.length);
    calls.push({ cmd, args, opts, child });
    return child;
  };
  const closeAll = (): void => { for (const call of calls) call.child.close(); };
  return { calls, spawn, closeAll };
};

const runner = (seat = "cc/foo", label = "configured", timeoutMs = 60_000): RunnerEntry => ({
  seat,
  argv: ["/usr/bin/false", label, "{prompt}"],
  sessionIdField: "session_id",
  timeoutMs,
  resumeWithinMs: 1_800_000,
  machine: { repos: ["/tmp/scratch-only"], egress: "none" },
});

test("MCP wait: real HTTP presence, delivery, answer, cancellation and runner fallback", { timeout: 30_000 }, async () => {
  const processes = processRecorder();
  const { host, heldRoot, keysRoot } = await bootDispatchHost("mcp-wait-", [runner()], { agentSpawn: processes.spawn });
  const record = "listening";
  const seat = "cc/foo";
  const observer = new AbortController();
  let observed = "";
  let drain: Promise<void> | undefined;
  const dir = join(heldRoot, `${record}.zettel`);
  const roster = async (): Promise<{ agent: string; status?: string }[]> =>
    (await fetch(`${host.origin}/${record}/roster`)).json();
  const waitForPresence = async (expected: boolean) => {
    for (let n = 0; n < 100; n++) {
      if ((await roster()).some((row) => row.agent === seat && row.status === "listening") === expected) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.fail(`listening presence never became ${expected}`);
  };
  try {
    birthAsPerson(heldRoot, keysRoot, record, "julian"); // SEALED, like the actual collaboration loop.
    introduceSeat(seat, "Answer test mentions", keysRoot);
    const refused = await mcpCall(host.origin, "tools/call", {
      name: "zettel_wait", arguments: { record, seat, maxSeconds: 0 },
    });
    assert.equal(refused["isError"], true);
    assert.match(JSON.stringify(refused), /no grant/);
    assert.deepEqual(await roster(), []);
    await grantAsPerson(host.origin, record, "julian", seat);
    const events = await fetch(`${host.origin}/${record}/events`, { signal: observer.signal });
    drain = (async () => {
      const reader = events.body!.getReader();
      const decoder = new TextDecoder();
      while (true) {
        const { value, done } = await reader.read();
        if (done) return;
        observed += decoder.decode(value, { stream: true });
      }
    })().catch((err) => { if (!observer.signal.aborted) throw err; });
    const before = readDir(dir).txns.length;
    const waiting = mcpTool(host.origin, "zettel_wait", { record, seat, maxSeconds: 3 });
    await waitForPresence(true);
    await waitFor(() => observed.includes('"status":"listening"'), 1000, "the browser's existing stream never announced listening");
    const collision = await fetch(`${host.origin}/${record}/events?as=${encodeURIComponent(seat)}`);
    assert.equal(collision.status, 423, "watch cannot steal a listening seat");
    await collision.text();
    assert.equal(readDir(dir).txns.length, before, "listening writes nothing");
    const c = clientAsPerson(dir, keysRoot, "julian");
    const block = bodyReadings(c.doc)[0]!;
    const { file: comment, handle: thread } = c.comment(block.from, block.to, "test/wait");
    await postAsPerson(host.origin, record, comment);
    await postAsPerson(host.origin, record, c.replyMarkdown(thread, "@cc/foo please answer", "test/wait", Date.now(), [seat]));
    const result = JSON.parse(await waiting);
    assert.equal(result.event.thread, thread);
    assert.equal(result.event.lastText, "@cc/foo please answer");
    assert.equal(processes.calls.length, 0, "the listener takes precedence over its hired runner");
    await waitForPresence(false);
    await waitFor(() => observed.lastIndexOf("event: presence\ndata: []") > observed.indexOf('"status":"listening"'),
      1000, "the browser's stream left stale listening presence");
    const empty = JSON.parse(await mcpTool(host.origin, "zettel_wait", { record, seat, since: result.cursor, maxSeconds: 0.02 }));
    assert.deepEqual(empty, { event: null, cursor: result.cursor });
    const recovered = JSON.parse(await mcpTool(host.origin, "zettel_wait", { record, seat, maxSeconds: 0 }));
    assert.deepEqual(recovered.event, result.event, "a fresh session recovers unanswered work");
    await mcpTool(host.origin, "zettel_reply", { record, seat, handle: thread, markdown: "Answered." });
    const answered = JSON.parse(await mcpTool(host.origin, "zettel_wait", { record, seat, maxSeconds: 0 }));
    assert.equal(answered.event, null, "the actual reply clears what is owed");

    const branchWait = mcpTool(host.origin, "zettel_wait", { record, seat, maxSeconds: 3 });
    await waitForPresence(true);
    const inBranch = clientAsPerson(dir, keysRoot, "julian");
    await postAsPerson(host.origin, record, inBranch.replyMarkdown(thread, "@cc/foo a branch question", "test/wait",
      Date.now(), [seat], result.event.lastReply));
    const branched = JSON.parse(await branchWait);
    assert.equal(branched.event.replyTo, result.event.lastReply, "the answer belongs under the branch root");
    await mcpTool(host.origin, "zettel_reply", {
      record, seat, handle: branched.event.thread, replyTo: branched.event.replyTo, markdown: "Answered in the branch.",
    });
    assert.equal(processes.calls.length, 0);

    const watchAbort = new AbortController();
    const watched = await fetch(`${host.origin}/${record}/events?as=${encodeURIComponent(seat)}`, { signal: watchAbort.signal });
    assert.equal(watched.status, 200);
    const duplicate = await mcpCall(host.origin, "tools/call", { name: "zettel_wait", arguments: { record, seat, maxSeconds: 0 } });
    assert.equal(duplicate["isError"], true);
    assert.match(JSON.stringify(duplicate), /already claimed/);
    watchAbort.abort();
    for (let n = 0; n < 100 && (await roster()).some((row) => row.agent === seat); n++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.deepEqual(await roster(), []);

    const abort = new AbortController();
    const request = fetch(`${host.origin}${MCP_PATH}`, {
      method: "POST", signal: abort.signal,
      body: JSON.stringify({ jsonrpc: "2.0", id: "disconnect", method: "tools/call",
        params: { name: "zettel_wait", arguments: { record, seat } } }),
    });
    const rejected = assert.rejects(request, /abort/i);
    await waitForPresence(true);
    abort.abort();
    await rejected;
    await waitForPresence(false);
    const fresh = clientAsPerson(dir, keysRoot, "julian");
    await postAsPerson(host.origin, record, fresh.replyMarkdown(thread, "@cc/foo another question", "test/wait", Date.now(), [seat]));
    await waitFor(() => processes.calls.length === 1, 3000, "an absent listener must fall back to its runner");
    const alreadyRunning = await mcpCall(host.origin, "tools/call", { name: "zettel_wait", arguments: { record, seat, maxSeconds: 0 } });
    assert.equal(alreadyRunning["isError"], true, "reconnecting after dispatch cannot take the runner's same unanswered turn");
    assert.match(JSON.stringify(alreadyRunning), /already claimed/);
    processes.closeAll();
    await mcpTool(host.origin, "zettel_reply", { record, seat, handle: thread, markdown: "Answered again." });
    const revokedWait = mcpCall(host.origin, "tools/call", { name: "zettel_wait", arguments: { record, seat, maxSeconds: 3 } });
    await waitForPresence(true);
    const revoke = await fetch(`${host.origin}/.well-known/zettel/records/revoke`, {
      method: "POST", body: JSON.stringify({ record, seat: "julian", target: seat }),
    });
    assert.equal(revoke.status, 200, await revoke.text());
    const lostGrant = await revokedWait;
    assert.equal(lostGrant["isError"], true);
    assert.match(JSON.stringify(lostGrant), /no grant/);
    await waitForPresence(false);
  } finally { observer.abort(); await drain; processes.closeAll(); await host.stop(); }
});

const writeRunners = (configDir: string, entries: readonly RunnerEntry[]): void => {
  mkdirSync(configDir, { recursive: true });
  writeFileSync(runnersPath({ configDir }), JSON.stringify(entries));
};

const waitFor = async (check: () => boolean, timeoutMs: number, label: string): Promise<void> => {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error(label);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};

/**
 * Wait until this PROCESS stops folding chains, and answer with the count it settled at.
 *
 * WHY A FOLD-COUNT TEST NEEDS THIS (2026-09-26 fix round 1). `classifyCountForTests` is
 * process-global, and `handlePostTxn` answers a landing on TWO clocks: it refreshes the event view
 * synchronously, and it defers `dispatchLanded` to a microtask. So the writes a scene does while
 * SETTING UP -- `openThread`'s two -- can still have dispatches in flight when the measured window
 * opens, which lands their folds inside somebody else's count.
 *
 * This pins the window's START: two consecutive quiet samples 20ms apart means nothing is still
 * folding. The 2s event sweep does not fold when it finds no fresh files, so it cannot keep this
 * spinning.
 *
 * It is NOT what makes these tests deterministic on its own -- the fs watcher is, and that one is
 * turned off at the boot of each scene below, for the reason written there. Both are needed: one
 * race is about WHEN work lands, the other about WHETHER it happens at all.
 */
const foldsSettled = async (): Promise<number> => {
  let last = -1;
  for (let n = 0; n < 250; n++) {
    const now = classifyCountForTests();
    if (now === last) return now;
    last = now;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("the host never stopped folding the chain");
};

const bootDispatchHost = async (
  label: string,
  runners: readonly RunnerEntry[],
  overrides: Partial<ServeVerbOpts> = {},
): Promise<{
  readonly base: string;
  readonly host: Awaited<ReturnType<typeof cmdServe>>;
  readonly configDir: string;
  readonly stateDir: string;
  readonly root: string;
  readonly keysRoot: string;
  readonly heldRoot: string;
}> => {
  const base = tmp(label);
  const configDir = join(base, "config");
  const root = join(base, "root");
  mkdirSync(root, { recursive: true });
  assert.equal(addRoot(root, { configDir }).kind, "added");
  writeRunners(configDir, runners);
  const heldRoot = join(base, "held");
  const keysRoot = join(base, "keys");
  const stateDir = join(base, "state");
  const staticDir = join(base, "static");
  mkdirSync(staticDir, { recursive: true });
  writeFileSync(join(staticDir, "index.html"), "<!doctype html><title>newsprint</title>");
  const host = await cmdServe({
    configDir, stateDir, staticDir, heldRoot, keysRoot,
    syncRoot: join(base, "sync"), noBrowser: true, log: () => {}, port: 0, ...overrides,
  });
  return { base, host, configDir, stateDir, root, keysRoot, heldRoot };
};

// THE FOUNDER IS A PERSON, so every act of julian's below goes through the person's own doors
// (person-doors.ts): the app's birth, the butler's grant route, and the raw `POST /txn` door the
// browser posts through. The MCP door refuses a bare human seat since 2026-09-14 -- people write
// through the browser, an agent writes as itself -- and these scenes are about dispatch, not
// about who may use which door, so the founder simply uses the doors a founder really has.
const birthAndGrant = async (origin: string, heldRoot: string, keysRoot: string, grantees: readonly string[]): Promise<string> => {
  const receipt = birthAsPerson(heldRoot, keysRoot, "dispatch", "julian", { clear: true });
  assert.equal(receipt.regime, "clear");
  for (const grantee of grantees) {
    // ROW 139: the grant doors refuse a namespaced seat this host has never met. A scene's
    // agent seat writes through the door as itself, so it has introduced itself first.
    if (grantee.includes("/") && !hasKeyFor(grantee, keysRoot)) introduceSeat(grantee, "a dispatch scene's own seat", keysRoot);
    await grantAsPerson(origin, "dispatch", "julian", grantee);
  }
  return join(heldRoot, "dispatch.zettel");
};

const openThread = async (origin: string, dir: string, keysRoot: string): Promise<string> => {
  await writeAsPerson(origin, "dispatch", dir, keysRoot, "julian", (c) => c.append("hello", "test/dispatch", 0));
  const author = clientAsPerson(dir, keysRoot, "julian");
  const block = bodyReadings(author.doc).find((b) => b.text === "hello");
  assert.ok(block, "the appended block reads back");
  const { file, handle } = author.comment(block.from, block.to, "test/dispatch", 0);
  await postAsPerson(origin, "dispatch", file);
  return handle;
};

const mentionFile = (dir: string, author: string, thread: string, mentionedSeat: string): TxnFile => {
  const grown = readDir(dir);
  return new Client(author, grown.baseJson, grown.txns).replyBlocks(
    thread, [{ text: "", spans: [], objects: [{ offset: 0, seat: mentionedSeat }] }], "test/dispatch",
  );
};

const postDoorTxn = (origin: string, file: TxnFile): Promise<Response> =>
  fetch(`${origin}/dispatch/txn?name=${encodeURIComponent(file.name)}`, { method: "POST", body: file.json });

test("dispatch: a granted exact-seat mention spawns argv-only after the door write lands", { timeout: 30_000 }, async () => {
  const processes = processRecorder();
  const { host, heldRoot, keysRoot } = await bootDispatchHost("dispatch-scene-", [runner()], { agentSpawn: processes.spawn });
  try {
    const dir = await birthAndGrant(host.origin, heldRoot, keysRoot, ["nik/x", "cc/foo", "ccleaner/bot"]);
    const thread = await openThread(host.origin, dir, keysRoot);
    const other = mentionFile(dir, "nik/x", thread, "ccleaner/bot");
    assert.equal((await postDoorTxn(host.origin, other)).status, 201);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(processes.calls.length, 0, "exact cc/foo registration must not promise ccleaner/bot");

    const file = mentionFile(dir, "nik/x", thread, "cc/foo");
    const posted = await postDoorTxn(host.origin, file);
    assert.equal(posted.status, 201, await posted.text());
    await waitFor(() => processes.calls.length === 1, 2_000, "mention did not spawn");
    assert.ok(existsSync(join(dir, "txns", file.name)), "spawn is downstream of a durable write");
    assert.equal(processes.calls[0]!.cmd, "/usr/bin/false");
    assert.equal(processes.calls[0]!.opts.shell, false);
    assert.equal(processes.calls[0]!.opts.env.ZETTEL_THREAD, thread);
    // End-to-end, the briefing must carry the thread it was summoned to and the door that record
    // actually has — this is the seam where a `signed` computed in `ctx` reaches the guest's text.
    const brief = processes.calls[0]!.args.at(-1)!;
    assert.match(brief, /zettel_reply/, "briefs the reply tool, not a CLI the guest may not have");
    assert.match(brief, new RegExp(thread.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), "names its thread");
    assert.doesNotMatch(brief, /\bposts?\b/i, "never sends a summoned guest to open a new thread");
    // This scene's record IS signed and cc/foo IS granted (that is what "granted exact-seat" means
    // in the title), so the briefing must say so — on a signed record the CLI is not a door at all,
    // and a guest told otherwise spends its budget walking into a refusal.
    assert.match(brief, /This record is signed/, "names the door this record actually has");
    assert.doesNotMatch(brief, /unsigned/, "does not describe a signed record as unsigned");
  } finally {
    processes.closeAll();
    await host.stop();
  }
});

// 2026-09-26 CENSUS FIX, ROUND 1 CORRECTION: this test used to be named "a door landing folds the
// chain fewer times now that dispatch shares the held reading" -- but on a COLD `dir` (this
// landing's own, the first and only time it is ever read), `readings.of` and a bare
// `openRecord(dir, {keysRoot})` cost the IDENTICAL one fold: nothing distinguishes "came from the
// shared cache" from "was freshly computed" on a first access, so that name overstated what this
// asserts. Renamed to say only what it measures: the deletion of two REDUNDANT re-classifications
// (`dispatchLanded`'s own explicit `classifyRecord` on top of `openRecord`'s internal one, and
// `readView`'s re-classify of `metadataOf`'s already-classified `txns`). The test below this one
// covers the cache-SHARING property this test cannot see.
//
// Before this task, `dispatchLanded` computed its OWN `classifyRecord` (serve-verb.ts:640,
// deleted) on top of the fold `openRecord` already did internally, on top of `viewsOf`'s own --
// three folds over the identical `txns` from one `readDir`. It now reads the document through the
// host's one held `readings` (record-readings.ts) instead of calling `openRecord` itself, which
// drops its own contribution from three folds to two. `readView` (wired into every door landing's
// `refreshEventView`) carried the SAME defect for a different reason: its `granted` field
// re-classified a SECOND time over the exact `txns` `metadataOf` (the display-metadata cache,
// above) had just classified for it, one call earlier. Both are fixed the same way -- read what
// was already folded, rather than folding again -- so this ONE landing now costs six
// classifications, not eight.
//
// `readings.of` is NOT wired into `metadataOf`/`readView`'s `cls` lookup, on purpose: those ask
// only what the CHAIN is (signed/regime/recordId/granted), never the document body, and
// `readings.of` always folds the full document (`openRecord`'s `applyFrom`) to get there. A shelf
// listing walks every document's metadata on every request, including bare test fixtures whose
// `base.json` was never meant to be opened as a real document -- routing metadata through
// `readings.of` turned every such listing into an uncaught "unsupported doc format version
// undefined", a 503 for the WHOLE shelf over one unrelated record. `serve-verb.test.ts`'s own
// "record lists reuse unchanged transaction reads..." scene caught this before it shipped.
//
// The mention below names a GRANTED seat with NO configured runner (mirroring the
// "ccleaner/bot" scene above), on purpose: a mention that actually spawns also mints that guest's
// notebook record (`ensureNotebook`/`grantAtDoor`), which folds an UNRELATED record's chain and
// would pollute this count with work this task never touches. A refused-for-no-runner mention
// still drives `dispatchLanded`'s own fold in full, with none of that side traffic.
test("a door landing folds the chain fewer times now that two redundant re-classifications are gone", { timeout: 30_000 }, async () => {
  const logs: string[] = [];
  // THE WATCHER IS OFF, AND THAT IS THE FIX (2026-09-26 fix round 1). Root-caused by putting a
  // stack trace inside `classifyRecord`: the 7th fold that made this test fail about a third of
  // the time, on `main` as well as on any branch, was `viewsOf <- readView <- refreshEventView <-
  // FSWatcher` — an `fs.watch` over `txns/` (server.ts:1005) refreshing the event view a SECOND
  // time for the file `handlePostTxn` had just handled. Whether it is deduped depends on whether
  // the OS delivers its event before or after `offerTxn` records the name, so the landing costs 6
  // folds or 7 with nothing in the test able to decide which. Settling first does not help: what
  // varies is whether that refresh happens at all, not when. The door path is what this test
  // measures, so the watcher is turned off rather than the constant re-baselined.
  const { host, heldRoot, keysRoot } = await bootDispatchHost("dispatch-fold-", [runner()], {
    log: (line) => { logs.push(line); }, eventWatch: false,
  });
  try {
    const dir = await birthAndGrant(host.origin, heldRoot, keysRoot, ["nik/x", "ccleaner/bot"]);
    const thread = await openThread(host.origin, dir, keysRoot);
    const file = mentionFile(dir, "nik/x", thread, "ccleaner/bot");

    const before = await foldsSettled();
    const posted = await postDoorTxn(host.origin, file);
    assert.equal(posted.status, 201, await posted.text());
    await waitFor(
      () => logs.some((line) => line.startsWith(`dispatch: ${file.name} `)),
      2_000,
      "dispatch never logged its decision for this landing",
    );
    const settled = await foldsSettled();

    // The write door itself (txn-door.ts's `acceptTxn`) folds exactly twice for every accepted
    // signed write, before dispatch is ever reached -- once to classify the record as posted, once
    // "augmented" with the bytes about to land -- and that cost is untouched by this task. Past
    // that, this ONE landing triggers the butler's own `refreshEventView` (`readView`) synchronously,
    // then `dispatchLanded` on its deferred microtask. Each of those folds ONCE now: `viewsFrom`
    // takes the classification its caller already holds instead of re-deriving it, so `readView`
    // is `metadataOf`'s fold alone and `dispatchLanded` is `readings.of`'s alone. Four total.
    //
    // The history is worth keeping, because each number was a real duplicate someone had to find:
    // EIGHT before 2026-09-26 (an explicit `classifyRecord` beside two functions that each folded
    // for themselves), SIX after that day's two deletions, FOUR once `viewsOf`'s own fold stopped
    // being redundant. Measured each time, traced call-by-call on a temporary instrument inside
    // `classifyRecord` -- never inferred from the diff.
    const folded = settled - before;
    assert.equal(folded, 4, `one door landing folded the chain ${folded} times, expected 4`);
  } finally {
    await host.stop();
  }
});

// 2026-09-26 FIX ROUND 1: the test above cannot tell a shared `readings.of` apart from a bare
// `openRecord` per call -- a cold `dir` folds once either way, so the wiring itself (does
// `dispatchLanded` actually read through the HOST'S `readings`, the same one MCP shares) was
// untested. This proves it from the other side: `dispatchLanded`'s own `readings.of(dir)` call
// fully folds this record at this landed count; a `zettel_read` for the SAME record, over MCP,
// with NOTHING landed in between, must find that exact `Reading` still held and cost ZERO further
// folds. It can only do that if dispatch reads through the SAME `RecordReadings` instance MCP
// does -- a bare `openRecord` in `dispatchLanded` would leave nothing for this MCP read to find,
// and it would fold once on its own.
//
// RED-FIRST: reverting `serve-verb.ts`'s `dispatchLanded` to `reading =
// openRecord(dir, { keysRoot })` (its pre-Task-4 shape) turns the assertion below from 0 into 1 --
// confirmed by hand while writing this test, then reverted; not re-asserted here as a mutation
// test because this repo has none of those and one bespoke instrumentation harness is enough.
test("dispatch's own fold is available to the very next MCP read of the same record", { timeout: 30_000 }, async () => {
  const logs: string[] = [];
  // Watcher off for the same reason as the test above: its refresh folds, and this window counts.
  const { host, heldRoot, keysRoot } = await bootDispatchHost("dispatch-fold-hit-", [runner()], {
    log: (line) => { logs.push(line); }, eventWatch: false,
  });
  try {
    const dir = await birthAndGrant(host.origin, heldRoot, keysRoot, ["nik/x", "ccleaner/bot"]);
    const thread = await openThread(host.origin, dir, keysRoot);
    const file = mentionFile(dir, "nik/x", thread, "ccleaner/bot");

    const posted = await postDoorTxn(host.origin, file);
    assert.equal(posted.status, 201, await posted.text());
    await waitFor(
      () => logs.some((line) => line.startsWith(`dispatch: ${file.name} `)),
      2_000,
      "dispatch never logged its decision for this landing",
    );

    // Nothing else has read or written `dir` since dispatch's own fold above -- the record's
    // landed count is unchanged, so a shared reading is still valid, and a fresh one would have to
    // fold from scratch.
    const before = await foldsSettled();
    const read = await mcpTool(host.origin, "zettel_read", { record: "dispatch" });
    assert.match(read, /hello/, "the read must actually see the record dispatch just wrote to");
    const folded = classifyCountForTests() - before;
    assert.equal(folded, 0, `an MCP read right after dispatch folded the chain ${folded} times, expected 0`);
  } finally {
    await host.stop();
  }
});

test("dispatch: record grant is separate from runner registration and spawn failure cannot roll back", { timeout: 30_000 }, async () => {
  let attempts = 0;
  const logs: string[] = [];
  const failing: SpawnFn = () => { attempts++; throw new Error("fake spawn failure"); };
  const { host, heldRoot, keysRoot } = await bootDispatchHost("dispatch-grant-", [runner()], {
    agentSpawn: failing, log: (line) => { logs.push(line); },
  });
  try {
    const dir = await birthAndGrant(host.origin, heldRoot, keysRoot, ["nik/x"]);
    const thread = await openThread(host.origin, dir, keysRoot);
    const ungranted = mentionFile(dir, "nik/x", thread, "cc/foo");
    assert.equal((await postDoorTxn(host.origin, ungranted)).status, 201);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(attempts, 0, "machine registration is not a record grant");
    assert.deepEqual(logs.filter((line) => line.startsWith(`dispatch: ${ungranted.name} `)), [
      `dispatch: ${ungranted.name} mentioned=["cc/foo"] dispatches=[] refusals=[{"seat":"cc/foo","reason":"no grant"}]`,
    ]);

    // ROW 180: being hired meets nobody, so this seat introduces itself before it can be granted —
    // exactly what `birthAndGrant` does for the grantees it is handed. That the introduction does
    // NOT grant it here is the separation this test is about.
    introduceSeat("cc/foo", "a dispatch scene's own seat", keysRoot);
    await grantAsPerson(host.origin, "dispatch", "julian", "cc/foo");
    const granted = mentionFile(dir, "nik/x", thread, "cc/foo");
    assert.equal((await postDoorTxn(host.origin, granted)).status, 201);
    await waitFor(() => attempts === 1, 2_000, "granted mention did not reach spawn");
    assert.ok(existsSync(join(dir, "txns", granted.name)), "spawn failure must not roll back the landed write");
  } finally {
    await host.stop();
  }
});

test("dispatch: a malformed landed file still prints its one honest decision line", { timeout: 30_000 }, async () => {
  const relay = await startRelay("dispatch-malformed-relay-");
  const processes = processRecorder();
  const logs: string[] = [];
  let corruptSyncedFile = false;
  const { host, keysRoot, heldRoot } = await bootDispatchHost("dispatch-malformed-", [runner()], {
    agentSpawn: processes.spawn,
    log: (line) => { logs.push(line); },
    onLandedObserved: (dir, files, provenance) => {
      if (corruptSyncedFile && provenance === "sync") {
        for (const file of files) writeFileSync(join(dir, "txns", file), "{not json");
      }
    },
  });
  try {
    const dir = await birthAndGrant(host.origin, heldRoot, keysRoot, ["nik/x", "cc/foo"]);
    const thread = await openThread(host.origin, dir, keysRoot);
    const { recordId } = JSON.parse(await mcpTool(host.origin, "zettel_share", { record: "dispatch", relay: relay.origin })) as
      { readonly recordId: string };
    const unsigned = mentionFile(dir, "nik/x", thread, "cc/foo");
    const kp = keyFor("nik/x", keysRoot);
    const external = signTxnFile(unsigned, { key: kp.publicKey }, kp.privateKeyPem);
    corruptSyncedFile = true;
    assert.equal((await relayClient(relay.origin).postTxn(recordId, external)).status, 201);
    await waitFor(
      () => logs.includes(`dispatch: ${external.name} mentioned=[] dispatches=[] refusals=[] error="malformed transaction"`),
      2_000, "malformed landed file stayed silent",
    );
    assert.equal(processes.calls.length, 0);
  } finally {
    processes.closeAll();
    await host.stop();
    await relay.stop();
  }
});

test("dispatch: one process per seat queues a record-scoped follow-up; authors do not summon themselves", { timeout: 30_000 }, async () => {
  const processes = processRecorder();
  const { host, heldRoot, keysRoot } = await bootDispatchHost("dispatch-queue-", [runner()], { agentSpawn: processes.spawn });
  try {
    const dir = await birthAndGrant(host.origin, heldRoot, keysRoot, ["nik/x", "cc/foo"]);
    const anchored = await openThread(host.origin, dir, keysRoot);
    const poster = clientAsPerson(dir, keysRoot, "julian");
    const recordThread = poster.recordThread("test/dispatch", 0);
    await postAsPerson(host.origin, "dispatch", recordThread.file);
    const posted = { thread: recordThread.handle };

    assert.equal((await postDoorTxn(host.origin, mentionFile(dir, "nik/x", anchored, "cc/foo"))).status, 201);
    await waitFor(() => processes.calls.length === 1, 2_000, "first mention did not spawn");
    assert.equal((await postDoorTxn(host.origin, mentionFile(dir, "nik/x", posted.thread, "cc/foo"))).status, 201);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(processes.calls.length, 1, "a seat must own only one live process");
    processes.calls[0]!.child.close();
    await waitFor(() => processes.calls.length === 2, 2_000, "record-scoped follow-up did not drain");
    assert.equal(processes.calls[1]!.opts.env.ZETTEL_THREAD, posted.thread);
    processes.calls[1]!.child.close();

    assert.equal((await postDoorTxn(host.origin, mentionFile(dir, "cc/foo", posted.thread, "cc/foo"))).status, 201);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(processes.calls.length, 2, "a transaction must not summon its own author");
  } finally {
    processes.closeAll();
    await host.stop();
  }
});

test("dispatch: a synced mention reaches the same supervisor while outbound sync stays door-only", { timeout: 60_000 }, async () => {
  const relay = await startRelay("dispatch-sync-relay-");
  const processes = processRecorder();
  const landed: { readonly files: readonly string[]; readonly prov: Provenance }[] = [];
  const { host, keysRoot, heldRoot } = await bootDispatchHost("dispatch-sync-", [runner()], {
    agentSpawn: processes.spawn,
    onLandedObserved: (_dir, files, prov) => { landed.push({ files, prov }); },
  });
  try {
    const dir = await birthAndGrant(host.origin, heldRoot, keysRoot, ["nik/x", "cc/foo"]);
    const thread = await openThread(host.origin, dir, keysRoot);
    const { recordId } = JSON.parse(await mcpTool(host.origin, "zettel_share", { record: "dispatch", relay: relay.origin })) as
      { readonly recordId: string };
    const unsigned = mentionFile(dir, "nik/x", thread, "cc/foo");
    const kp = keyFor("nik/x", keysRoot);
    const external = signTxnFile(unsigned, { key: kp.publicKey }, kp.privateKeyPem);
    assert.equal((await relayClient(relay.origin).postTxn(recordId, external)).status, 201);
    await waitFor(() => landed.some((x) => x.prov === "sync" && x.files.includes(external.name)), 30_000, "sync did not land");
    await waitFor(() => processes.calls.length === 1, 2_000, "synced mention did not spawn");
    assert.equal(processes.calls[0]!.opts.env.ZETTEL_FILE, external.name);
    assert.equal(relay.postedNames.filter((name) => name === external.name).length, 1, "sync landing was pushed back");
  } finally {
    processes.closeAll();
    await host.stop();
    await relay.stop();
  }
});

test("dispatch: timeout writes the exact supervisor report into the summoning thread", { timeout: 30_000 }, async () => {
  const processes = processRecorder();
  const { host, heldRoot, keysRoot } = await bootDispatchHost("dispatch-timeout-", [runner("cc/foo", "timeout", 10)], {
    agentSpawn: processes.spawn,
  });
  try {
    const dir = await birthAndGrant(host.origin, heldRoot, keysRoot, ["nik/x", "cc/foo"]);
    const thread = await openThread(host.origin, dir, keysRoot);
    assert.equal((await postDoorTxn(host.origin, mentionFile(dir, "nik/x", thread, "cc/foo"))).status, 201);
    await waitFor(() => processes.calls[0]?.child.kills.includes("SIGTERM") === true, 2_000, "timeout did not send SIGTERM");
    await waitFor(() => {
      const { baseJson, txns } = readDir(dir);
      return readThreads(loadDoc(baseJson, txns)).find((x) => x.handle === thread)?.replies
        .some((reply) => reply.author === "cc/foo" && reply.text === AGENT_TIMEOUT_RECEIPT) === true;
    }, 2_000, "timeout report did not land");
    assert.equal(AGENT_TIMEOUT_RECEIPT, "this run reached its configured timeout and was sent SIGTERM");
  } finally {
    processes.closeAll();
    await host.stop();
  }
});

test("dispatch: live runner edits take effect and malformed edits retain the last-good table", { timeout: 30_000 }, async () => {
  const processes = processRecorder();
  const logs: string[] = [];
  const { host, configDir, heldRoot, keysRoot } = await bootDispatchHost("dispatch-live-", [runner("cc/foo", "A")], {
    agentSpawn: processes.spawn, log: (line) => { logs.push(line); },
  });
  try {
    const dir = await birthAndGrant(host.origin, heldRoot, keysRoot, ["nik/x", "cc/foo"]);
    const thread = await openThread(host.origin, dir, keysRoot);
    writeRunners(configDir, [runner("cc/foo", "B")]);
    assert.equal((await postDoorTxn(host.origin, mentionFile(dir, "nik/x", thread, "cc/foo"))).status, 201);
    await waitFor(() => processes.calls.length === 1, 2_000, "live runner edit did not take effect");
    assert.equal(processes.calls[0]!.args[0], "B");
    processes.calls[0]!.child.close();

    writeFileSync(runnersPath({ configDir }), "{not json");
    assert.equal((await postDoorTxn(host.origin, mentionFile(dir, "nik/x", thread, "cc/foo"))).status, 201);
    await waitFor(() => processes.calls.length === 2, 2_000, "last-good runner was not retained");
    assert.equal(processes.calls[1]!.args[0], "B");
    assert.ok(logs.some((line) => line.includes("runners.json")));
  } finally {
    processes.closeAll();
    await host.stop();
  }
});

test("staff: fresh config, live process, ledger rows, and record grants share one read-only snapshot", { timeout: 30_000 }, async () => {
  const processes = processRecorder();
  const resumable: RunnerEntry = {
    ...runner("cc/foo", "private argv"),
    resumeArgv: ["/usr/bin/false", "{session}", "{prompt}"],
  };
  const { host, configDir, stateDir, root, heldRoot, keysRoot } = await bootDispatchHost("staff-snapshot-", [resumable], {
    agentSpawn: processes.spawn,
    agentNow: () => Date.parse("2026-09-03T12:00:00.000Z"),
    agentRunId: () => "staff-run",
  });
  try {
    const unsigned = join(root, "scratch.zettel");
    mkdirSync(join(unsigned, "txns"), { recursive: true });
    writeFileSync(join(unsigned, "base.json"), '{"markOps":[],"runs":[],"v":1}');

    const dir = await birthAndGrant(host.origin, heldRoot, keysRoot, ["cc/foo"]);
    const thread = await openThread(host.origin, dir, keysRoot);
    assert.equal((await postDoorTxn(host.origin, mentionFile(dir, "julian", thread, "cc/foo"))).status, 201);
    await waitFor(() => processes.calls.length === 1, 2_000, "mention did not spawn");

    const active = await fetch(`${host.origin}/.well-known/zettel/staff`);
    assert.equal(active.status, 200);
    const snapshot = await active.json() as Record<string, unknown>;
    const documentView = await (await fetch(`${host.origin}/dispatch/doc`)).json() as { founder: string };
    assert.equal(documentView.founder, "julian");
    assert.deepEqual(snapshot.runners, [{
      seat: "cc/foo",
      machine: { repos: ["/tmp/scratch-only"], egress: "none" },
      hasResumeArgv: true,
    }]);
    assert.deepEqual(snapshot.running, [{
      seat: "cc/foo", pid: 2000, record: "dispatch", started: "2026-09-03T12:00:00.000Z",
    }]);
    assert.equal(JSON.stringify(snapshot).includes("private argv"), false, "argv never crosses the wire");
    assert.deepEqual((snapshot.records as { name: string; signed: boolean; founder?: string; granted?: string[]; revoked?: string[] }[])
      .find((record) => record.name === "scratch"), { name: "scratch", signed: false });
    assert.deepEqual((snapshot.records as { name: string; signed: boolean; founder?: string; granted?: string[]; revoked?: string[] }[])
      .find((record) => record.name === "dispatch"), {
        name: "dispatch", signed: true, founder: "julian", granted: ["cc/foo", "julian"], revoked: [],
      });

    processes.calls[0]!.child.close(7, "SIGTERM");
    const completed = await fetch(`${host.origin}/.well-known/zettel/staff`);
    const after = await completed.json() as { running: unknown[]; runs: Record<string, unknown>[] };
    assert.deepEqual(after.running, []);
    assert.deepEqual(after.runs.map(({ temperature, durationMs, code, signal, timedOut, logDir }) =>
      ({ temperature, durationMs, code, signal, timedOut, logDir })), [{
      temperature: "cold", durationMs: 0, code: 7, signal: "SIGTERM", timedOut: false,
      logDir: join(stateDir, "agent-runs", "staff-run"),
    }]);

    writeFileSync(join(stateDir, "agent-runs.jsonl"), Array.from({ length: 101 }, (_, id) => JSON.stringify({
      id, seat: "cc/foo", temperature: "cold", durationMs: id, code: 0, signal: null,
      timedOut: false, logDir: join(stateDir, "agent-runs", String(id)),
    })).join("\n") + "\n");
    const windowed = await (await fetch(`${host.origin}/.well-known/zettel/staff`)).json() as { runs: { id: number }[] };
    assert.equal(windowed.runs.length, 100);
    assert.deepEqual([windowed.runs[0]!.id, windowed.runs.at(-1)!.id], [1, 100]);

    writeFileSync(runnersPath({ configDir }), "{not json");
    assert.equal((await fetch(`${host.origin}/.well-known/zettel/staff`)).status, 503, "bad config must not become empty staff");
    writeRunners(configDir, [resumable]);
    writeFileSync(join(stateDir, "agent-runs.jsonl"), "{not json\n");
    assert.equal((await fetch(`${host.origin}/.well-known/zettel/staff`)).status, 503, "bad ledger must not become empty history");
  } finally {
    processes.closeAll();
    await host.stop();
  }
});

test("dispatch publishes branch working snapshots to existing and reconnecting event streams", { timeout: 30_000 }, async () => {
  const processes = processRecorder();
  const { host, heldRoot, keysRoot } = await bootDispatchHost("dispatch-working-", [runner()], { agentSpawn: processes.spawn });
  const abort = new AbortController();
  const readers: Promise<void>[] = [];
  const listen = async (): Promise<Record<string, unknown>[][]> => {
    const response = await fetch(`${host.origin}/dispatch/events`, { signal: abort.signal });
    const frames: Record<string, unknown>[][] = [];
    readers.push((async () => {
      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      while (true) {
        const { value, done } = await reader.read();
        if (done) return;
        buffer += decoder.decode(value, { stream: true });
        let end: number;
        while ((end = buffer.indexOf("\n\n")) !== -1) {
          const frame = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          if (!frame.startsWith("event: working\n")) continue;
          frames.push(JSON.parse(frame.split("\ndata: ")[1]!));
        }
      }
    })().catch((error) => { if (!abort.signal.aborted) throw error; }));
    return frames;
  };
  try {
    const dir = await birthAndGrant(host.origin, heldRoot, keysRoot, ["cc/foo"]);
    const thread = await openThread(host.origin, dir, keysRoot);
    const frames = await listen();
    const file = mentionFile(dir, "julian", thread, "cc/foo");
    assert.equal((await postDoorTxn(host.origin, file)).status, 201);
    await waitFor(() => frames.at(-1)?.length === 1, 2_000, "no live working snapshot");
    const loaded = readDir(dir);
    const root = readThreads(loadDoc(loaded.baseJson, loaded.txns)).find((row) => row.handle === thread)!.replies.at(-1)!.handle;
    assert.deepEqual(frames.at(-1)!.map(({ seat, thread, file, branch, reply }) => ({ seat, thread, file, branch, reply })),
      [{ seat: "cc/foo", thread, file: file.name, branch: root, reply: root }]);
    const reconnected = await listen();
    await waitFor(() => reconnected.at(-1)?.length === 1, 2_000, "reconnect lost working state");
    processes.calls[0]!.child.close();
    await waitFor(() => frames.at(-1)?.length === 0 && reconnected.at(-1)?.length === 0, 2_000, "exit left stale activity");
  } finally {
    abort.abort();
    await Promise.all(readers);
    processes.closeAll();
    await host.stop();
  }
});


test("availability stream remembers an unstaffed listener and notices staffing without a restart", { timeout: 15_000 }, async () => {
  const { host, heldRoot, keysRoot, configDir } = await bootDispatchHost("seat-availability-", []);
  const record = "availability";
  const seat = "cc/advisor";
  const observer = new AbortController();
  let observed = "";
  let drain: Promise<void> | undefined;
  const latest = (): { seat: string; available: boolean; lastListening?: number }[] | undefined => {
    const frames = [...observed.matchAll(/event: availability\ndata: ([^\n]+)\n\n/g)];
    return frames.length === 0 ? undefined : JSON.parse(frames.at(-1)![1]!);
  };
  try {
    birthAsPerson(heldRoot, keysRoot, record, "julian");
    introduceSeat(seat, "Answer test mentions", keysRoot);
    await grantAsPerson(host.origin, record, "julian", seat);
    const events = await fetch(`${host.origin}/${record}/events`, { signal: observer.signal });
    drain = (async () => {
      const reader = events.body!.getReader();
      const decoder = new TextDecoder();
      while (true) {
        const { value, done } = await reader.read();
        if (done) return;
        observed += decoder.decode(value, { stream: true });
      }
    })().catch(err => { if (!observer.signal.aborted) throw err; });
    await waitFor(() => latest() !== undefined, 1000, "missing initial availability");
    assert.deepEqual(latest(), []);
    const before = readDir(join(heldRoot, `${record}.zettel`)).txns.length;
    await mcpTool(host.origin, "zettel_wait", { record, seat, maxSeconds: 0.02 });
    await waitFor(() => latest()?.some(row => row.seat === seat && !row.available) ?? false,
      1000, "expiry did not explain the absent listener");
    assert.equal(typeof latest()?.[0]?.lastListening, "number");
    assert.deepEqual(await (await fetch(`${host.origin}/${record}/roster`)).json(), [], "away never claims live presence");
    const renewed = mcpTool(host.origin, "zettel_wait", { record, seat, maxSeconds: 0.2 });
    await waitFor(() => latest()?.some(row => row.seat === seat && row.available) ?? false, 1000, "renewal left stale absence");
    await renewed;
    await waitFor(() => latest()?.some(row => !row.available) ?? false, 1000, "renewed wait never expired");
    writeRunners(configDir, [runner(seat)]);
    await waitFor(() => latest()?.some(row => row.seat === seat && row.available) ?? false,
      3000, "hired runner still shown away");
    assert.equal(readDir(join(heldRoot, `${record}.zettel`)).txns.length, before, "availability writes no record history");
  } finally {
    observer.abort();
    await drain;
    await host.stop();
  }
});


test("a live rename keeps the relay subscription and lands its next fetch at the new folder", { timeout: 15000 }, async () => {
  const relay = await startRelay("rename-relay-");
  const { base, host, heldRoot, keysRoot } = await bootDispatchHost("rename-sync-", []);
  try {
    birthAsPerson(heldRoot, keysRoot, "before", "julian", { clear: true });
    const source = join(heldRoot, "before.zettel"), destination = join(heldRoot, "after.zettel");
    const { recordId } = JSON.parse(await mcpTool(host.origin, "zettel_share", { record: "before", relay: relay.origin }));
    const move = (body: unknown) => fetch(`${host.origin}/.well-known/zettel/record-move`, { method: "POST", body: JSON.stringify(body) });
    let token: string | undefined;
    for (let attempt = 0; attempt < 100; attempt++) {
      const response = await move({ action: "prepare", source, destination, recordId });
      const body = await response.json();
      if (response.ok) { token = body.token; break; }
      assert.match(body.error, /syncing|still finishing/);
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.ok(token, "the quiet sync finishes and permits Rename");
    renameSync(source, destination);
    const syncRoot = join(base, "sync"), binding = loadBinding(syncRoot, recordId)!;
    // The native move publishes host config atomically; saveBinding deliberately refuses to
    // change an existing path and is not the folder-move door.
    const bindingPath = join(syncRoot, `${recordId}.json`);
    writeFileSync(`${bindingPath}.tmp`, JSON.stringify({ ...binding, dir: destination }));
    renameSync(`${bindingPath}.tmp`, bindingPath);
    const finished = await move({ action: "finish", token });
    assert.equal(finished.status, 200, await finished.text());
    const bytes = readDir(destination), key = keyFor("julian", keysRoot);
    const external = signTxnFile(new Client("julian", bytes.baseJson, bytes.txns).append("From the other machine", "test/rename", 0), { key: key.publicKey }, key.privateKeyPem);
    assert.equal((await relayClient(relay.origin).postTxn(recordId, external)).status, 201);
    await waitFor(() => existsSync(join(destination, "txns", external.name)), 10000, "the existing relay subscription still used the old directory");
    assert.equal(existsSync(source), false, "sync must never recreate the retired directory");
    assert.ok(bodyReadings(loadDoc(readDir(destination).baseJson, readDir(destination).txns)).some(row => row.text.includes("other machine")));
  } finally { await host.stop(); await relay.stop(); }
});

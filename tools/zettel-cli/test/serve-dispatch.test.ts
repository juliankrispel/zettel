import { loadBinding } from "../src/sync-state.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { createServer, type Server } from "node:http";
import { Client, classifyCountForTests, loadDoc, recordIdOf, signTxnFile, type TxnFile } from "@zettel/collaboration";
import { relayHandlers } from "../src/relay-handlers.ts";
import { serveRoots, type RelayHandlers } from "../../butler/src/serve.ts";
import { relayClient } from "../src/relay-client.ts";
import { cmdServe, type ServeVerbOpts } from "../src/serve-verb.ts";
import { addRoot } from "../src/roots.ts";
import { readDir } from "../src/doc-io.ts";
import { hasKeyFor, introduceSeat, keyFor } from "../src/keystore.ts";
import { bodyReadings } from "../src/reading.ts";
import { birthAsPerson, clientAsPerson, grantAsPerson, postAsPerson, writeAsPerson } from "./person-doors.ts";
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

// A RUNNER ENTRY THAT WOULD HAVE MATCHED, as raw JSON.
//
// Written by hand rather than through `runners-config.ts`, which this slice deletes -- and kept in
// the suite on purpose, because it is what stops the tests below being vacuous. Nothing reads
// `runners.json` any more; before this task, a row like this was the difference between "a mention
// summoned a process" and "a mention was refused for having no runner", and a test with no row at
// all would have been green before the change and proved nothing. `argv[0]` is absolute and
// non-shell and `machine.repos` absolute, which is what the old strict reader demanded.
const runnerRow = (seat: string) => ({
  seat, argv: ["/usr/bin/false", "{prompt}"], timeoutMs: 60_000,
  machine: { repos: ["/tmp/scratch-only"], egress: "none" },
});

test("MCP wait: real HTTP presence, delivery, answer, cancellation and an unanswered turn that waits", { timeout: 30_000 }, async () => {
  const { host, heldRoot, keysRoot } = await bootDispatchHost("mcp-wait-", [runnerRow("cc/foo")]);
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
    // ROW 180: THERE IS NOTHING TO FALL BACK TO. `runners.json` names this exact seat, and an
    // absent listener used to make this mention spawn a process under that argv. The turn now
    // simply stays owed, and the next session to hold the seat is handed it -- which is the whole
    // of what "an agent is brought" means for an unanswered mention.
    const owed = JSON.parse(await mcpTool(host.origin, "zettel_wait", { record, seat, maxSeconds: 0 }));
    assert.equal(owed.event.lastText, "@cc/foo another question", "an unanswered turn waits for whoever holds the seat next");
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
  } finally { observer.abort(); await drain; await host.stop(); }
});

const writeRunners = (configDir: string, entries: readonly unknown[]): void => {
  mkdirSync(configDir, { recursive: true });
  // Written by path, not through `runners-config.ts`: this slice deletes that module.
  writeFileSync(join(configDir, "runners.json"), JSON.stringify(entries));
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
  runners: readonly unknown[] = [],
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

// ROW 180: NOTHING IS SPAWNED, EVER, AND THE PAGE SAYS THE SEAT'S OWN WORD (row 161).
//
// WHY THIS TEST CONFIGURES A RUNNER. Without a `runners.json` that WOULD have matched, "nothing
// was spawned" is vacuous: the pre-Task-3 code refused such a mention for "no runner" and never
// reached a spawn either, so the assertion would have been green before the change and proved
// nothing. The row below matches the mentioned seat exactly, the record is signed and the seat IS
// granted, and no session holds the seat -- which is precisely the shape that used to summon a
// process. Measured red-first on this file: before the change the run directory held one entry and
// the availability frame reported `cc/away` available.
//
// AND WHY THERE IS NO FAKE SPAWN. `ServeVerbOpts` no longer carries an injection seam, so the
// absence asserted here is the absence of a REAL child. The supervisor leaves a trace either way
// -- it mkdirs a per-run directory under `stateDir/agent-runs` and appends `agent-runs.jsonl`
// before and after the child, on the failure path too -- so an empty run directory is the honest
// observable for "no process was ever started".
test("a mention of a seat with no live session spawns nothing and says the seat's own word", { timeout: 30_000 }, async () => {
  const logs: string[] = [];
  const { host, stateDir, heldRoot, keysRoot } = await bootDispatchHost(
    "no-spawn-", [runnerRow("cc/away")], { log: (line) => { logs.push(line); } },
  );
  const observer = new AbortController();
  let observed = "";
  let drain: Promise<void> | undefined;
  const latest = (): { seat: string; available: boolean; lastListening?: number }[] | undefined => {
    const frames = [...observed.matchAll(/event: availability\ndata: ([^\n]+)\n\n/g)];
    return frames.length === 0 ? undefined : JSON.parse(frames.at(-1)![1]!);
  };
  try {
    const dir = await birthAndGrant(host.origin, heldRoot, keysRoot, ["nik/x", "cc/away"]);
    const thread = await openThread(host.origin, dir, keysRoot);
    const events = await fetch(`${host.origin}/dispatch/events`, { signal: observer.signal });
    drain = (async () => {
      const reader = events.body!.getReader();
      const decoder = new TextDecoder();
      while (true) {
        const { value, done } = await reader.read();
        if (done) return;
        observed += decoder.decode(value, { stream: true });
      }
    })().catch((err) => { if (!observer.signal.aborted) throw err; });
    await waitFor(() => latest() !== undefined, 2_000, "missing initial availability");

    const file = mentionFile(dir, "nik/x", thread, "cc/away");
    assert.equal((await postDoorTxn(host.origin, file)).status, 201);
    await waitFor(() => logs.some((line) => line.startsWith(`dispatch: ${file.name} `)),
      2_000, "the mention was never reported at all");

    assert.deepEqual(readdirSync(join(stateDir, "agent-runs")), [], "nothing may be spawned");
    assert.equal(existsSync(join(stateDir, "agent-runs.jsonl")), false, "no run may reach the ledger");

    const line = logs.find((l) => l.startsWith(`dispatch: ${file.name} `))!;
    assert.match(line, /mentioned=\["cc\/away"\]/, "the mention is still said out loud");
    assert.match(line, /listening=\[\]/, "listening is the only positive path, and nobody was");
    assert.doesNotMatch(line, /runner/, "a runner is not a thing any more");
    assert.doesNotMatch(line, /dispatches=/, "nothing is dispatched");

    // ROW 161: the page's own absence word comes from the availability rows. A configured runner
    // used to be injected there as `available: true`, which made an absent seat read as present.
    const rows = latest() ?? [];
    assert.equal(rows.some((row) => row.seat === "cc/away"), false,
      "a seat that never listened has no availability row, so the page says its absence word");
  } finally {
    observer.abort();
    await drain;
    await host.stop();
  }
});

// THE FACT ABOUT A MENTION THAT OUTLIVES THE RUNNER (board row 180): a seat does not mention
// itself awake. It is not about a process, and a person watching a terminal wondering why an agent
// stayed quiet needs it said out loud -- which is why the reporter survives the dispatch consumer
// it used to be.
//
// `no thread` is the other surviving fact and is NOT covered here: a mention only ever reaches the
// record as a reply `object`, and a reply is by construction inside a thread, so no door in this
// suite can mint the shape. Today it is covered by `dispatch.test.ts`'s unit tests over
// `decideDispatch`, which this slice deletes; say so rather than pretend the served path pins it.
test("a transaction does not mention its own author awake", { timeout: 30_000 }, async () => {
  const logs: string[] = [];
  const { host, heldRoot, keysRoot } = await bootDispatchHost("mention-facts-", [], {
    log: (line) => { logs.push(line); },
  });
  try {
    const dir = await birthAndGrant(host.origin, heldRoot, keysRoot, ["cc/foo"]);
    const thread = await openThread(host.origin, dir, keysRoot);
    const own = mentionFile(dir, "cc/foo", thread, "cc/foo");
    assert.equal((await postDoorTxn(host.origin, own)).status, 201);
    await waitFor(
      () => logs.includes(`dispatch: ${own.name} mentioned=["cc/foo"] listening=[] refusals=[{"seat":"cc/foo","reason":"author-skip"}]`),
      2_000, "a transaction that mentions its own author said something else",
    );
  } finally {
    await host.stop();
  }
});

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
  const { host, heldRoot, keysRoot } = await bootDispatchHost("dispatch-fold-", [], {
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
  const { host, heldRoot, keysRoot } = await bootDispatchHost("dispatch-fold-hit-", [], {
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

test("dispatch: a malformed landed file still prints its one honest decision line", { timeout: 30_000 }, async () => {
  const relay = await startRelay("dispatch-malformed-relay-");
  const logs: string[] = [];
  let corruptSyncedFile = false;
  const { host, keysRoot, heldRoot } = await bootDispatchHost("dispatch-malformed-", [], {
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
      () => logs.includes(`dispatch: ${external.name} mentioned=[] listening=[] refusals=[] error="malformed transaction"`),
      2_000, "malformed landed file stayed silent",
    );
  } finally {
    await host.stop();
    await relay.stop();
  }
});

// The SYNC arm still reaches the mention reporter -- a mention that arrived from another machine
// is said out loud here exactly like one posted at this host's own door -- and the outbound push
// still does NOT fire for it, which is the provenance gate this scene has always been about. What
// is gone is the spawn at the end of it: a configured runner (`runnerRow` below) no longer turns
// this landing into a process.
test("dispatch: a synced mention is reported on the sync arm while outbound sync stays door-only", { timeout: 60_000 }, async () => {
  const relay = await startRelay("dispatch-sync-relay-");
  const logs: string[] = [];
  const landed: { readonly files: readonly string[]; readonly prov: Provenance }[] = [];
  const { host, keysRoot, heldRoot } = await bootDispatchHost("dispatch-sync-", [runnerRow("cc/foo")], {
    log: (line) => { logs.push(line); },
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
    await waitFor(
      () => logs.includes(`dispatch: ${external.name} mentioned=["cc/foo"] listening=[] refusals=[]`),
      2_000, "the synced mention was never reported",
    );
    assert.equal(relay.postedNames.filter((name) => name === external.name).length, 1, "sync landing was pushed back");
  } finally {
    await host.stop();
    await relay.stop();
  }
});

// THE STAFF READING, NARROWED (board row 180). The endpoint survives because the `@` menu reads
// its seat list from it and the margin polls it, so this asserts the two things that matter now:
// it still answers 200 with the keys the browser's own validator requires, and what it offers is
// the seats this host has been INTRODUCED to -- never a configured runner, even with a
// `runners.json` sitting right there naming one.
//
// `runners` IS ASSERTED ABSENT, not empty (board row 180's UI half, 2026-09-28). It was sent as an
// empty array while `staff-model.ts`'s `snapshotOf` still required the key; that validator was
// narrowed with the page it validated for, so there is no longer a runner table to publish at all.
// `records` IS STILL SENT, empty: the margin's own poll parses that key, and the grant listing that
// used to fill it went with the staff page.
test("staff: the reading offers introduced seats, never a configured runner", { timeout: 30_000 }, async () => {
  const { host, stateDir, keysRoot } = await bootDispatchHost("staff-snapshot-", [runnerRow("cc/hired")]);
  try {
    introduceSeat("cc/brought", "Answer mentions in this record", keysRoot);
    const active = await fetch(`${host.origin}/.well-known/zettel/staff`);
    assert.equal(active.status, 200);
    const snapshot = await active.json() as Record<string, unknown>;
    assert.equal("runners" in snapshot, false, "there is no runner table to publish any more");
    assert.deepEqual(snapshot.records, []);
    assert.deepEqual(snapshot.running, []);
    assert.deepEqual(snapshot.runs, []);
    assert.deepEqual(snapshot.introduced, [{ seat: "cc/brought", purpose: "Answer mentions in this record" }]);
    assert.equal("hiring" in snapshot, false, "there is no hire door on the machine to advertise");
    assert.equal(JSON.stringify(snapshot).includes("cc/hired"), false, "runners.json never reaches the wire");

    // The ledger is still read, so it is still the one thing that can make this route refuse --
    // a broken history must not read as an empty one.
    writeFileSync(join(stateDir, "agent-runs.jsonl"), "{not json\n");
    assert.equal((await fetch(`${host.origin}/.well-known/zettel/staff`)).status, 503, "bad ledger must not become empty history");
  } finally {
    await host.stop();
  }
});

test("availability stream remembers an unstaffed listener, and a configured runner never claims presence", { timeout: 15_000 }, async () => {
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
    // ROW 180: a `runners.json` entry for this exact seat used to be folded into these rows as
    // `available: true`, which made an absent seat read as present. Configuring one now changes
    // nothing at all -- the rows say listening, or they say away.
    writeRunners(configDir, [runnerRow(seat)]);
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(latest()?.some(row => row.seat === seat && row.available), false,
      "a configured runner must not claim presence it does not have");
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

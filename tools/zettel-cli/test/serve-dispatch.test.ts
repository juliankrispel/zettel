import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { createServer, type Server } from "node:http";
import { Client, mintKeypair, recordIdOf, signTxnFile, type TxnFile } from "@zettel/collaboration";
import { relayHandlers } from "../src/relay-handlers.ts";
import { serveRoots, type RelayHandlers } from "../../butler/src/serve.ts";
import { relayClient } from "../src/relay-client.ts";
import { cmdServe, type ServeVerbOpts } from "../src/serve-verb.ts";
import { addRoot } from "../src/roots.ts";
import { readDir } from "../src/doc-io.ts";
import { keyFor } from "../src/keystore.ts";
import { runnersPath } from "../src/runners-config.ts";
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
      const birthReceipt = JSON.parse(await mcpTool(host.origin, "zettel_create_record", { name: "dispatch", seat: "julian", clear: true })) as
        { readonly custody: string };
      assert.equal(birthReceipt.custody, "held");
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

// ================================================================================================
// TASK 7: THE DISPATCH CONSUMER, WIRED AND PROVED END TO END.
//
// Task 6 proved the `onLanded` bell rings for both a door write and a synced fetch, with a stub
// consumer. This section proves the actual payoff: a mention landing for a homed seat POSTs a
// real wake to that seat's runner -- for a local door write AND a synced arrival alike -- live-
// reconfigurable, never spawning, and never at the cost of the write itself.
//
// A seat is "homed" here purely as `hasKeyFor(seat, keysRoot)` -- a LOCAL keystore fact,
// independent of whether that seat is authorized (granted) to WRITE in the record's trust chain.
// Every fixture below keeps those two questions separate: a seat that only ever gets MENTIONED
// (cc/foo, ccleaner/bot, in most gates) needs a keystore entry (`keyFor`) but never a grant; a
// seat that AUTHORS a txn (nik/x always; cc/foo once, for the author-skip gate) needs a grant
// (`zettel_grant`) so its write is chain-valid, and that grant's default key IS `keyFor(seat,
// keysRoot)` -- so an authoring seat ends up homed at this host as a side effect, which no gate
// below depends on.
// ================================================================================================

/** The fake webhook server `runners.json` points at -- records every wake it receives, in the
 *  exact shape `postWake` posts: `{recordId, record, seat, file, seq}`. */
const webhookRecorder = async (): Promise<{
  readonly url: string;
  readonly wakes: readonly Record<string, unknown>[];
  readonly stop: () => Promise<void>;
}> => {
  const wakes: Record<string, unknown>[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => { wakes.push(JSON.parse(body) as Record<string, unknown>); res.end("ok"); });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/wake`,
    wakes,
    stop: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
};

/** A server that accepts every connection and never answers -- the fixture the "never blocks the
 *  write" gate points a runner at. `postWake`'s own bounded timeout is what eventually gives up
 *  on it; this test never waits for that timeout, only for the WRITE to complete promptly. */
const hungRecorder = async (): Promise<{ readonly url: string; readonly stop: () => Promise<void> }> => {
  const server = createServer(() => { /* never respond -- the connection just sits open */ });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/wake`,
    stop: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
};

const writeRunners = (
  configDir: string, entries: readonly { readonly prefix: string; readonly url: string }[],
): void => {
  mkdirSync(configDir, { recursive: true });
  writeFileSync(runnersPath({ configDir }), JSON.stringify(entries));
};

/** Poll a condition rather than waiting on a fixed timer -- an already-true condition returns
 *  immediately, and this only ever waits as long as the real async work (an HTTP round-trip on
 *  loopback) actually takes. */
const waitFor = async (check: () => boolean, timeoutMs: number, label: string): Promise<void> => {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error(label);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};

/** Boots a `cmdServe` host over fresh temp roots, with `runners.json` already in place at
 *  `configDir` -- the SAME directory `addRoot` writes `roots.json` into, mirroring real usage
 *  (one config directory per host). `overrides` reaches straight into the `cmdServe` call, for
 *  gates that need their own `log`, `onLandedObserved`, or `onSyncDone`. */
const bootDispatchHost = async (
  label: string,
  runners: readonly { readonly prefix: string; readonly url: string }[],
  overrides: Partial<ServeVerbOpts> = {},
): Promise<{
  readonly base: string;
  readonly host: Awaited<ReturnType<typeof cmdServe>>;
  readonly configDir: string;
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
  const syncRoot = join(base, "sync");
  const staticDir = join(base, "static");
  mkdirSync(staticDir, { recursive: true });
  writeFileSync(join(staticDir, "index.html"), "<!doctype html><title>newsprint</title>");
  const host = await cmdServe({
    configDir, stateDir: join(base, "state"), staticDir,
    heldRoot, keysRoot, syncRoot, noBrowser: true, log: () => {},
    // Port 0 ALWAYS in tests: node runs test files concurrently, and an unpinned fixture would
    // claim the real default (9388) — colliding with sibling suites and with any live host on
    // the developer's machine (and, worse, ADOPTING one — Task 4). See the plan's global rule.
    port: 0,
    ...overrides,
  });
  return { base, host, configDir, keysRoot, heldRoot };
};

/** Births the "dispatch" record as julian (founder), grants each of `grantees` a key HOMED AT
 *  THIS HOST (the default `zettel_grant` key is `keyFor(grantee, keysRoot)`), and returns the
 *  record's directory. */
const birthAndGrant = async (origin: string, heldRoot: string, grantees: readonly string[]): Promise<string> => {
  const receipt = JSON.parse(await mcpTool(origin, "zettel_create_record", { name: "dispatch", seat: "julian", clear: true })) as
    { readonly custody: string };
  assert.equal(receipt.custody, "held");
  for (const grantee of grantees) {
    await mcpTool(origin, "zettel_grant", { record: "dispatch", seat: "julian", grantee });
  }
  return join(heldRoot, "dispatch.zettel");
};

/** A body block plus an open thread on it, both authored by julian -- the anchor every mention
 *  fixture below replies into. Returns the thread's own handle, directly reusable by a FRESH
 *  `Client` built from the same doc (mirrors `zettel_comment`'s own `c.comment()` -> `c.replyMarkdown()`
 *  handoff, mcp-tools.ts). */
const openThread = async (origin: string): Promise<string> => {
  const appended = JSON.parse(await mcpTool(origin, "zettel_append", { record: "dispatch", markdown: "hello", seat: "julian" })) as
    { readonly appended: readonly string[] };
  const commented = JSON.parse(await mcpTool(origin, "zettel_comment", {
    record: "dispatch", handle: appended.appended[0], text: "thread start", seat: "julian",
  })) as { readonly thread: string };
  return commented.thread;
};

/** An unsigned (tv:0) reply into `thread`, authored by `author`, whose ONLY content is a mention
 *  of `mentionedSeat` -- built through `Client.replyBlocks`'s structural `objects` param (comments.ts),
 *  never through markdown `@` parsing, which gates a mention on the seat already being "present in
 *  the doc" (`seatsInDoc`) -- a constraint these fixtures deliberately do not want to carry. This
 *  is exactly the run shape `mentionedSeats` (marginalia/mentions.ts) walks: an inline-object run,
 *  `objectType: "mention"`, `props.seat`. */
const mentionFile = (dir: string, author: string, thread: string, mentionedSeat: string, door: string): TxnFile => {
  const grown = readDir(dir);
  const c = new Client(author, grown.baseJson, grown.txns);
  return c.replyBlocks(thread, [{ text: "", spans: [], objects: [{ offset: 0, seat: mentionedSeat }] }], door);
};

const postDoorTxn = (origin: string, record: string, file: TxnFile): Promise<Response> =>
  fetch(`${origin}/${record}/txn?name=${encodeURIComponent(file.name)}`, { method: "POST", body: file.json });

const wakeMatches = (
  wake: Record<string, unknown>, expected: { readonly recordId: string | null; readonly record: string; readonly seat: string; readonly file: string },
): void => {
  assert.equal(wake["recordId"], expected.recordId);
  assert.equal(wake["record"], expected.record);
  assert.equal(wake["seat"], expected.seat);
  assert.equal(wake["file"], expected.file);
  assert.equal(typeof wake["seq"], "number", "wake.seq must be a number");
};

test("dispatch: the scene — a local door write authored by nik/x mentioning cc/foo posts one wake", { timeout: 30_000 }, async () => {
  const recorder = await webhookRecorder();
  const { host, keysRoot, heldRoot } = await bootDispatchHost("dispatch-scene-", [{ prefix: "cc/", url: recorder.url }]);
  try {
    keyFor("cc/foo", keysRoot); // homed: this host holds a key for the MENTIONED seat
    const dir = await birthAndGrant(host.origin, heldRoot, ["nik/x"]);
    const recordId = recordIdOf(readDir(dir).txns);
    const thread = await openThread(host.origin);
    const file = mentionFile(dir, "nik/x", thread, "cc/foo", "test/dispatch");
    const post = await postDoorTxn(host.origin, "dispatch", file);
    assert.equal(post.status, 201, await post.text());
    await waitFor(() => recorder.wakes.length === 1, 10_000, "the recorder never received a wake");
    wakeMatches(recorder.wakes[0]!, { recordId, record: "dispatch", seat: "cc/foo", file: file.name });
  } finally {
    await host.stop();
    await recorder.stop();
  }
});

test("dispatch: fires always — two identical local writes post two wakes", { timeout: 30_000 }, async () => {
  const recorder = await webhookRecorder();
  const { host, keysRoot, heldRoot } = await bootDispatchHost("dispatch-fires-", [{ prefix: "cc/", url: recorder.url }]);
  try {
    keyFor("cc/foo", keysRoot);
    const dir = await birthAndGrant(host.origin, heldRoot, ["nik/x"]);
    const thread = await openThread(host.origin);
    for (let i = 0; i < 2; i++) {
      const file = mentionFile(dir, "nik/x", thread, "cc/foo", "test/dispatch");
      const post = await postDoorTxn(host.origin, "dispatch", file);
      assert.equal(post.status, 201, await post.text());
    }
    await waitFor(() => recorder.wakes.length === 2, 10_000, "the recorder never received both wakes");
    assert.equal(recorder.wakes.length, 2, "no host-side suppression: identical mentions fire every time");
  } finally {
    await host.stop();
    await recorder.stop();
  }
});

test("dispatch: whole-segment — a mention of ccleaner/bot never matches the cc/ runner", { timeout: 30_000 }, async () => {
  const recorder = await webhookRecorder();
  const { host, keysRoot, heldRoot } = await bootDispatchHost("dispatch-segment-", [{ prefix: "cc/", url: recorder.url }]);
  try {
    keyFor("ccleaner/bot", keysRoot); // homed -- so a false positive here would be the segment bug, not the homed check
    const dir = await birthAndGrant(host.origin, heldRoot, ["nik/x"]);
    const thread = await openThread(host.origin);
    const file = mentionFile(dir, "nik/x", thread, "ccleaner/bot", "test/dispatch");
    const post = await postDoorTxn(host.origin, "dispatch", file);
    assert.equal(post.status, 201, await post.text());
    // The dispatch decision runs SYNCHRONOUSLY inside the door handler, before this response was
    // sent -- by the time `postDoorTxn` resolves, `decideDispatch` has already run to completion.
    // A short grace window still guards against a wake arriving from a mistaken async path.
    await new Promise((resolve) => setTimeout(resolve, 250));
    assert.equal(recorder.wakes.length, 0, "ccleaner/bot must never match the cc/ runner prefix");
  } finally {
    await host.stop();
    await recorder.stop();
  }
});

test("dispatch: never blocks the write — a hung runner endpoint does not delay or fail the door write", { timeout: 30_000 }, async () => {
  const hung = await hungRecorder();
  const { host, keysRoot, heldRoot } = await bootDispatchHost("dispatch-hung-", [{ prefix: "cc/", url: hung.url }]);
  try {
    keyFor("cc/foo", keysRoot);
    const dir = await birthAndGrant(host.origin, heldRoot, ["nik/x"]);
    const thread = await openThread(host.origin);
    const file = mentionFile(dir, "nik/x", thread, "cc/foo", "test/dispatch");
    const startedAt = Date.now();
    const post = await postDoorTxn(host.origin, "dispatch", file);
    const elapsedMs = Date.now() - startedAt;
    assert.equal(post.status, 201, await post.text());
    assert.ok(elapsedMs < 1000, `the write waited ${elapsedMs}ms on a hung runner endpoint -- it must never wait at all`);
    assert.ok(existsSync(join(dir, "txns", file.name)), "the record must hold the txn regardless of the runner's own health");
  } finally {
    await host.stop();
    await hung.stop();
  }
});

test("dispatch: never spawns — a dispatch round touches no child_process call", { timeout: 30_000 }, async () => {
  // `require`, not the frozen ESM namespace import: Node's builtin `child_process` module
  // exports (reached this way) are an ordinary mutable object, unlike an `import * as` binding
  // (which the ECMAScript spec makes read-only) -- and a fresh `import("node:child_process")`
  // observes the SAME patched functions, since both views share the underlying CJS exports
  // object. Restored in `finally` regardless of outcome, so a failure here never leaks into
  // another test in this file.
  const require = createRequire(import.meta.url);
  const cp = require("node:child_process") as Record<string, (...args: unknown[]) => unknown>;
  const originals: Record<string, (...args: unknown[]) => unknown> = {};
  const calls: string[] = [];
  for (const name of ["spawn", "spawnSync", "exec", "execFile", "execFileSync", "fork"]) {
    originals[name] = cp[name]!;
    cp[name] = (...args: unknown[]) => { calls.push(name); throw new Error(`${name} must never be called by the dispatch consumer: ${JSON.stringify(args)}`); };
  }
  try {
    const recorder = await webhookRecorder();
    const { host, keysRoot, heldRoot } = await bootDispatchHost("dispatch-nospawn-", [{ prefix: "cc/", url: recorder.url }]);
    try {
      keyFor("cc/foo", keysRoot);
      const dir = await birthAndGrant(host.origin, heldRoot, ["nik/x"]);
      const thread = await openThread(host.origin);
      const file = mentionFile(dir, "nik/x", thread, "cc/foo", "test/dispatch");
      const post = await postDoorTxn(host.origin, "dispatch", file);
      assert.equal(post.status, 201, await post.text());
      await waitFor(() => recorder.wakes.length === 1, 10_000, "the recorder never received a wake");
    } finally {
      await host.stop();
      await recorder.stop();
    }
    assert.deepEqual(calls, [], "the host must summon over HTTP only -- it must never spawn a process");
  } finally {
    for (const [name, fn] of Object.entries(originals)) cp[name] = fn;
  }
});

test("dispatch: synced-arrival dispatches (redline-4) — a fetched mention posts a wake, not only a local write", { timeout: 60_000 }, async () => {
  const relay = await startRelay("dispatch-sync-relay-");
  const recorder = await webhookRecorder();
  const landed: { readonly files: readonly string[]; readonly prov: Provenance }[] = [];
  const { host, keysRoot, heldRoot } = await bootDispatchHost(
    "dispatch-sync-", [{ prefix: "cc/", url: recorder.url }],
    { onLandedObserved: (_dir, files, prov) => { landed.push({ files, prov }); } },
  );
  try {
    keyFor("cc/foo", keysRoot);
    const dir = await birthAndGrant(host.origin, heldRoot, ["nik/x"]);
    const thread = await openThread(host.origin);

    const shareReceipt = JSON.parse(await mcpTool(host.origin, "zettel_share", { record: "dispatch", relay: relay.origin })) as
      { readonly recordId: string };
    const recordId = shareReceipt.recordId;

    // Built and signed with nik/x's OWN keystore key (already granted above) but injected
    // DIRECTLY onto the relay, bypassing this host's own door entirely -- exactly the shape a
    // second device's already-pushed write would arrive in.
    const unsigned = mentionFile(dir, "nik/x", thread, "cc/foo", "test/dispatch");
    const kp = keyFor("nik/x", keysRoot);
    const external = signTxnFile(unsigned, { key: kp.publicKey }, kp.privateKeyPem);
    const injected = await relayClient(relay.origin).postTxn(recordId, { name: external.name, json: external.json });
    assert.equal(injected.status, 201, JSON.stringify(injected.body));

    await waitFor(
      () => landed.some((l) => l.prov === "sync" && l.files.includes(external.name)),
      30_000, "the synced fetch never rang onLanded(..., \"sync\")",
    );
    await waitFor(() => recorder.wakes.length === 1, 10_000, "the recorder never received the synced arrival's wake");
    wakeMatches(recorder.wakes[0]!, { recordId, record: "dispatch", seat: "cc/foo", file: external.name });
  } finally {
    await host.stop();
    await relay.stop();
    await recorder.stop();
  }
});

test("dispatch: author-skip on the synced arm — a fetched self-mention posts no wake", { timeout: 60_000 }, async () => {
  const relay = await startRelay("dispatch-sync-authorskip-");
  const recorder = await webhookRecorder();
  const landed: { readonly files: readonly string[]; readonly prov: Provenance }[] = [];
  const { host, keysRoot, heldRoot } = await bootDispatchHost(
    "dispatch-sync-authorskip-", [{ prefix: "cc/", url: recorder.url }],
    { onLandedObserved: (_dir, files, prov) => { landed.push({ files, prov }); } },
  );
  try {
    // cc/foo AUTHORS this one, so it needs its own granted (and, incidentally, host-homed) key.
    const dir = await birthAndGrant(host.origin, heldRoot, ["cc/foo"]);
    const thread = await openThread(host.origin);

    const shareReceipt = JSON.parse(await mcpTool(host.origin, "zettel_share", { record: "dispatch", relay: relay.origin })) as
      { readonly recordId: string };
    const recordId = shareReceipt.recordId;

    const unsigned = mentionFile(dir, "cc/foo", thread, "cc/foo", "test/dispatch");
    const kp = keyFor("cc/foo", keysRoot);
    const external = signTxnFile(unsigned, { key: kp.publicKey }, kp.privateKeyPem);
    const injected = await relayClient(relay.origin).postTxn(recordId, { name: external.name, json: external.json });
    assert.equal(injected.status, 201, JSON.stringify(injected.body));

    await waitFor(
      () => landed.some((l) => l.prov === "sync" && l.files.includes(external.name)),
      30_000, "the synced fetch never rang onLanded(..., \"sync\")",
    );
    await new Promise((resolve) => setTimeout(resolve, 250)); // grace window, see the segment gate's own comment
    assert.equal(recorder.wakes.length, 0, "a txn never summons its own author, door or sync alike");
  } finally {
    await host.stop();
    await relay.stop();
    await recorder.stop();
  }
});

test("dispatch: homed-seat on the synced arm — a fetched mention of an un-homed seat posts no wake", { timeout: 60_000 }, async () => {
  const relay = await startRelay("dispatch-sync-homed-");
  const recorder = await webhookRecorder();
  const landed: { readonly files: readonly string[]; readonly prov: Provenance }[] = [];
  const { host, keysRoot, heldRoot } = await bootDispatchHost(
    "dispatch-sync-homed-", [{ prefix: "cc/", url: recorder.url }],
    { onLandedObserved: (_dir, files, prov) => { landed.push({ files, prov }); } },
  );
  try {
    // nik/x authors and is granted (homed as a side effect); cc/foo is MENTIONED but never
    // granted, never minted at this host -- `hasKeyFor("cc/foo", keysRoot)` stays false.
    const dir = await birthAndGrant(host.origin, heldRoot, ["nik/x"]);
    const thread = await openThread(host.origin);

    const shareReceipt = JSON.parse(await mcpTool(host.origin, "zettel_share", { record: "dispatch", relay: relay.origin })) as
      { readonly recordId: string };
    const recordId = shareReceipt.recordId;

    const unsigned = mentionFile(dir, "nik/x", thread, "cc/foo", "test/dispatch");
    const kp = keyFor("nik/x", keysRoot);
    const external = signTxnFile(unsigned, { key: kp.publicKey }, kp.privateKeyPem);
    const injected = await relayClient(relay.origin).postTxn(recordId, { name: external.name, json: external.json });
    assert.equal(injected.status, 201, JSON.stringify(injected.body));

    await waitFor(
      () => landed.some((l) => l.prov === "sync" && l.files.includes(external.name)),
      30_000, "the synced fetch never rang onLanded(..., \"sync\")",
    );
    await new Promise((resolve) => setTimeout(resolve, 250)); // grace window, see the segment gate's own comment
    assert.equal(recorder.wakes.length, 0, "a signed record's mention of an un-homed seat must never summon");
  } finally {
    await host.stop();
    await relay.stop();
    await recorder.stop();
  }
});

test("dispatch: live config — runners.json edited after boot takes effect without a restart, and survives corruption", { timeout: 30_000 }, async () => {
  const recorderA = await webhookRecorder();
  const recorderB = await webhookRecorder();
  const logs: string[] = [];
  const { host, configDir, keysRoot, heldRoot } = await bootDispatchHost(
    "dispatch-liveconfig-", [{ prefix: "cc/", url: recorderA.url }],
    { log: (line) => { logs.push(line); } },
  );
  try {
    keyFor("cc/foo", keysRoot);
    const dir = await birthAndGrant(host.origin, heldRoot, ["nik/x"]);
    const thread = await openThread(host.origin);

    // EDITED AFTER BOOT, no restart: the very next write must dispatch to the NEW url.
    writeRunners(configDir, [{ prefix: "cc/", url: recorderB.url }]);
    const file1 = mentionFile(dir, "nik/x", thread, "cc/foo", "test/dispatch");
    const post1 = await postDoorTxn(host.origin, "dispatch", file1);
    assert.equal(post1.status, 201, await post1.text());
    await waitFor(() => recorderB.wakes.length === 1, 10_000, "the live-edited runners table never took effect");
    assert.equal(recorderA.wakes.length, 0, "the OLD url must never have been used for this write");

    // CORRUPTED: the next write must keep dispatching against the LAST-GOOD table (recorderB),
    // and must log rather than crash the host.
    writeFileSync(runnersPath({ configDir }), "{not json");
    const file2 = mentionFile(dir, "nik/x", thread, "cc/foo", "test/dispatch");
    const post2 = await postDoorTxn(host.origin, "dispatch", file2);
    assert.equal(post2.status, 201, await post2.text());
    await waitFor(() => recorderB.wakes.length === 2, 10_000, "a corrupted runners.json must fall back to the last-good table, not silently drop dispatch");
    assert.ok(logs.some((l) => l.includes("runners.json")), "a corrupted runners.json must be logged, not silently swallowed");
  } finally {
    await host.stop();
    await recorderA.stop();
    await recorderB.stop();
  }
});

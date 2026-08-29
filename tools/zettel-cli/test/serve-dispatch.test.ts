import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { Client, signTxnFile } from "@zettel/collaboration";
import { relayHandlers } from "../src/relay-handlers.ts";
import { serveRoots, type RelayHandlers } from "../../butler/src/serve.ts";
import { relayClient } from "../src/relay-client.ts";
import { cmdServe } from "../src/serve-verb.ts";
import { addRoot } from "../src/roots.ts";
import { readDir } from "../src/doc-io.ts";
import { keyFor } from "../src/keystore.ts";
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
        onLandedObserved: (dir, files, prov) => { landed.push({ files, prov }); watcher.poke(); },
        onPushObserved: (dir) => { pushed.push(dir); watcher.poke(); },
        // Pokes the watcher once per completed sync round -- the ONLY event correlated with
        // `relay.postedNames` actually changing (a push's own HTTP round-trip finishes strictly
        // inside a `syncOnce` call, well after `onPushObserved` merely QUEUED it): without this,
        // `waitUntil`'s condition can become true with no poke left to notice, and the wait hangs
        // to its timeout even though the underlying state is already correct.
        onSyncDone: () => { watcher.poke(); },
      });

      // BIRTH (signed by default -- `keysRoot` is configured) AND SHARE. Birth itself never
      // rings `onLanded` (`custody.ts`'s `birth` calls `writeTxn` directly, not `writeAtDoor`),
      // and `zettel_share` only pushes what ALREADY landed locally -- neither step should add to
      // `landed` at all, which the assertions below (exact provenance match) would catch if wrong.
      const birthReceipt = JSON.parse(await mcpTool(host.origin, "zettel_create_record", { name: "dispatch", seat: "julian" })) as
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

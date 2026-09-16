import { test } from "node:test";
import assert from "node:assert/strict";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { doc as emptyDocOf, serialize } from "@zettel/model";
import {
  Client, classifyRecord, docDigest, hashOf, loadDoc, mintKeypair, rangeEnd,
  signTxnFile, type TxnFile,
} from "@zettel/collaboration";
import { relayHandlers } from "../src/relay-handlers.ts";
import { serveRoots } from "../../butler/src/serve.ts";
import { relayClient } from "../src/relay-client.ts";
import { syncOnce, collisionSentence, type SyncReport } from "../src/sync-engine.ts";
import type { SyncBinding } from "../src/sync-state.ts";
import { readDir } from "../src/doc-io.ts";
import { readRecord } from "../src/read-record.ts";
import { viewsOf } from "../src/epoch-keys.ts";
import { cmdServe } from "../src/serve-verb.ts";
import { addRoot } from "../src/roots.ts";
import { loadBinding, saveBinding } from "../src/sync-state.ts";
import { birthAsPerson } from "./person-doors.ts";

// TASK 8 (spec §1, §9): the adversarial tracer. The spec's own scene, end to end against a real
// in-process relay and real `cmdServe` hosts on localhost, plus the three adversarial arms. Every
// helper below is a LOCAL reproduction of a pattern already proven in this suite (sync-engine.test.ts's
// own fixtures + in-process relay; mcp-tools.test.ts's own `hostRoots`/MCP-over-HTTP helpers) —
// reused verbatim in shape, never imported across test files, per this task's own brief.
//
// THE DOORBELL, NAMED ONCE: an MCP write (`zettel_append` etc., `writeAtDoor`) lands a txn file
// locally but NEVER pushes to a relay on its own -- only the raw `POST /txn` door (wrapped by
// `cmdServe`'s `wrappedAcceptTxn`) fires the doorbell that pushes AND wakes the countersign loop
// (serve-verb.ts). Every "a live host's write must actually cross" step below therefore posts
// through the raw door (mirroring sync-engine.test.ts's own live-loop test), while purely local
// or read-only steps use the MCP surface.

const tmp = (label: string): string => realpathSync(mkdtempSync(join(tmpdir(), label)));

// ---- signed-record fixtures (adapted from sync-engine.test.ts's own, verbatim in shape) --------

const base = serialize(emptyDocOf());
const founder = mintKeypair();

const birthOf = (seat: string, kp = founder): TxnFile =>
  signTxnFile(new Client(seat, base).birth("test/sync-tracer", 0), { key: kp.publicKey, grant: { seat, keys: [kp.publicKey] } }, kp.privateKeyPem);

const grantBy = (
  granter: string, granterKp: { publicKey: string; privateKeyPem: string }, grantee: string, granteeKey: string,
  seq = 3, carrier = ".",
): TxnFile => {
  const c = new Client(granter, base);
  const f = c.append(carrier, "test/sync-tracer", 0);
  const bumped = { name: f.name, json: f.json.replace(/"seq":\s*\d+/, `"seq": ${seq}`) };
  return signTxnFile(bumped, { key: granterKp.publicKey, grant: { seat: grantee, keys: [granteeKey] } }, granterKp.privateKeyPem);
};

const writeAt = (
  seat: string, kp: { publicKey: string; privateKeyPem: string },
  seq: number, range: string, name: string, text = "x",
): TxnFile => {
  const c = new Client(seat, base);
  const f = c.append(text, "test/sync-tracer", 0);
  const edited = f.json
    .replace(/"range":"[^"]*"/, `"range":"${range}"`)
    .replace(/"seq":\s*\d+/, `"seq": ${seq}`);
  return signTxnFile({ name, json: edited }, { key: kp.publicKey }, kp.privateKeyPem);
};

const revokeBy = (
  revoker: string, revokerKp: { publicKey: string; privateKeyPem: string },
  grantFile: string, frontier: number, seq = 3, carrier = ".",
): TxnFile => {
  const c = new Client(revoker, base);
  const f = c.append(carrier, "test/sync-tracer", 0);
  const bumped = { name: f.name, json: f.json.replace(/"seq":\s*\d+/, `"seq": ${seq}`) };
  return signTxnFile(bumped, { key: revokerKp.publicKey, revoke: { grant: grantFile, frontier } }, revokerKp.privateKeyPem);
};

const makeDocDir = (label: string, files: readonly TxnFile[]): string => {
  const dir = tmp(label);
  writeFileSync(join(dir, "base.json"), base, "utf8");
  mkdirSync(join(dir, "txns"), { recursive: true });
  for (const f of files) writeFileSync(join(dir, "txns", f.name), f.json, "utf8");
  return dir;
};

/** Tolerant: for a replica whose OWN file set is expected to carry a quarantined (above-frontier)
 *  txn -- the quarantine itself contributes nothing to the replayed doc either way, which is
 *  exactly the property under test. Used only by arm (a)'s CLEAR fixtures (`birthOf`, never
 *  `custody.birth`), so it stays a bare `loadDoc` -- no sealed record ever reaches it. */
const digestAllowingQuarantine = (dir: string): string => {
  const { baseJson, txns } = readDir(dir);
  return docDigest(loadDoc(baseJson, txns, () => {}));
};
/** The §1 scene's own convergence check (task 11): that scene's record seals by default now, so a
 *  bare `loadDoc` (no unsealer) throws "a sealed record needs an unsealer" -- this goes through
 *  `readRecord`, which builds one from the given host's own keysRoot, exactly like a real reader
 *  would. Each replica reads with its OWN keysRoot: still a genuine byte-level convergence check,
 *  not a claim about what any one seat can see. */
const digestOfSealed = (dir: string, keysRoot: string): string => docDigest(readRecord(dir, { keysRoot }).doc);

const validSetOf = (txns: readonly TxnFile[]): readonly string[] => {
  const cls = classifyRecord(txns);
  if (cls.kind !== "signed") throw new Error(`expected a signed classification, got ${cls.kind}`);
  return [...cls.valid].sort();
};

/** Canonicalizes a `classifyRecord` result for order-independent comparison (Map/Set sorted) --
 *  the identical replacer identity-fold.test.ts's own SHUFFLED ARRIVAL tests use. */
const canonJSON = (r: unknown): string =>
  JSON.stringify(r, (_k, v) => (v instanceof Map ? [...v.entries()].sort() : v instanceof Set ? [...v].sort() : v));

/** Deterministic LCG permutations -- no Math.random, reproducible failures. Replicated locally
 *  (packages/collaboration/src/identity-fold.test.ts's own helper) per this task's own law:
 *  no importing across package test files. */
const shuffles = <T,>(xs: readonly T[], n = 20): T[][] => {
  let s = 42; const rnd = () => (s = (s * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
  return Array.from({ length: n }, () => {
    const a = [...xs];
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j]!, a[i]!]; }
    return a;
  });
};

// ---- relay + host helpers (adapted from sync-engine.test.ts / mcp-tools.test.ts, verbatim) -----

interface RelayFixture { readonly origin: string; readonly stop: () => Promise<void> }

const startRelay = async (label: string): Promise<RelayFixture> => {
  const stateDir = tmp(label);
  const handlers = relayHandlers(stateDir);
  const server: Server = serveRoots(() => ({ kind: "ok", roots: [] }), { relay: handlers });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    stop: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
};

const createMailbox = async (relayOrigin: string, founding: TxnFile): Promise<string> => {
  const res = await fetch(`${relayOrigin}/.well-known/zettel/relay/records`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ base, founding: { name: founding.name, json: founding.json } }),
  });
  const text = await res.text();
  assert.equal(res.status, 201, text);
  return (JSON.parse(text) as { recordId: string }).recordId;
};

interface Host { readonly origin: string; readonly heldRoot: string; readonly keysRoot: string; readonly stop: () => Promise<void> }

/** A host's fixed roots, minted once -- restarting against the SAME `HostRoots` resumes the SAME
 *  held records and the SAME sync bindings, exactly like a real "the machine comes back online."
 *  Mirrors mcp-tools.test.ts's own `hostRoots` verbatim. */
interface HostRoots {
  readonly open: (opts: { readonly onSyncDone?: (dir: string, report: SyncReport) => void }) => Promise<Host>;
}

const hostRoots = (label: string): HostRoots => {
  const base2 = tmp(label);
  const root = join(base2, "root");
  mkdirSync(root, { recursive: true });
  assert.equal(addRoot(root, { configDir: join(base2, "config") }).kind, "added");
  const heldRoot = join(base2, "held");
  const keysRoot = join(base2, "keys");
  const staticDir = join(base2, "static");
  mkdirSync(staticDir, { recursive: true });
  writeFileSync(join(staticDir, "index.html"), "<!doctype html><title>newsprint</title>");
  return {
    open: async (opts) => {
      const { origin, stop } = await cmdServe({
        configDir: join(base2, "config"), stateDir: join(base2, "state"), staticDir,
        heldRoot, keysRoot, syncRoot: join(base2, "sync"),
        noBrowser: true, log: () => {}, onSyncDone: opts.onSyncDone,
        // Port 0 ALWAYS in tests: node runs test files concurrently, and an unpinned fixture would
        // claim the real default (9388) — colliding with sibling suites and with any live host on
        // the developer's machine (and, worse, ADOPTING one — Task 4). See the plan's global rule.
        port: 0,
      });
      return { origin, heldRoot, keysRoot, stop };
    },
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
const mcpToolRefused = async (origin: string, name: string, args: Record<string, unknown>): Promise<string> => {
  const r = await mcpCall(origin, "tools/call", { name, arguments: args });
  const content = (r["content"] as { text: string }[])[0]!.text;
  assert.equal(r["isError"], true, `${name} was expected to refuse but it did not: ${content}`);
  return content;
};

const withTimeout = <T,>(p: Promise<T>, ms: number, label: string): Promise<T> =>
  Promise.race([p, new Promise<never>((_, reject) => setTimeout(() => reject(new Error(label)), ms).unref())]);

/** No timers, no sleep-polls: a set of "wake me when SOME sync round completes and my own
 *  condition is now true" waiters, driven purely by `onSyncDone` firing (the live loop's one
 *  genuinely asynchronous completion signal) -- an already-true condition resolves immediately, so
 *  registering a waiter after the fact can never miss an event that already landed. */
const makeSyncWatcher = (): { readonly onSyncDone: () => void; readonly waitUntil: (check: () => boolean, timeoutMs: number, label: string) => Promise<void> } => {
  const waiters: { readonly check: () => boolean; readonly resolve: () => void }[] = [];
  const onSyncDone = (): void => {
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
  return { onSyncDone, waitUntil };
};

// ══════════════════════════════════════════════════════════════════════════════════════════════
// STEP 1: the spec §1 scene, end to end.
// ══════════════════════════════════════════════════════════════════════════════════════════════

test(
  "the spec §1 scene, end to end: birth signed on A, share, invite, join on B, countersign, both " +
    "write, converge, B goes offline while A writes twice, one sync catches B up, converge again",
  { timeout: 90_000 },
  async () => {
    const relay = await startRelay("tracer-scene-relay-");
    const rootsA = hostRoots("tracer-scene-a-");
    const rootsB = hostRoots("tracer-scene-b-");
    let hostA: Host | null = null;
    let hostB: Host | null = null;
    try {
      const watcherA = makeSyncWatcher();
      const reportsA: SyncReport[] = [];
      hostA = await rootsA.open({ onSyncDone: (_dir, report) => { reportsA.push(report); watcherA.onSyncDone(); } });

      // SEALED (task 11 -- this supersedes task 10's own "`clear: true`, AND IT STAYS" note): this
      // scene now proves the join-carries-the-box-key fix end to end, which needs a REAL sealed
      // record -- a clear one exercises no wrap at all. The two raw-byte convergence checks below
      // that used to call the bare `digestOf` now go through `digestOfSealed`, which builds each
      // replica's own unsealer from its own keysRoot (`readRecord`), so they remain genuine
      // byte-level convergence proofs, not a claim about what either seat can see. The sealed
      // tracer's OWN relay-inspector arm (an observer who holds no key at all) is still task 15.
      // BIRTH SIGNED ON A.
      // The person births through the app's own door (the MCP door refuses a bare human seat).
      const birthReceipt = birthAsPerson(hostA.heldRoot, hostA.keysRoot, "scene", "julian");
      assert.equal(birthReceipt.regime, "sealed");
      const dirA = join(hostA.heldRoot, "scene.zettel");

      // SHARE.
      const shareReceipt = JSON.parse(await mcpTool(hostA.origin, "zettel_share", { record: "scene", relay: relay.origin })) as
        { readonly recordId: string };
      const recordId = shareReceipt.recordId;

      // INVITE.
      const inviteReceipt = JSON.parse(await mcpTool(hostA.origin, "zettel_invite", { record: "scene", seat: "nik" })) as
        { readonly blob: string };
      const blob = inviteReceipt.blob;

      // JOIN ON B.
      const watcherB = makeSyncWatcher();
      hostB = await rootsB.open({ onSyncDone: () => watcherB.onSyncDone() });
      const joinReceipt = JSON.parse(await mcpTool(hostB.origin, "zettel_join", { blob })) as
        { readonly name: string; readonly recordId: string; readonly seat: string };
      assert.equal(joinReceipt.recordId, recordId);
      assert.equal(joinReceipt.seat, "nik");
      const dirB = join(hostB.heldRoot, `${joinReceipt.name}.zettel`);
      assert.ok(existsSync(join(dirB, "base.json")), "the record is readable at once -- the id IS the read capability");
      // zettel_join writes the fetched base VERBATIM -- sealed bytes land exactly as fetched, no
      // re-serialization (task 11 brief).
      assert.equal(
        readFileSync(join(dirB, "base.json"), "utf8"), readFileSync(join(dirA, "base.json"), "utf8"),
        "the joined record's base.json is not byte-identical to A's own -- it was re-serialized, not written verbatim",
      );

      // A WRITES through the RAW door (POST /txn) -- the one path that actually pushes (the
      // doorbell) AND wakes the countersign loop (spec §6: "on seeing the join-request... while
      // online"). This is A's own half of "both write" AND the thing that discovers B's join.
      // `viewsOf`, not a bare `readDir` (task 11): the record is sealed now, so `base.json` is
      // ciphertext a plain `Client` cannot deserialize -- `viewsOf` hands back the UNSEALED view
      // this seat's own keysRoot can build, and the tv:0 body `Client.append` produces off it gets
      // sealed+signed automatically at the door (`txn-door.ts`'s own `sealForWriter` branch).
      const grownA1 = viewsOf(dirA, hostA.keysRoot);
      if (grownA1 === null) throw new Error("fixture: A holds no key to read its own record");
      const aWrite = new Client("julian", grownA1.baseJson, grownA1.txns).append("hello from A", "test/scene", 0);
      const postedA = await fetch(`${hostA.origin}/scene/txn?name=${encodeURIComponent(aWrite.name)}`, { method: "POST", body: aWrite.json });
      assert.equal(postedA.status, 201, await postedA.text());

      // COUNTERSIGN: the pending join is discovered and granted.
      await watcherB.waitUntil(() => {
        const cls = classifyRecord(readDir(dirB).txns);
        return cls.kind === "signed" && (cls.authorized.get("nik") ?? []).length > 0;
      }, 60_000, "the grant never reached B -- the countersign loop never fired, or never pushed");

      // TASK 11 (spec §5): the join carried nik's OWN box key, and the countersign wrapped the
      // founding epoch to it -- so B's own host, through its own MCP surface, reads A's sealed
      // "hello from A" at once. Before this task's fix, `grantAtDoor` would have minted a LOCAL
      // box under A's own keystore instead -- a wrap B's host could never open -- and this read
      // would come back refusing or empty.
      const joinedRead = await mcpTool(hostB.origin, "zettel_read", { record: joinReceipt.name });
      assert.ok(joinedRead.includes("hello from A"), "B's own host could not read the founder's sealed text");

      // BOTH WRITE: B's own half, now that nik is really authorized -- through the same raw door.
      const grownB1 = viewsOf(dirB, hostB.keysRoot);
      if (grownB1 === null) throw new Error("fixture: B holds no key to read the record it just joined");
      const bWrite = new Client("nik", grownB1.baseJson, grownB1.txns).append("hello from B", "test/scene", 0);
      const postedB = await fetch(`${hostB.origin}/${joinReceipt.name}/txn?name=${encodeURIComponent(bWrite.name)}`, { method: "POST", body: bWrite.json });
      assert.equal(postedB.status, 201, await postedB.text());

      // CONVERGE: A's own live subscription fetches B's write; B, from the grant round above,
      // already holds A's (A's write landed on the relay strictly before the grant was pushed).
      await watcherA.waitUntil(() => existsSync(join(dirA, "txns", bWrite.name)), 30_000, "A never fetched B's write");
      assert.ok(existsSync(join(dirB, "txns", aWrite.name)), "B never fetched A's write, though it landed before the grant");
      assert.equal(digestOfSealed(dirA, hostA.keysRoot), digestOfSealed(dirB, hostB.keysRoot), "both replicas converge to the identical document");

      // B GOES OFFLINE: its server stops entirely -- no sync happens while it is down.
      await hostB.stop();
      hostB = null;

      // A WRITES TWICE while B is offline. The raw door's own push is fire-and-forget (a
      // `queueMicrotask`, spec §4's doorbell -- the POST response never waits on the relay
      // round-trip), so each write's OWN push is confirmed via A's own `onSyncDone` before the
      // next one starts: without this, B's reconnect could race A's second push still in flight
      // and catch up in two rounds instead of one -- a true fact about THAT race, not about B's
      // own catch-up mechanism, which is what this step means to prove.
      const grownA2 = viewsOf(dirA, hostA.keysRoot);
      if (grownA2 === null) throw new Error("fixture: A holds no key to read its own record");
      const aWrite2 = new Client("julian", grownA2.baseJson, grownA2.txns).append("A's second line, while B sleeps", "test/scene", 0);
      assert.equal((await fetch(`${hostA.origin}/scene/txn?name=${encodeURIComponent(aWrite2.name)}`, { method: "POST", body: aWrite2.json })).status, 201);
      await watcherA.waitUntil(() => reportsA.some((r) => r.pushed.includes(aWrite2.name)), 30_000, "A's own second write never reached the relay");

      const grownA3 = viewsOf(dirA, hostA.keysRoot);
      if (grownA3 === null) throw new Error("fixture: A holds no key to read its own record");
      const aWrite3 = new Client("julian", grownA3.baseJson, grownA3.txns).append("A's third line, while B sleeps", "test/scene", 0);
      assert.equal((await fetch(`${hostA.origin}/scene/txn?name=${encodeURIComponent(aWrite3.name)}`, { method: "POST", body: aWrite3.json })).status, 201);
      await watcherA.waitUntil(() => reportsA.some((r) => r.pushed.includes(aWrite3.name)), 30_000, "A's own third write never reached the relay");

      // ONE SYNC CATCHES B UP: B reconnects (same roots, same held record, same binding) and its
      // boot-time subscribe-and-sync round fetches BOTH missed writes in one manifest diff -- both
      // writes are already confirmed on the relay above, so this is a real single-round catch-up,
      // not a race against A's own fire-and-forget push.
      const reportsB2: SyncReport[] = [];
      const watcherB2 = makeSyncWatcher();
      hostB = await rootsB.open({ onSyncDone: (dir, report) => { reportsB2.push(report); if (dir === dirB) watcherB2.onSyncDone(); } });

      await watcherB2.waitUntil(
        () => existsSync(join(dirB, "txns", aWrite2.name)) && existsSync(join(dirB, "txns", aWrite3.name)),
        30_000, "B never caught up on A's two offline writes",
      );
      assert.ok(
        reportsB2.some((r) => r.fetched.includes(aWrite2.name) && r.fetched.includes(aWrite3.name)),
        "ONE sync round caught both of A's offline writes -- not two separate rounds",
      );

      assert.equal(digestOfSealed(dirA, hostA.keysRoot), digestOfSealed(dirB, hostB.keysRoot), "both replicas converge to the identical document again, after catch-up");
    } finally {
      if (hostB) await hostB.stop();
      if (hostA) await hostA.stop();
      await relay.stop();
    }
  },
);

// ══════════════════════════════════════════════════════════════════════════════════════════════
// ARM (a): offline-write-races-revocation, THREE replicas.
// ══════════════════════════════════════════════════════════════════════════════════════════════

test(
  "arm (a): offline-write-races-revocation -- A (the revoker), B (nik's own writer), and C (a " +
    "bare replica that received B's above-frontier write BEFORE the revoke) converge on the " +
    "identical valid set and digest, and each replica's own classification is arrival-order-proof " +
    "under a seeded-LCG shuffle",
  async () => {
    const relay = await startRelay("tracer-arma-relay-");
    try {
      const founding = birthOf("julian");
      const recordId = await createMailbox(relay.origin, founding);
      const client = relayClient(relay.origin);
      const keysRoot = tmp("tracer-arma-keys-");

      const nik = mintKeypair();
      const grant = grantBy("julian", founder, "nik", nik.publicKey, 3);

      const dirA = makeDocDir("tracer-arma-a-", [founding]);
      const dirB = makeDocDir("tracer-arma-b-", [founding]);
      const syncRootA = tmp("tracer-arma-syncroot-a-");
      const syncRootB = tmp("tracer-arma-syncroot-b-");
      const bindingA: SyncBinding = { recordId, relay: relay.origin, dir: dirA, collisions: [], pendingInvites: [] };
      const bindingB: SyncBinding = { recordId, relay: relay.origin, dir: dirB, collisions: [], pendingInvites: [] };

      // The grant, and nik's FIRST write ("what A holds") -- authored on B, pushed to the relay,
      // and pulled onto A: the ordinary sync path, proving nothing adversarial yet.
      writeFileSync(join(dirB, "txns", grant.name), grant.json, "utf8");
      const w1 = writeAt("nik", nik, 5, "10-12", "nik.10-12.json", "nik's first line");
      writeFileSync(join(dirB, "txns", w1.name), w1.json, "utf8");
      const pushB1 = await syncOnce({ binding: bindingB, client, keysRoot, syncRoot: syncRootB });
      assert.deepEqual([...pushB1.pushed].sort(), [grant.name, w1.name].sort());
      const pullA1 = await syncOnce({ binding: bindingA, client, keysRoot, syncRoot: syncRootA });
      assert.deepEqual([...pullA1.fetched].sort(), [grant.name, w1.name].sort());

      // B writes a SECOND range, ending ABOVE what A holds -- pushed to the relay (which has no
      // revoke to refuse it against yet, the exact arrival-order hole spec §5 closes at the fold),
      // but A runs no further sync before it revokes below: the offline race.
      const w2 = writeAt("nik", nik, 6, "13-18", "nik.13-18.json", "nik's SECOND line -- never seen by A before the revoke");
      writeFileSync(join(dirB, "txns", w2.name), w2.json, "utf8");
      const pushB2 = await syncOnce({ binding: bindingB, client, keysRoot, syncRoot: syncRootB });
      assert.deepEqual(pushB2.pushed, [w2.name]);

      // C: THE BARE REPLICA that received B's above-frontier write BEFORE the revoke -- built by
      // COPYING bytes (never a door, never the relay): A's own file set (founding, grant, w1) plus
      // B's extra file (w2), append-only.
      const dirC = makeDocDir("tracer-arma-c-", [founding, grant, w1, w2]);

      // A REVOKES AT ITS OWN FRONTIER: it never saw w2, so its frontier is rangeEnd(w1's range) --
      // 12, never 18 -- nik's own grant retired BY NAME (ADR 019). Minted locally, pushed at once.
      assert.equal(rangeEnd("10-12"), 12, "fixture sanity: A's own frontier is 12, not 18");
      const revoke = revokeBy("julian", founder, grant.name, 12, 7, "revoke-nik");
      writeFileSync(join(dirA, "txns", revoke.name), revoke.json, "utf8");
      const pushA = await syncOnce({ binding: bindingA, client, keysRoot, syncRoot: syncRootA });
      assert.deepEqual(pushA.pushed, [revoke.name]);

      // AFTER FULL SYNC: B catches up too -- it fetches the revoke, and its OWN w2 quarantines
      // RETROACTIVELY on its OWN disk, purely from its OWN fold -- nothing here resolves the
      // revoke's effect, `syncOnce` only ferries bytes.
      const pullB2 = await syncOnce({ binding: bindingB, client, keysRoot, syncRoot: syncRootB });
      assert.deepEqual(pullB2.fetched, [revoke.name]);

      // A's own second round: w2 is still refused at ITS door (task 1's fragment, verbatim) -- A
      // never absorbs it, exactly like sync-engine.test.ts's own frontier test.
      const pullA2 = await syncOnce({ binding: bindingA, client, keysRoot, syncRoot: syncRootA });
      assert.equal(pullA2.refused.length, 1);
      assert.equal(pullA2.refused[0]!.name, w2.name);
      assert.match(pullA2.refused[0]!.reason, /revoked at frontier 12: range ends above it/);
      assert.equal(existsSync(join(dirA, "txns", w2.name)), false, "the refused file never touches A's disk");

      // AND HANDING C THE REVOKE FILE -- the one thing a bare replica never gets through a door: a
      // raw copy of the same bytes, append-only, never an edit.
      writeFileSync(join(dirC, "txns", revoke.name), revoke.json, "utf8");

      // THE CONVERGENCE: all three replicas' file sets now classify to the SAME valid set --
      // w2 is excluded everywhere, whether by never having arrived (A) or by quarantine (B, C) --
      // and `loadDoc` replays to the SAME digest, since an excluded file contributes nothing
      // either way.
      const validA = validSetOf(readDir(dirA).txns);
      const validB = validSetOf(readDir(dirB).txns);
      const validC = validSetOf(readDir(dirC).txns);
      const expectedValid = [founding.name, grant.name, w1.name, revoke.name].sort();
      assert.deepEqual(validA, expectedValid);
      assert.deepEqual(validB, expectedValid, "B's own above-frontier write quarantines on B's own disk too");
      assert.deepEqual(validC, expectedValid, "C, which never went through a door, converges purely from bytes");

      assert.equal(readDir(dirA).txns.some((t) => t.name === w2.name), false, "A never even holds w2's bytes");
      const clsB = classifyRecord(readDir(dirB).txns);
      const clsC = classifyRecord(readDir(dirC).txns);
      assert.ok(clsB.kind === "signed" && clsB.quarantined.some((q) => q.name === w2.name), "B physically holds w2, quarantined");
      assert.ok(clsC.kind === "signed" && clsC.quarantined.some((q) => q.name === w2.name), "C physically holds w2, quarantined");

      const digestA = digestAllowingQuarantine(dirA);
      const digestB = digestAllowingQuarantine(dirB);
      const digestC = digestAllowingQuarantine(dirC);
      assert.equal(digestB, digestA, "B converges with A despite physically holding one extra (quarantined) file");
      assert.equal(digestC, digestA, "C converges with A despite never touching a door");

      // SHUFFLED ARRIVAL, per replica, seeded LCG, >= 3 shuffles each (spec §3/§5's own adversarial
      // gate: `classifyRecord` is a pure function of the SET, never the order).
      for (const [label, txns] of [
        ["A", readDir(dirA).txns], ["B", readDir(dirB).txns], ["C", readDir(dirC).txns],
      ] as const) {
        const canon = canonJSON(classifyRecord(txns));
        const perms = shuffles(txns, 5);
        assert.ok(perms.length >= 3, "fixture sanity: at least 3 shuffles per replica");
        for (const p of perms) {
          assert.equal(canonJSON(classifyRecord(p)), canon, `replica ${label} classifies differently under a shuffled arrival order`);
        }
      }
    } finally {
      await relay.stop();
    }
  },
);

// ══════════════════════════════════════════════════════════════════════════════════════════════
// ARM (b): same-name-different-bytes.
// ══════════════════════════════════════════════════════════════════════════════════════════════

test(
  "arm (b): same-name-different-bytes -- both hosts report the collision with both hashes and the " +
    "verbatim §8 remedy sentence, the relay answers 409 to a direct post of the colliding bytes, " +
    "and an unrelated txn written AFTER the collision still crosses and converges",
  async () => {
    const relay = await startRelay("tracer-armb-relay-");
    try {
      const founding = birthOf("julian");
      const recordId = await createMailbox(relay.origin, founding);
      const client = relayClient(relay.origin);
      const keysRoot = tmp("tracer-armb-keys-");

      // A fixed point ALREADY on the relay -- some earlier, already-synced write -- so both hosts
      // below diverge from it independently, as two genuine hosts restoring from the same backup
      // point would (spec §4/§8's own restored-from-backup shape).
      const onRelay = writeAt("julian", founder, 5, "5-5", "julian.5-5.json", "already on the relay");
      assert.equal((await client.postTxn(recordId, { name: onRelay.name, json: onRelay.json })).status, 201);

      const deviceA = writeAt("julian", founder, 5, "5-5", "julian.5-5.json", "host A's own divergent text");
      const dirA = makeDocDir("tracer-armb-a-", [founding, deviceA]);
      const syncRootA = tmp("tracer-armb-syncroot-a-");
      const bindingA: SyncBinding = { recordId, relay: relay.origin, dir: dirA, collisions: [], pendingInvites: [] };

      const deviceB = writeAt("julian", founder, 5, "5-5", "julian.5-5.json", "host B's own divergent text");
      const dirB = makeDocDir("tracer-armb-b-", [founding, deviceB]);
      const syncRootB = tmp("tracer-armb-syncroot-b-");
      const bindingB: SyncBinding = { recordId, relay: relay.origin, dir: dirB, collisions: [], pendingInvites: [] };

      const remedy = "a seat lives on exactly one host — mint a fresh seat for the second device";

      const warningsA: string[] = [];
      const reportA = await syncOnce({ binding: bindingA, client, keysRoot, syncRoot: syncRootA, warn: (l) => warningsA.push(l) });
      assert.equal(reportA.collisions.length, 1);
      assert.deepEqual(
        [reportA.collisions[0]!.hereHash, reportA.collisions[0]!.thereHash].sort(),
        [hashOf(onRelay.json), hashOf(deviceA.json)].sort(),
        "A's collision names BOTH hashes -- its own bytes and the relay's",
      );
      assert.equal(warningsA[0], collisionSentence(deviceA.name));
      assert.ok(warningsA[0]!.includes(remedy), "the verbatim §8 remedy clause");

      const warningsB: string[] = [];
      const reportB = await syncOnce({ binding: bindingB, client, keysRoot, syncRoot: syncRootB, warn: (l) => warningsB.push(l) });
      assert.equal(reportB.collisions.length, 1);
      assert.deepEqual(
        [reportB.collisions[0]!.hereHash, reportB.collisions[0]!.thereHash].sort(),
        [hashOf(onRelay.json), hashOf(deviceB.json)].sort(),
        "B's collision independently names ITS OWN bytes and the relay's -- never A's",
      );
      assert.equal(warningsB[0], collisionSentence(deviceB.name));
      assert.ok(warningsB[0]!.includes(remedy), "the verbatim §8 remedy clause");

      // THE RELAY ANSWERS 409 to a direct post of the colliding bytes, too.
      const direct = await client.postTxn(recordId, { name: deviceA.name, json: deviceA.json });
      assert.equal(direct.status, 409, JSON.stringify(direct.body));

      // AN UNRELATED TXN, WRITTEN AFTER the collision is already known to both hosts, STILL
      // CROSSES AND CONVERGES -- the collision never bricks the record (ADR 021).
      const ordinaryA = writeAt("julian", founder, 6, "6-6", "julian.6-6.json", "A's ordinary write, after the collision");
      writeFileSync(join(dirA, "txns", ordinaryA.name), ordinaryA.json, "utf8");
      const reportA2 = await syncOnce({ binding: bindingA, client, keysRoot, syncRoot: syncRootA });
      assert.deepEqual(reportA2.pushed, [ordinaryA.name]);
      assert.equal(reportA2.collisions.length, 1, "the collision keeps re-surfacing, never silently dropped");

      const reportB2 = await syncOnce({ binding: bindingB, client, keysRoot, syncRoot: syncRootB });
      assert.deepEqual(reportB2.fetched, [ordinaryA.name], "the collision never blocks an unrelated txn from crossing");
      assert.equal(reportB2.collisions.length, 1);

      assert.ok(existsSync(join(dirB, "txns", ordinaryA.name)), "the unrelated write really landed on B's disk");
      assert.equal(
        readFileSync(join(dirA, "txns", deviceA.name), "utf8"), deviceA.json,
        "A's colliding file is still exactly A's own bytes -- collisions never overwrite",
      );
    } finally {
      await relay.stop();
    }
  },
);

// ══════════════════════════════════════════════════════════════════════════════════════════════
// ARM (c): the sleeping inviter, plus the mint-time §3a refusal.
// ══════════════════════════════════════════════════════════════════════════════════════════════

test(
  "arm (c): the sleeping inviter -- join sees the honest pending state and refuses with the " +
    "verbatim sentence, the inviter wakes, the grant lands, the write verifies; plus the mint-time " +
    "founder-only refusal (this slice's §3a check reachable at the MCP surface)",
  { timeout: 90_000 },
  async () => {
    const relay = await startRelay("tracer-armc-relay-");
    const rootsA = hostRoots("tracer-armc-a-");
    const rootsB = hostRoots("tracer-armc-b-");
    let hostA: Host | null = null;
    let hostB: Host | null = null;
    try {
      hostA = await rootsA.open({});
      const createReceipt = birthAsPerson(hostA.heldRoot, hostA.keysRoot, "armc", "julian", { clear: true });
      assert.equal(createReceipt.regime, "clear");

      const shareReceipt = JSON.parse(await mcpTool(hostA.origin, "zettel_share", { record: "armc", relay: relay.origin })) as
        { readonly recordId: string };
      const recordId = shareReceipt.recordId;

      const inviteReceipt = JSON.parse(await mcpTool(hostA.origin, "zettel_invite", { record: "armc", seat: "cc/nik" })) as
        { readonly blob: string; readonly seat: string; readonly note: string };
      assert.equal(inviteReceipt.seat, "cc/nik");
      assert.equal(
        inviteReceipt.note,
        "anyone holding this invite can claim the seat cc/nik; send it over a channel you trust",
        "the verbatim possession sentence (spec §6)",
      );
      const blob = inviteReceipt.blob;

      // THE SLEEPING INVITER: A goes offline before B ever redeems.
      await hostA.stop();
      hostA = null;

      const watcherB = makeSyncWatcher();
      let joinedDir = "";
      hostB = await rootsB.open({ onSyncDone: (dir) => { if (dir === joinedDir) watcherB.onSyncDone(); } });

      const joinReceipt = JSON.parse(await mcpTool(hostB.origin, "zettel_join", { blob })) as
        { readonly name: string; readonly custody: string; readonly recordId: string; readonly seat: string };
      assert.equal(joinReceipt.custody, "held");
      assert.equal(joinReceipt.recordId, recordId);
      assert.equal(joinReceipt.seat, "cc/nik");
      joinedDir = join(hostB.heldRoot, `${joinReceipt.name}.zettel`);
      assert.ok(existsSync(join(joinedDir, "base.json")), "readable at once -- the record id IS the read capability");

      // The invitee here is an AGENT on host B (`cc/nik`): it writes through B's MCP door, which
      // refuses a bare human seat. A person on B would post through the browser instead.
      // THE HONEST PENDING SENTENCE, verbatim (spec §6, Julian's binding amendment).
      const refusal = await mcpToolRefused(hostB.origin, "zettel_append", { record: joinReceipt.name, markdown: "nik's line", seat: "cc/nik" });
      assert.equal(
        refusal,
        "your join is pending — julian has not countersigned yet; if it never lands, redeem the invite " +
          "again (a flooded relay join box drops the oldest claims)",
      );
      const listedPending = JSON.parse(await mcpTool(hostB.origin, "zettel_list_records", {})) as
        readonly { readonly name: string; readonly sync?: { readonly pending: readonly string[] } }[];
      assert.deepEqual(listedPending.find((e) => e.name === joinReceipt.name)?.sync?.pending, ["cc/nik"]);

      // THE MINT-TIME §3a REFUSAL: invites are founder-mint-only THIS slice (Task 7's own scope
      // note), so a host that does not hold the founder's own key is refused HERE, before the
      // general rank rule is ever reached -- nik's own host (B) is exactly such a host. The
      // general rank refusal (a non-founder minting for a seat that outranks its own) is therefore
      // UNREACHABLE at this MCP surface under founder-mint-only, and is already covered at the
      // `mintInvite` unit level by Task 6's own test ("mintInvite: mint-time §3a refusal -- a
      // non-founder minting for a higher-sorting seat, verbatim rank sentence", test/invite.test.ts) --
      // this assertion covers the ONE §3a-adjacent refusal actually reachable from here.
      const mintRefusal = await mcpToolRefused(hostB.origin, "zettel_invite", { record: joinReceipt.name, seat: "zz" });
      assert.equal(
        mintRefusal,
        "invite: this host does not hold julian's own key -- only the record's founder's own host " +
          "may mint invites (this slice's countersign loop signs with the founder's key)",
      );

      // THE INVITER WAKES: restarting against the SAME roots resumes the SAME held record and the
      // SAME sync binding -- the boot loop's own subscribe-time sync round finds B's already-posted
      // join claim waiting.
      hostA = await rootsA.open({});

      await watcherB.waitUntil(() => {
        const cls = classifyRecord(readDir(joinedDir).txns);
        return cls.kind === "signed" && (cls.authorized.get("cc/nik") ?? []).length > 0;
      }, 60_000, "the grant never reached B -- the countersign loop never fired, or never pushed");

      const listedGranted = JSON.parse(await mcpTool(hostB.origin, "zettel_list_records", {})) as
        readonly { readonly name: string; readonly sync?: { readonly pending: readonly string[] } }[];
      assert.deepEqual(listedGranted.find((e) => e.name === joinReceipt.name)?.sync?.pending, []);

      // THE GRANT LANDS, THE WRITE VERIFIES.
      const appendReceipt = JSON.parse(await mcpTool(hostB.origin, "zettel_append", { record: joinReceipt.name, markdown: "nik's first line", seat: "cc/nik" })) as
        { readonly appended: readonly string[] };
      assert.ok(appendReceipt.appended.length > 0);

      const cls = classifyRecord(readDir(joinedDir).txns);
      assert.equal(cls.kind, "signed");
      if (cls.kind !== "signed") throw new Error("unreachable");
      assert.equal(cls.quarantined.length, 0, `nothing should quarantine: ${JSON.stringify(cls.quarantined)}`);
      assert.ok((cls.authorized.get("cc/nik") ?? []).length > 0, "nik is really authorized now");
    } finally {
      if (hostB) await hostB.stop();
      if (hostA) await hostA.stop();
      await relay.stop();
    }
  },
);


test("a local write pushes when the saved binding uses a symlink alias", { timeout: 15_000 }, async () => {
  const relay = await startRelay("tracer-alias-relay-");
  const home = tmp("tracer-alias-host-");
  const heldRoot = join(home, "held"), syncRoot = join(home, "sync");
  const configDir = join(home, "config");
  mkdirSync(heldRoot);
  addRoot(heldRoot, { configDir });
  const alias = join(home, "alias");
  symlinkSync(heldRoot, alias, "dir");
  let pushed = 0;
  const host = await cmdServe({ configDir, stateDir: join(home, "state"),
    heldRoot, keysRoot: join(home, "keys"), syncRoot, noBrowser: true, port: 0,
    log: () => {}, onPushObserved: () => pushed++,
  });
  try {
    const seat = "fixture/alias";
    await mcpTool(host.origin, "zettel_introduce", { seat, purpose: "Synthetic path-alias fixture" });
    await mcpTool(host.origin, "zettel_create_record", { name: "alias", seat, solo: true });
    const { recordId } = JSON.parse(await mcpTool(host.origin, "zettel_share", { record: "alias", relay: relay.origin }));
    const binding = loadBinding(syncRoot, recordId)!;
    saveBinding(syncRoot, { ...binding, dir: join(alias, "alias.zettel") });
    pushed = 0;
    await mcpTool(host.origin, "zettel_append", { record: "alias", seat, markdown: "Must push without an incoming event." });
    assert.equal(pushed, 1, "the door must match the aliased binding and queue its outbound sync");
  } finally {
    await host.stop();
    await relay.stop();
  }
});

test("writes arriving during a slow relay round coalesce and all reach the relay", { timeout: 20_000 }, async (t) => {
  const relay = await startRelay("tracer-burst-relay-");
  const host = await hostRoots("tracer-burst-host-").open({});
  const realFetch = globalThis.fetch;
  let release!: () => void;
  let seen!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { seen = resolve; });
  let armed = false;
  let waiting = 0;
  t.mock.method(globalThis, "fetch", async (...args: Parameters<typeof fetch>) => {
    if (armed && String(args[0]).startsWith(relay.origin) && String(args[0]).endsWith("/manifest")) {
      waiting++; seen(); await blocked;
    }
    return realFetch(...args);
  });
  try {
    const seat = "fixture/burst";
    await mcpTool(host.origin, "zettel_introduce", { seat, purpose: "Synthetic slow-relay fixture" });
    await mcpTool(host.origin, "zettel_create_record", { name: "burst", seat, solo: true });
    const { recordId } = JSON.parse(await mcpTool(host.origin, "zettel_share", { record: "burst", relay: relay.origin }));
    armed = true;
    await mcpTool(host.origin, "zettel_append", { record: "burst", seat, markdown: "first" });
    await withTimeout(started, 5000, "no sync round began");
    await mcpTool(host.origin, "zettel_append", { record: "burst", seat, markdown: "second" });
    await mcpTool(host.origin, "zettel_append", { record: "burst", seat, markdown: "third" });
    assert.equal(waiting, 1, "only one reconciliation may be in flight for a record");
    armed = false; release();
    const localNames = readDir(join(host.heldRoot, "burst.zettel")).txns.map(f => f.name).sort();
    let remoteNames: string[] = [];
    const deadline = Date.now() + 5000;
    do {
      const response = await relayClient(relay.origin).manifest(recordId);
      remoteNames = (response.body as { manifest: { name: string }[] }).manifest.map(f => f.name).sort();
      if (JSON.stringify(remoteNames) === JSON.stringify(localNames)) break;
      await new Promise(resolve => setTimeout(resolve, 20));
    } while (Date.now() < deadline);
    assert.deepEqual(remoteNames, localNames, "the trailing edits cannot be lost when the first round finishes");
  } finally {
    armed = false; release();
    await host.stop(); await relay.stop();
  }
});

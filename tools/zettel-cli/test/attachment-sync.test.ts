import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, realpathSync, readFileSync, writeFileSync, readdirSync, existsSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { Client, classifyRecord, foundingTxnFile, recordIdOf, parseAnyTxn } from "@zettel/collaboration";
import { island, marker, spliceAt, tx, positionCount } from "@zettel/model";
import { registerFileIsland } from "@zettel/island-figure";
import { registerCommentIsland } from "@zettel/island-comment";
import { custodyHandlers } from "../src/custody.ts";
import { grantAtDoor, revokeAtDoor, writeAtDoor } from "../src/identity-door.ts";
import { readDir, writeTxn } from "../src/doc-io.ts";
import { viewsOf, heldEpochsFor } from "../src/epoch-keys.ts";
import { keyFor } from "../src/keystore.ts";
import { serveRoots } from "../../butler/src/serve.ts";
import { makeRelayStore } from "../src/relay-store.ts";
import { relayHandlers } from "../src/relay-handlers.ts";
import { relayClient, type RelayClient } from "../src/relay-client.ts";
import { syncOnce } from "../src/sync-engine.ts";
import { assetHash, packAsset, MAX_ASSET_BYTES } from "../src/relay-assets.ts";
registerCommentIsland(); registerFileIsland();

const scene = async (t: any, clear: boolean) => {
  const root = mkdtempSync(join(tmpdir(), "attachment-sync-"));
  const a = { dir: join(root, "a", "record.zettel"), keysRoot: join(root, "a-keys"), syncRoot: join(root, "a-sync"), seat: "julian" };
  const b = { dir: join(root, "b", "record.zettel"), keysRoot: join(root, "b-keys"), syncRoot: join(root, "b-sync"), seat: "nik" };
  custodyHandlers(join(root, "a"), { keysRoot: a.keysRoot }).birth("record", a.seat, { clear });
  const key = keyFor(b.seat, b.keysRoot), ctx = { resolveDir: () => ({ dir: a.dir }) };
  assert.equal(grantAtDoor(ctx, a.keysRoot)({ record: "record", seat: a.seat, grantee: b.seat, key: key.publicKey, box: key.box.publicKey }).ok, true);
  const seed = readDir(a.dir), id = recordIdOf(seed.txns)!;
  mkdirSync(b.dir, { recursive: true }); writeFileSync(join(b.dir, "base.json"), seed.baseJson);
  for (const file of seed.txns) writeTxn(b.dir, file);
  const relayRoot = join(root, "relay"), handlers = relayHandlers(relayRoot);
  const server = serveRoots(() => ({ kind: "ok", roots: [] }), { relay: handlers });
  await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`, client = relayClient(origin);
  t.after(async () => { server.closeAllConnections(); await new Promise<void>(r => server.close(() => r())); rmSync(root, { recursive: true, force: true }); });
  assert.equal((await client.create({ base: seed.baseJson, founding: foundingTxnFile(seed.txns)! })).status, 201);
  const sync = (host = a, using: RelayClient = client) => syncOnce({ binding: { ...host, recordId: id, relay: origin, collisions: [], pendingInvites: [] }, client: using, keysRoot: host.keysRoot, syncRoot: host.syncRoot, warn: () => {} });
  const editing = (host = a) => { const view = viewsOf(host.dir, host.keysRoot)!; return new Client(host.seat, view.baseJson, view.txns); };
  const land = (file: { name: string; json: string }, host = a) => writeAtDoor(host.dir, file, host.seat, readDir(host.dir).txns, { keysRoot: host.keysRoot });
  const asset = (bytes: Buffer, ext = "bin", host = a) => {
    const name = `assets/${assetHash(bytes)}.${ext}`;
    mkdirSync(join(host.dir, "assets"), { recursive: true }); writeFileSync(join(host.dir, name), bytes);
    return name;
  };
  return { root, a, b, id, origin, client, handlers, relayRoot, sync, editing, land, asset, ctx };
};

for (const clear of [true, false]) test(`attachments cross the actual relay, ${clear ? "clear" : "sealed"}, with image and reply file bytes intact`, async t => {
  const s = await scene(t, clear);
  const image = Buffer.from("89504e470d0a1a0a", "hex"), bytes = Buffer.from("PRIVATE attachment contents\0\xff\x00");
  const png = s.asset(image, "png"), file = s.asset(bytes), orphan = s.asset(Buffer.from("orphan"));
  let c = s.editing(); s.land(c.appendImage(png, "private title", "test"));
  const empty = s.asset(Buffer.alloc(0));
  c = s.editing(); s.land(c.edit((doc, alloc) => tx({ agent: s.a.seat, origin: "test" },
    spliceAt(doc, positionCount(doc), 0, [marker(alloc.alloc(1)[0]!, "paragraph"),
      island(alloc.alloc(1)[0]!, "file", { asset: empty, name: "empty.txt", bytes: 0 }, {})])), "test"));
  c = s.editing(); const thread = c.recordThread("test"); s.land(thread.file);
  c = s.editing(); s.land(c.replyBlocks(thread.handle, [{ kind: "file", text: "", spans: [], asset: file, name: "private.pdf", bytes: bytes.length }], "test"));
  const uploaded = await s.sync(); assert.equal(uploaded.assets?.pushed.length, 3);
  assert.deepEqual(uploaded.assets?.refused, []);
  const fetched = await s.sync(s.b); assert.equal(fetched.assets?.fetched.length, 3);
  assert.deepEqual(readFileSync(join(s.b.dir, png)), image); assert.deepEqual(readFileSync(join(s.b.dir, file)), bytes);
  assert.equal(readFileSync(join(s.b.dir, empty)).length, 0);
  assert.equal(existsSync(join(s.b.dir, orphan)), false);
  assert.deepEqual((await s.sync()).assets?.pushed, []);
  assert.deepEqual((await s.sync(s.b)).assets?.fetched, []);
  const ids = (await s.client.manifest(s.id)).body as { assets: string[] };
  const persisted = ids.assets.map(id => readFileSync(join(s.relayRoot, s.id, "assets", `${id}.json`), "utf8")).join("\n");
  if (!clear) {
    for (const secret of [file, png, file.slice(7,71), bytes.toString("base64url"), "private.pdf"])
      assert.equal(persisted.includes(secret), false, `sealed relay leaked ${secret}`);
  }
  const store = makeRelayStore(s.relayRoot);
  const saved = store.readAsset(s.id, ids.assets[0]!);
  assert.throws(() => store.writeAsset(s.id, ids.assets[0]!, "replacement"), /EEXIST/);
  assert.equal(store.readAsset(s.id, ids.assets[0]!), saved);
  const restarted = relayHandlers(s.relayRoot);
  assert.equal(restarted.assetGet!(s.id, ids.assets[0]!).status, 200);
  // An image request waits for its missing bytes instead of caching a failed first load.
  rmSync(join(s.b.dir, png));
  const host = serveRoots(() => ({ kind: "ok", roots: [join(s.root, "b")] }), { staticDir: s.root, eventSweepMs: 20, ensureAsset: async () => { await s.sync(s.b); } });
  await new Promise<void>(r => host.listen(0,"127.0.0.1",r));
  const controller = new AbortController();
  try {
    const events = await fetch(`http://127.0.0.1:${(host.address() as AddressInfo).port}/record/events`, { signal: controller.signal });
    const arrival = (async () => {
      let frames = "";
      for await (const chunk of events.body!) {
        frames += Buffer.from(chunk).toString();
        if (frames.includes('event: asset') && frames.includes(png)) return;
      }
      throw new Error("missing asset arrival event");
    })();
    const res = await fetch(`http://127.0.0.1:${(host.address() as AddressInfo).port}/record/${png}`);
    assert.equal(res.status, 200); assert.deepEqual(Buffer.from(await res.arrayBuffer()), image);
    const download = await fetch(`http://127.0.0.1:${(host.address() as AddressInfo).port}/record/zoom/${file}`);
    assert.equal(download.status, 200); assert.equal(download.headers.get("content-disposition"), "attachment");
    assert.equal(download.headers.get("x-content-type-options"), "nosniff");
    assert.deepEqual(Buffer.from(await download.arrayBuffer()), bytes);
    await arrival;
  } finally { controller.abort(); host.closeAllConnections(); await new Promise<void>(r => host.close(() => r())); }
});

test("failed transfers retry, corrupt downloads never land, and existing corrupt local bytes are kept", async t => {
  const s = await scene(t, false), bytes = Buffer.from("a file that must survive retry"), name = s.asset(bytes, "png");
  s.land(s.editing().appendImage(name, "", "test"));
  const failed = await s.sync(s.a, { ...s.client, postAsset: async () => { throw new Error("connection interrupted"); } });
  assert.deepEqual(failed.assets?.pending, [name]);
  assert.equal((await s.sync(s.b)).assets?.pending[0], name);
  assert.equal((await s.sync()).assets?.pushed[0], name);
  const bad = await s.sync(s.b, { ...s.client, fetchAsset: async (id, asset) => {
    const res = await s.client.fetchAsset(id, asset); return { ...res, body: { ...(res.body as any), data: "bad" } };
  } });
  assert.equal(bad.assets?.refused.length, 1); assert.equal(existsSync(join(s.b.dir, name)), false);
  assert.equal((await s.sync(s.b)).assets?.fetched[0], name);
  writeFileSync(join(s.b.dir, name), "damaged");
  const noRemote = { ...s.client, manifest: async (id: string) => {
    const res = await s.client.manifest(id); return { ...res, body: { ...(res.body as any), assets: [] } };
  } };
  assert.match((await s.sync(s.b, noRemote)).assets!.refused[0]!.reason, /hash/);
  assert.equal(readFileSync(join(s.b.dir, name), "utf8"), "damaged");
  assert.equal(readdirSync(join(s.b.dir, "assets")).some(n => n.startsWith(".download")), false);
});

test("relay rejects tampering, cross-record replay, regime downgrade, traversal, oversize and revoked uploads", async t => {
  const s = await scene(t, false), bytes = Buffer.from("secret"), name = s.asset(bytes, "png");
  s.land(s.editing().appendImage(name, "", "test")); await s.sync();
  const txns = readDir(s.a.dir).txns, cls = classifyRecord(txns);
  assert.equal(cls.kind, "signed"); if (cls.kind !== "signed") throw new Error("fixture");
  const env = txns.map(t => parseAnyTxn(t.json)).find(e => e.tv === 2)!;
  if (env.tv !== 2) throw new Error("fixture");
  const key = keyFor(s.b.seat, s.b.keysRoot);
  const args = { recordId: s.id, name, bytes, epoch: env.epoch, epochKey: heldEpochsFor(txns,s.b.seat,s.b.keysRoot).get(env.epoch)!, salt: cls.salt, seat: s.b.seat, key: key.publicKey, privateKeyPem: key.privateKeyPem };
  const packet = packAsset(args);
  assert.equal((await s.client.postAsset(s.id, { ...packet, sig: "a".repeat(86) })).status, 403);
  assert.equal((await s.client.postAsset(s.id, { ...packet, recordId: "other" })).status, 403);
  assert.equal((await s.client.postAsset(s.id, packAsset({ ...args, epoch: null }))).status, 403);
  assert.equal(s.handlers.assetGet!(s.id, "../base").status, 400);
  assert.throws(() => packAsset({ ...args, bytes: Buffer.alloc(MAX_ASSET_BYTES+1) }), /size/);
  assert.equal(revokeAtDoor(s.ctx,s.a.keysRoot)({ record: "record", seat: s.a.seat, target: s.b.seat }).ok, true);
  await s.sync();
  assert.equal((await s.client.postAsset(s.id, packet)).status, 403);
  await s.sync(s.b);
  assert.deepEqual(readFileSync(join(s.b.dir, name)), bytes, "revocation keeps already-shared history readable");
  const later = s.asset(Buffer.from("future private bytes"), "png");
  s.land(s.editing().appendImage(later,"", "test")); await s.sync(); await s.sync(s.b);
  assert.equal(existsSync(join(s.b.dir,later)),false,"revoked host cannot download future attachments");
});

test("old relays report pending attachments and symlinked local assets never leave the host", async t => {
  const s=await scene(t,true), bytes=Buffer.from("private"), name=s.asset(bytes,"png");
  s.land(s.editing().appendImage(name,"","test"));
  const old={...s.client,manifest:async(id:string)=>{ const res=await s.client.manifest(id);return {...res,body:{manifest:(res.body as any).manifest}}; }};
  assert.match((await s.sync(s.a,old)).assets!.refused[0]!.reason,/relay needs/);
  rmSync(join(s.a.dir,name));writeFileSync(join(s.root,"outside"),bytes);symlinkSync(join(s.root,"outside"),join(s.a.dir,name));
  const refused=await s.sync();assert.equal(refused.assets?.pushed.length,0);assert.equal(refused.assets?.refused.length,1);
});

test("live hosts retry a failed attachment automatically without its slow upload holding text edits", { timeout: 30_000 }, async t => {
  const { createServer } = await import("node:http");
  const { cmdServe } = await import("../src/serve-verb.ts");
  const { saveBinding } = await import("../src/sync-state.ts");
  const { addRoot } = await import("../src/roots.ts");
  const s = await scene(t, false);
  let release!: () => void, started!: () => void, uploads = 0;
  const uploading = new Promise<void>(r => { started = r; });
  const paused = new Promise<void>(r => { release = r; });
  const proxy = createServer(async (req,res) => {
    try {
      const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(chunk);
      if (req.method === "POST" && req.url?.endsWith("/assets") && uploads++ === 0) {
        started(); await paused;
        res.writeHead(503, { "content-type": "application/json" }); res.end('{"error":"temporary outage"}'); return;
      }
      const response = await fetch(s.origin + req.url, {
        method: req.method, ...(req.method === "POST" ? { body: Buffer.concat(chunks), headers: { "content-type": "application/json" } } : {}),
      });
      res.writeHead(response.status, { "content-type": response.headers.get("content-type") ?? "application/json" });
      res.flushHeaders();
      if (response.body) for await (const chunk of response.body) { if (res.destroyed) { await response.body.cancel().catch(()=>{}); break; } res.write(chunk); }
      res.end();
    } catch { res.destroy(); }
  });
  await new Promise<void>(r => proxy.listen(0,"127.0.0.1",r));
  t.after(() => { release(); proxy.closeAllConnections(); proxy.close(); });
  const origin = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
  const hosts: Awaited<ReturnType<typeof cmdServe>>[] = [];
  t.after(async () => { release(); for (const host of hosts) await host.stop(); });
  const name = s.asset(Buffer.from("slow attachment"),"png"); s.land(s.editing().appendImage(name,"","test"));
  for (const [i,host] of [s.a,s.b].entries()) {
    saveBinding(host.syncRoot,{ dir:host.dir,recordId:s.id,relay:origin,collisions:[],pendingInvites:[] });
    addRoot(join(host.dir,".."), { configDir: join(s.root,`config-${i}`) });
    hosts.push(await cmdServe({ configDir:join(s.root,`config-${i}`),stateDir:join(s.root,`state-${i}`),
      heldRoot:join(host.dir,".."),keysRoot:host.keysRoot,syncRoot:host.syncRoot,staticDir:s.root,port:0,noBrowser:true,log:()=>{} }));
  }
  const until = async (condition:()=>boolean) => { const end=Date.now()+23_000; while(!condition()) { assert.ok(Date.now()<end,"live sync did not settle"); await new Promise(r=>setTimeout(r,25)); } };
  await uploading;
  const text = s.land(s.editing().append("Text must not wait for file bytes","test"));
  // Use the same local HTTP transaction door the editor uses, to ring the host's sync bell.
  const view=viewsOf(s.a.dir,s.a.keysRoot)!;
  const c=new Client(s.a.seat,view.baseJson,view.txns), next=c.append("Another live edit","test");
  const response=await fetch(`${hosts[0]!.origin}/record/txn?name=${next.name}`,{method:"POST",headers:{"content-type":"application/json","x-zettel-agent":s.a.seat},body:next.json});
  assert.equal(response.status,201);
  await until(()=>readDir(s.b.dir).txns.some(f=>f.name===text.name));
  assert.equal(existsSync(join(s.b.dir,name)),false,"the upload is still paused");
  // Text sync can settle while its separately scheduled attachment upload still owns the path.
  await new Promise(r => setTimeout(r, 100));
  const source = realpathSync(s.a.dir);
  const rename = await fetch(`${hosts[0]!.origin}/.well-known/zettel/record-move`, {
    method: "POST", body: JSON.stringify({ action: "prepare", source,
      destination: join(source, "..", "renamed.zettel"), recordId: s.id }),
  });
  assert.equal(rename.status, 409);
  assert.match((await rename.json()).error, /record is syncing/);
  release();
  await until(()=>existsSync(join(s.b.dir,name)));
  assert.equal(readFileSync(join(s.b.dir,name),"utf8"),"slow attachment");
});

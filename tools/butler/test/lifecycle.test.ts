import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { serveRoots } from "../src/serve.ts";
import type { CustodyHandlers } from "../../zettel-cli/src/custody.ts";

/** Route-level fake: writes the minimal record shape the router serves. The REAL handlers'
 * behavior is unit-tested in tools/zettel-cli/test/custody.test.ts and integration-tested
 * over HTTP by the serve-verb test and the tracer (which run under tsx); THIS file's subject
 * is the routes — status codes, refusals, custody boundary, receipt passthrough. */
const fakeCustody = (heldRoot: string): CustodyHandlers => ({
  heldRoot,
  birth: (name: string, seat: string) => {
    if (!seat) throw new Error("birth needs a seat to own the birth transaction");
    const dir = join(heldRoot, `${name}.zettel`);
    if (existsSync(dir)) throw new Error(`a held record already lives at ${name}.zettel`);
    mkdirSync(join(dir, "txns"), { recursive: true });
    writeFileSync(join(dir, "base.json"), JSON.stringify({ blocks: [] }));
    writeFileSync(join(dir, "txns", `${seat}.0.json`), "{}");
    return { name };
  },
  exportTo: (dir: string, dest: string) => {
    if (existsSync(dest)) throw new Error(`export: ${dest} already exists; export refuses to overwrite`);
    cpSync(dir, dest, { recursive: true });
    return { dest, txns: 1, digest: "sha256:0000000000000000" };
  },
});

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

const RECORDS = "/.well-known/zettel/records";
const post = (base: string, path: string, body: unknown): Promise<Response> =>
  fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

test("birth, list, and serve a held record over the lifecycle API", async () => {
  const root = tmp("life-root-"); record(join(root, "margin.zettel"));
  const held = tmp("life-held-");
  const custody = fakeCustody(held);
  const { base, stop } = await serving(() => ({ kind: "ok", roots: [root] }), { heldRoot: held, custody });
  try {
    const born = await post(base, RECORDS, { name: "notebook", seat: "julian" });
    assert.equal(born.status, 201);
    assert.deepEqual(await born.json(), { name: "notebook", custody: "held" });

    const list = await (await fetch(`${base}${RECORDS}`)).json() as
      { name: string; custody: string; dir?: string }[];
    const byName = new Map(list.map((e) => [e.name, e]));
    assert.deepEqual(byName.get("notebook"), { name: "notebook", custody: "held" }, "a held record's path is private");
    assert.equal(byName.get("margin")?.custody, "file");
    assert.equal(byName.get("margin")?.dir, join(root, "margin.zettel"), "a file-backed record names its directory");

    assert.equal((await fetch(`${base}/notebook/doc`)).status, 200, "born, and immediately served");
  } finally { await stop(); }
});

// M2 (final review): spec §7 names a `signed` flag on "`zettel_list_records` AND the lifecycle
// list" -- `zettel_list_records` (mcp-tools.ts) had it; this route did not. `ServeOptions.signedOf`
// is TYPE-ONLY here (butler stays a zero-dependency relay; the real `classifyRecord` implementation
// lives in `serve-verb.ts`), so this is plumbing only -- a fake hook, proving it is called with
// each record's directory and its answer lands per-entry, and that its ABSENCE leaves every
// existing caller byte-identical (no `signed` key at all, not `signed: false`).
test("signedOf, when injected, adds a signed flag per record on the lifecycle list", async () => {
  const root = tmp("life-signed-root-"); record(join(root, "margin.zettel"));
  const held = tmp("life-signed-held-");
  const custody = fakeCustody(held);
  const calls: string[] = [];
  const signedOf = (dir: string): boolean => { calls.push(dir); return dir.endsWith("margin.zettel"); };
  const { base, stop } = await serving(() => ({ kind: "ok", roots: [root] }), { heldRoot: held, custody, signedOf });
  try {
    await post(base, RECORDS, { name: "notebook", seat: "julian" });
    const list = await (await fetch(`${base}${RECORDS}`)).json() as
      { name: string; custody: string; dir?: string; signed?: boolean }[];
    const byName = new Map(list.map((e) => [e.name, e]));
    assert.equal(byName.get("margin")?.signed, true, "the fake hook answered true for margin's directory");
    assert.equal(byName.get("notebook")?.signed, false, "the fake hook answered false for notebook's directory");
    assert.ok(calls.length >= 2, "the hook was called once per listed record");
  } finally { await stop(); }
});

test("signedOf absent: the lifecycle list carries no signed field at all -- byte-identical to every pre-M2 caller", async () => {
  const root = tmp("life-unsigned-root-"); record(join(root, "margin.zettel"));
  const held = tmp("life-unsigned-held-");
  const custody = fakeCustody(held);
  const { base, stop } = await serving(() => ({ kind: "ok", roots: [root] }), { heldRoot: held, custody }); // no signedOf
  try {
    await post(base, RECORDS, { name: "notebook", seat: "julian" });
    const list = await (await fetch(`${base}${RECORDS}`)).json() as Record<string, unknown>[];
    for (const entry of list) assert.equal("signed" in entry, false, `${JSON.stringify(entry)} must carry no "signed" key`);
  } finally { await stop(); }
});

// TASK 5 (spec §9): the sync block. `ServeOptions.syncOf` is TYPE-ONLY here for the identical
// reason `signedOf` is -- resolving a record's recordId/binding needs `@zettel/collaboration`'s
// `recordIdOf` and zettel-cli's own `sync-state.ts`, both zettel-cli concerns this
// zero-dependency relay must not import. The real implementation is wired in `serve-verb.ts`.
// This is plumbing only: a fake hook, proving it is called per record, that a `null` answer
// omits the `sync` key rather than writing one, and that the hook's ABSENCE leaves every existing
// caller byte-identical -- the same three-way contract `signedOf`'s own tests just proved.
test("syncOf, when injected, adds a sync block per record on the lifecycle list, and null omits the key", async () => {
  const root = tmp("life-sync-root-"); record(join(root, "margin.zettel"));
  const held = tmp("life-sync-held-");
  const custody = fakeCustody(held);
  const calls: string[] = [];
  const syncOf = (dir: string): { relay: string; recordId: string; pending: string[]; collisions: string[] } | null => {
    calls.push(dir);
    if (!dir.endsWith("margin.zettel")) return null;
    return { relay: "http://relay.example", recordId: "abc123", pending: [], collisions: ["julian.5-5.json"] };
  };
  const { base, stop } = await serving(() => ({ kind: "ok", roots: [root] }), { heldRoot: held, custody, syncOf });
  try {
    await post(base, RECORDS, { name: "notebook", seat: "julian" });
    const list = await (await fetch(`${base}${RECORDS}`)).json() as
      { name: string; custody: string; sync?: { relay: string; recordId: string; pending: string[]; collisions: string[] } }[];
    const byName = new Map(list.map((e) => [e.name, e]));
    assert.deepEqual(
      byName.get("margin")?.sync,
      { relay: "http://relay.example", recordId: "abc123", pending: [], collisions: ["julian.5-5.json"] },
      "the fake hook's binding for margin's directory lands verbatim",
    );
    assert.equal("sync" in (byName.get("notebook") ?? {}), false, "a null answer omits the sync key, never a null value");
    assert.ok(calls.length >= 2, "the hook was called once per listed record");
  } finally { await stop(); }
});

test("syncOf absent: the lifecycle list carries no sync field at all -- byte-identical to every pre-task-5 caller", async () => {
  const root = tmp("life-nosync-root-"); record(join(root, "margin.zettel"));
  const held = tmp("life-nosync-held-");
  const custody = fakeCustody(held);
  const { base, stop } = await serving(() => ({ kind: "ok", roots: [root] }), { heldRoot: held, custody }); // no syncOf
  try {
    await post(base, RECORDS, { name: "notebook", seat: "julian" });
    const list = await (await fetch(`${base}${RECORDS}`)).json() as Record<string, unknown>[];
    for (const entry of list) assert.equal("sync" in entry, false, `${JSON.stringify(entry)} must carry no "sync" key`);
  } finally { await stop(); }
});

test("birth refuses a name already on the shelf — either custody — and a server without custody", async () => {
  const root = tmp("life-collide-"); record(join(root, "margin.zettel"));
  const held = tmp("life-collide-held-");
  const custody = fakeCustody(held);
  const { base, stop } = await serving(() => ({ kind: "ok", roots: [root] }), { heldRoot: held, custody });
  try {
    assert.equal((await post(base, RECORDS, { name: "margin", seat: "julian" })).status, 409, "a file-backed name is taken");
    await post(base, RECORDS, { name: "notebook", seat: "julian" });
    assert.equal((await post(base, RECORDS, { name: "notebook", seat: "julian" })).status, 409, "a held name is taken");
    assert.equal((await post(base, RECORDS, { seat: "julian" })).status, 400, "no name");
    assert.equal((await post(base, RECORDS, { name: "x" })).status, 400, "no seat");
  } finally { await stop(); }

  const bare = await serving(() => ({ kind: "ok", roots: [root] }), {});
  try {
    assert.equal((await post(bare.base, RECORDS, { name: "y", seat: "julian" })).status, 503, "no custody, said out loud");
  } finally { await bare.stop(); }
});

test("an oversize body to the records route arrives at the client as a 400, not a dropped connection", async () => {
  // Row 5 of this slice's fixes: `readBody` used to `req.destroy()` in the same tick it
  // rejected, and req/res share one socket -- destroying the request could take the response
  // with it before the refusal was ever written. This asserts the OUTCOME a client actually
  // sees, not the internal ordering: a real fetch() over a real socket gets a 400 body back.
  const root = tmp("life-oversize-"); record(join(root, "margin.zettel"));
  const held = tmp("life-oversize-held-");
  const custody = fakeCustody(held);
  const { base, stop } = await serving(() => ({ kind: "ok", roots: [root] }), { heldRoot: held, custody });
  try {
    const oversize = "x".repeat(65536 + 1);
    const res = await fetch(`${base}${RECORDS}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "n", seat: "julian", padding: oversize }),
    });
    assert.equal(res.status, 400);
    const body = await res.json() as { error: string };
    assert.match(body.error, /body over 65536 bytes/, "the refusal sentence itself arrived, not just a dropped socket");
  } finally { await stop(); }
});

test("export materializes a held record and refuses a file-backed one", async () => {
  const root = tmp("life-export-"); record(join(root, "margin.zettel"));
  const held = tmp("life-export-held-");
  const custody = fakeCustody(held);
  const { base, stop } = await serving(() => ({ kind: "ok", roots: [root] }), { heldRoot: held, custody });
  try {
    await post(base, RECORDS, { name: "notebook", seat: "julian" });
    const dest = join(tmp("life-dest-"), "notebook.zettel");
    const res = await post(base, "/notebook/export", { dest });
    assert.equal(res.status, 200);
    const receipt = await res.json() as { dest: string; txns: number; digest: string };
    assert.equal(receipt.dest, dest);
    assert.equal(receipt.txns, 1);
    assert.match(receipt.digest, /^sha256:/, "a replica identity, quoted (docket 012)");
    assert.ok(existsSync(join(dest, "base.json")));
    assert.equal((await post(base, "/margin/export", { dest: join(tmp("x-"), "m.zettel") })).status, 409,
      "a file-backed record needs no export");
  } finally { await stop(); }
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { serveRoots } from "../src/serve.ts";
import { custodyHandlers } from "../../zettel-cli/src/custody.ts";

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
  const custody = custodyHandlers(held);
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

test("birth refuses a name already on the shelf — either custody — and a server without custody", async () => {
  const root = tmp("life-collide-"); record(join(root, "margin.zettel"));
  const held = tmp("life-collide-held-");
  const custody = custodyHandlers(held);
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

test("export materializes a held record and refuses a file-backed one", async () => {
  const root = tmp("life-export-"); record(join(root, "margin.zettel"));
  const held = tmp("life-export-held-");
  const custody = custodyHandlers(held);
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

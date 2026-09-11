import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { serveRoots, type ServeOptions } from "../src/serve.ts";

const bootRoot = (...names: readonly string[]): string => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "staff-route-")));
  for (const name of names) {
    const dir = join(root, `${name}.zettel`);
    mkdirSync(join(dir, "txns"), { recursive: true });
    writeFileSync(join(dir, "base.json"), '{"markOps":[],"runs":[],"v":1}');
  }
  return root;
};

const serving = async (
  root: string,
  opts: ServeOptions = {},
): Promise<{ base: string; stop: () => Promise<void> }> => {
  const server: Server = serveRoots(() => ({ kind: "ok", roots: [root] }), opts);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    base: `http://127.0.0.1:${port}`,
    stop: () => new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    }),
  };
};

test("the staff snapshot is GET-only, atomic, and receives a freshly walked shelf", async () => {
  const root = bootRoot("alpha", "beta");
  const baseFile = join(root, "alpha.zettel", "base.json");
  const before = readFileSync(baseFile, "utf8");
  const calls: { readonly name: string; readonly path: string }[][] = [];
  const snapshot = {
    runners: [{ seat: "cc/example", machine: { repos: [root], egress: "none" }, hasResumeArgv: true }],
    running: [], runs: [], records: [{ name: "alpha", signed: false }],
  } as const;
  const server = await serving(root, {
    staff: (shelf) => { calls.push([...shelf.docs]); return snapshot; },
  });
  try {
    const got = await fetch(`${server.base}/.well-known/zettel/staff`);
    assert.equal(got.status, 200);
    assert.deepEqual(await got.json(), snapshot);
    const etag = got.headers.get("etag");
    assert.ok(etag, "a staff reading carries its validator");
    assert.deepEqual(calls[0]?.map((doc) => doc.name).sort(), ["alpha", "beta"]);

    const unchanged = await fetch(`${server.base}/.well-known/zettel/staff`, {
      headers: { "if-none-match": etag },
    });
    assert.equal(unchanged.status, 304);
    assert.equal(await unchanged.text(), "", "a 304 carries no repeated snapshot body");

    const refused = await fetch(`${server.base}/.well-known/zettel/staff`, { method: "POST" });
    assert.equal(refused.status, 405);
    assert.equal(calls.length, 2, "the conditional GET revalidates; the wrong method never reaches the staff reader");
    assert.equal(readFileSync(baseFile, "utf8"), before, "reading staff changes no record byte");
  } finally { await server.stop(); }
});

test("staff without a reader is unavailable, never an empty roster", async () => {
  const server = await serving(bootRoot("alpha"));
  try {
    const response = await fetch(`${server.base}/.well-known/zettel/staff`);
    assert.equal(response.status, 503);
    assert.match(JSON.stringify(await response.json()), /staff reader/i);
  } finally { await server.stop(); }
});


test("Staff chrome is host-wide, including assets, without any record in the shelf", async () => {
  const server = await serving(bootRoot(), { staticDir: join(import.meta.dirname, "../../newsprint/web") });
  try {
    const response = await fetch(`${server.base}/.staff/staff.html?as=julian&view=zoom&record=notes`);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /id="staff-back"/);
    for (const asset of ["staff.js", "staff.css", "tokens.css"]) {
      const got = await fetch(`${server.base}/.staff/${asset}`);
      assert.equal(got.status, 200, asset);
    }
    assert.equal((await fetch(`${server.base}/.staff/staff.html`, { method: "HEAD" })).status, 200);
    assert.equal((await fetch(`${server.base}/.staff/staff.html`, { method: "POST" })).status, 405);
  } finally { await server.stop(); }
});

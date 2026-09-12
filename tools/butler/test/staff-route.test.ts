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
    // EVERY ASSET THE PAGE ACTUALLY ASKS FOR, read out of the page rather than listed here. Row
    // 114 turned staff.js into a TypeScript module bundled to dist/staff.js, and this list — a
    // hand-kept copy of the page's own <script> and <link> — went on asserting a file that no
    // longer exists while the page it claims to serve loaded a different one. A literal list of
    // asset names is a second source of truth about one page; the page is the first.
    const referenced = [...html.matchAll(/(?:src|href)="\.\/([^"]+)"/gu)].map((match) => match[1]!);
    assert.ok(referenced.includes("dist/staff.js"), `the page loads its module: ${referenced.join(", ")}`);
    // SOURCE ASSETS ONLY, and that distinction is the point. This served `staticDir` is the
    // SOURCE tree, where `dist/` does not exist until a bundler has run -- so asserting 200 on
    // the page's built module would assert that someone ran `build.mjs`, not that this route
    // serves chrome host-wide, which is what this test is for. Row 114 turned `staff.js` from a
    // source file into a bundled module and this list, a hand-kept copy of the page's own tags,
    // went on asserting a file that no longer exists. The packaged layout is gated where it is
    // real: `shell-staff.e2e.ts`, against a server serving a built dist.
    for (const asset of referenced.filter((name) => !name.startsWith("dist/"))) {
      const got = await fetch(`${server.base}/.staff/${asset}`);
      assert.equal(got.status, 200, asset);
    }
    assert.equal((await fetch(`${server.base}/.staff/staff.html`, { method: "HEAD" })).status, 200);
    assert.equal((await fetch(`${server.base}/.staff/staff.html`, { method: "POST" })).status, 405);
  } finally { await server.stop(); }
});

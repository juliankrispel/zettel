import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { serveRoots } from "../src/serve.ts";

// A HELD ROOT IS ONE MORE PLACE THE SHELF LOOKS. Custody is location-and-door,
// not format (spec §3): a held record is an ordinary base.json + txns/ directory
// living under the host's private root, served by the same record machinery.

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

test("a record under heldRoot is on the shelf and served, but heldRoot is not a configured root", async () => {
  const root = tmp("held-root-file-");
  record(join(root, "margin.zettel"));
  const held = tmp("held-root-held-");
  record(join(held, "notebook.zettel"));
  const { base, stop } = await serving(() => ({ kind: "ok", roots: [root] }), { heldRoot: held });
  try {
    const hello = await (await fetch(`${base}/.well-known/zettel`)).json() as
      { roots: string[]; documents: string[] };
    assert.deepEqual([...hello.documents].sort(), ["margin", "notebook"], "held records are on the shelf by NAME");
    assert.deepEqual(hello.roots, [root], "the handshake's roots are the CONFIGURED roots; the held root is the host's business");
    assert.equal((await fetch(`${base}/notebook/doc`)).status, 200, "a held record answers the ordinary record routes");
  } finally { await stop(); }
});

test("a heldRoot reached through a symlink still classifies its records as held, not file", async () => {
  // `scan()` REALPATHS every record it finds (shelf.ts). Every OTHER fixture in this file
  // realpaths its own heldRoot too (see `tmp()`), which is exactly what masks the bug this test
  // exists to catch: `custodyOf` compared against a merely-RESOLVED heldRoot, so a heldRoot
  // reached through a symlink made every held record misclassify as "file", leaking its private
  // `dir` and refusing export. This fixture deliberately does NOT realpath the symlink it hands
  // to `serveRoots` as `heldRoot` -- that is the whole point.
  const root = tmp("held-root-symlink-file-");
  record(join(root, "margin.zettel"));
  const realHeld = tmp("held-root-symlink-real-");
  record(join(realHeld, "notebook.zettel"));
  const parent = mkdtempSync(join(tmpdir(), "held-root-symlink-parent-"));
  const heldLink = join(parent, "held-link");
  symlinkSync(realHeld, heldLink);
  const { base, stop } = await serving(() => ({ kind: "ok", roots: [root] }), { heldRoot: heldLink });
  try {
    const records = await (await fetch(`${base}/.well-known/zettel/records`)).json() as
      { name: string; custody: string; dir?: string }[];
    const notebook = records.find((r) => r.name === "notebook");
    assert.ok(notebook !== undefined, "the held record is listed");
    assert.equal(notebook!.custody, "held", "a symlinked heldRoot must still classify its records as held");
    assert.equal(notebook!.dir, undefined, "a held record's private path must never leak");
  } finally { await stop(); }
});

test("a missing heldRoot directory is created, not reported unreachable", async () => {
  const root = tmp("held-root-mk-");
  record(join(root, "margin.zettel"));
  const held = join(tmp("held-root-mkbase-"), "held"); // does not exist yet
  const { base, stop } = await serving(() => ({ kind: "ok", roots: [root] }), { heldRoot: held });
  try {
    const hello = await (await fetch(`${base}/.well-known/zettel`)).json() as
      { unreachableRoots: { root: string }[] };
    assert.deepEqual(hello.unreachableRoots, [], "the host owns its held root and makes it, silently");
  } finally { await stop(); }
});

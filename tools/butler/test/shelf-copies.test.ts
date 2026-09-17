import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { AddressInfo } from "node:net";
import { serveRoots } from "../src/serve.ts";

test("the shelf names both copies and refreshes when one leaves the shelf", async () => {
  const root = mkdtempSync(join(tmpdir(), "shelf-copies-"));
  for (const name of ["board", "snapshot", "unrelated"]) {
    const dir = join(root, `${name}.zettel`);
    mkdirSync(join(dir, "txns"), { recursive: true });
    writeFileSync(join(dir, "base.json"), JSON.stringify({ blocks: [] }));
  }
  const server = serveRoots(() => ({ kind: "ok", roots: [root] }), {
    birthSaltOf: (dir) => dir.endsWith("unrelated.zettel") ? null : "salt",
    recordIdOf: (dir) => "shared",
  });
  try {
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    const response = await fetch(url);
    const list = await response.json();
    assert.deepEqual(list.find((e: { name: string }) => e.name === "board").copies, ["snapshot"]);
    assert.deepEqual(list.find((e: { name: string }) => e.name === "snapshot").copies, ["board"]);
    assert.equal(list.find((e: { name: string }) => e.name === "unrelated").copies, undefined);
    rmSync(join(root, "snapshot.zettel"), { recursive: true });
    const refreshed = await fetch(url, { headers: { "if-none-match": response.headers.get("etag")! } });
    assert.equal(refreshed.status, 200);
    assert.ok((await refreshed.json()).every((e: { copies?: string[] }) => e.copies === undefined));
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
    rmSync(root, { recursive: true, force: true });
  }
});

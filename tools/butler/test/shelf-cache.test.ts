import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { serveRoots } from "../src/serve.ts";

// THE SHELF IS NOT RE-WALKED ON EVERY REQUEST (2026-09-21).
//
// `refreshed()` used to walk every root on every answer that lists documents, on the rule that a
// listing is always worked out from disk. Measured on the owner's machine that day: one configured
// root held 24,600 directories and 2 records, a walk cost 2046ms, and the app's own server sat at
// 100% CPU while idle -- so a click on a record in the sidebar queued behind walks and appeared to
// hang. The walk now answers from a short-lived cache; a record this server itself makes drops the
// cache at once, so only changes made OUTSIDE the app wait for the window.

const record = (dir: string): string => {
  mkdirSync(join(dir, "txns"), { recursive: true });
  writeFileSync(join(dir, "base.json"), JSON.stringify({ blocks: [] }));
  return dir;
};

const tmp = (label: string): string => realpathSync(mkdtempSync(join(tmpdir(), label)));

const serving = async (
  rootsNow: () => { kind: "ok"; roots: readonly string[] },
  opts: Parameters<typeof serveRoots>[1] = {},
): Promise<{ base: string; server: Server; stop: () => Promise<void> }> => {
  const server: Server = serveRoots(rootsNow, opts);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const { port } = server.address() as AddressInfo;
  return {
    base: `http://127.0.0.1:${port}`,
    server,
    stop: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }),
  };
};

const documents = async (base: string): Promise<string[]> => {
  const hello = await (await fetch(`${base}/.well-known/zettel`)).json() as { documents: string[] };
  return [...hello.documents].sort();
};

test("repeat listings inside the window answer from one walk; past it, the next listing walks again", async () => {
  const root = tmp("shelf-cache-");
  record(join(root, "margin.zettel"));
  let clock = 1_000;
  const { base, stop } = await serving(() => ({ kind: "ok", roots: [root] }), {
    shelfCacheMs: 1_000, shelfSlowMs: 0, now: () => clock,
  });
  try {
    assert.deepEqual(await documents(base), ["margin"]);
    // A record made by somebody else, on disk, with no door involved.
    record(join(root, "ledger.zettel"));
    clock += 999;
    assert.deepEqual(await documents(base), ["margin"], "inside the window the last walk still answers");
    clock += 2;
    assert.deepEqual(await documents(base), ["ledger", "margin"], "past the window the walk runs again");
  } finally { await stop(); }
});

test("a walk this server is asked to forget is forgotten at once", async () => {
  const root = tmp("shelf-cache-drop-");
  record(join(root, "margin.zettel"));
  let clock = 1_000;
  const { base, server, stop } = await serving(() => ({ kind: "ok", roots: [root] }), {
    shelfCacheMs: 60_000, shelfSlowMs: 0, now: () => clock,
  });
  try {
    assert.deepEqual(await documents(base), ["margin"]);
    record(join(root, "ledger.zettel"));
    assert.deepEqual(await documents(base), ["margin"], "still inside a long window");
    (server as Server & { invalidateShelf: () => void }).invalidateShelf();
    assert.deepEqual(await documents(base), ["ledger", "margin"], "a local act does not wait for the window");
  } finally { await stop(); }
});

test("a change of roots is never held back by the window", async () => {
  const first = tmp("shelf-cache-roots-a-");
  const second = tmp("shelf-cache-roots-b-");
  record(join(first, "margin.zettel"));
  record(join(second, "ledger.zettel"));
  let roots: readonly string[] = [first];
  const clock = 1_000;
  const { base, stop } = await serving(() => ({ kind: "ok", roots }), { shelfCacheMs: 60_000, shelfSlowMs: 0, now: () => clock });
  try {
    assert.deepEqual(await documents(base), ["margin"]);
    roots = [first, second];
    assert.deepEqual(await documents(base), ["ledger", "margin"], "new roots are walked whatever the window says");
  } finally { await stop(); }
});

test("a slow walk is reported once, naming the root and what it cost", async () => {
  const root = tmp("shelf-cache-slow-");
  record(join(root, "margin.zettel"));
  const slow: { root: string; ms: number }[] = [];
  // Every `now()` reading advances the fake clock by 300ms, so the walk this server does looks
  // slow to it without this test having to make a slow directory.
  let clock = 0;
  const { base, stop } = await serving(() => ({ kind: "ok", roots: [root] }), {
    shelfCacheMs: 0, now: () => (clock += 300), onSlowShelf: (report) => slow.push(report),
  });
  try {
    await documents(base);
    await documents(base);
    assert.equal(slow.length, 1, "said once, not on every walk");
    assert.equal(slow[0]?.root, root, "the root that cost the time is named");
    assert.ok((slow[0]?.ms ?? 0) >= 250, `the cost is reported: ${slow[0]?.ms}ms`);
  } finally { await stop(); }
});

test("a fast walk says nothing", async () => {
  const root = tmp("shelf-cache-fast-");
  record(join(root, "margin.zettel"));
  const slow: unknown[] = [];
  let clock = 0;
  const { base, stop } = await serving(() => ({ kind: "ok", roots: [root] }), {
    shelfCacheMs: 0, now: () => (clock += 1), onSlowShelf: (report) => slow.push(report),
  });
  try {
    await documents(base);
    assert.deepEqual(slow, []);
  } finally { await stop(); }
});

test("a record born through this server's own door is on the shelf at once", async () => {
  const root = tmp("shelf-cache-birth-root-");
  record(join(root, "margin.zettel"));
  const held = tmp("shelf-cache-birth-held-");
  const clock = 1_000;
  const { base, stop } = await serving(() => ({ kind: "ok", roots: [root] }), {
    shelfCacheMs: 60_000,
    shelfSlowMs: 0,
    now: () => clock,
    heldRoot: held,
    custody: {
      heldRoot: held,
      birth: (name: string) => {
        record(join(held, `${name}.zettel`));
        return { name, dir: join(held, `${name}.zettel`), members: [], admitRefusal: null } as never;
      },
      exportTo: () => ({}) as never,
    },
  });
  try {
    assert.deepEqual(await documents(base), ["margin"]);
    const born = await fetch(`${base}/.well-known/zettel/records`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "ledger", seat: "julian" }),
    });
    assert.equal(born.status, 201, await born.text());
    assert.deepEqual(await documents(base), ["ledger", "margin"], "no window between making it and seeing it");
  } finally { await stop(); }
});

// A FAST SHELF KEEPS THE OLD RULE. Nobody pays staleness for a walk that costs nothing: this is
// why the change did not have to weaken a single existing test about listings reflecting disk.
test("a shelf that walks quickly is never answered from the window", async () => {
  const root = tmp("shelf-cache-fast-walk-");
  record(join(root, "margin.zettel"));
  let clock = 1_000;
  const { base, stop } = await serving(() => ({ kind: "ok", roots: [root] }), {
    shelfCacheMs: 60_000, shelfSlowMs: 50, now: () => clock,
  });
  try {
    assert.deepEqual(await documents(base), ["margin"]);
    record(join(root, "ledger.zettel"));
    assert.deepEqual(await documents(base), ["ledger", "margin"], "a cheap walk runs every time, as it always did");
  } finally { await stop(); }
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { serveRoots } from "../src/serve.ts";
import type { RootsRead } from "../../zettel-cli/src/roots.ts";

// THE ROOTS ARE A QUESTION, NOT A VALUE.
//
// Every gate here is unconstructible while `serveRoots` holds a frozen array: there is no second
// answer for it to notice. That also makes them the whole risk surface -- a reader that is read
// once, or only on a miss, fails exactly here.

// REALPATHED, because `shelfFor` is: on macOS mkdtemp hands back /var/... for /private/var/...
const bootRoot = (prefix: string, ...names: readonly string[]): string => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  for (const name of names) record(join(root, `${name}.zettel`));
  return root;
};

const record = (dir: string): string => {
  mkdirSync(join(dir, "txns"), { recursive: true });
  writeFileSync(join(dir, "base.json"), JSON.stringify({ blocks: [] }));
  return dir;
};

const serving = async (
  rootsNow: () => RootsRead,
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

const names = async (base: string): Promise<string[]> => {
  const res = await fetch(`${base}/`);
  assert.equal(res.status, 200);
  return ((await res.json()) as { name: string }[]).map((d) => d.name);
};

test("GATE 1: a root added while the server runs is served, with no restart", async () => {
  const first = bootRoot("live-a-", "margin");
  const second = bootRoot("live-b-", "roadmap");
  let roots = [first];
  const { base, stop } = await serving(() => ({ kind: "ok", roots }));
  try {
    assert.deepEqual(await names(base), ["margin"]);
    assert.equal((await fetch(`${base}/roadmap/doc`)).status, 404, "not yet on the shelf");
    roots = [first, second];                       // <- `zettel roots add`
    assert.deepEqual((await names(base)).sort(), ["margin", "roadmap"]);
    assert.notEqual((await fetch(`${base}/roadmap/doc`)).status, 404, "and now it routes");
  } finally { await stop(); }
});

test("GATE 1b: one handshake body never mixes stale roots with fresh documents", async () => {
  const first = bootRoot("live-m-", "margin");
  const second = bootRoot("live-n-", "roadmap");
  let roots = [first];
  const { base, stop } = await serving(() => ({ kind: "ok", roots }));
  try {
    await fetch(`${base}/.well-known/zettel`);
    roots = [first, second];
    // THE FIRST handshake after the change. A second would pass either way -- the first request
    // is what updates the cache, so asking twice hides the defect this gate exists for.
    const facts = (await (await fetch(`${base}/.well-known/zettel`)).json()) as {
      roots: string[]; documents: string[];
    };
    assert.deepEqual(facts.documents.sort(), ["margin", "roadmap"]);
    assert.deepEqual([...facts.roots].sort(), [first, second].sort(),
      "edit.ts rebuilds a shelf from these roots -- they must describe the same moment as the documents");
  } finally { await stop(); }
});

test("GATE 2: a root removed while the server runs stops being served", async () => {
  const first = bootRoot("live-c-", "margin");
  const second = bootRoot("live-d-", "roadmap");
  let roots = [first, second];
  const { base, stop } = await serving(() => ({ kind: "ok", roots }));
  try {
    assert.deepEqual((await names(base)).sort(), ["margin", "roadmap"]);
    roots = [first];                                // <- `zettel roots remove`
    assert.deepEqual(await names(base), ["margin"]);
    assert.equal((await fetch(`${base}/roadmap/doc`)).status, 404);
  } finally { await stop(); }
});

test("GATE 3: a new document under an EXISTING root still appears with no restart", async () => {
  const root = bootRoot("live-e-", "margin");
  const roots = [root];
  const { base, stop } = await serving(() => ({ kind: "ok", roots }));
  try {
    assert.deepEqual(await names(base), ["margin"]);
    record(join(root, "later.zettel"));            // the roots did NOT change
    assert.notEqual((await fetch(`${base}/later/doc`)).status, 404, "the miss-refresh must survive");
    assert.deepEqual((await names(base)).sort(), ["later", "margin"]);
  } finally { await stop(); }
});

test("GATE 4: a colliding root lengthens the name, and the OLD short name stops resolving on a HIT", async () => {
  const first = bootRoot("live-f-", "margin");
  const second = realpathSync(mkdtempSync(join(tmpdir(), "live-g-")));
  record(join(second, "margin.zettel"));           // a second document called margin
  let roots = [first];
  const { base, stop } = await serving(() => ({ kind: "ok", roots }));
  try {
    // ONE SEGMENT, AND THAT IS THE WHOLE REASON THIS GATE WORKS. `split()` walks the path
    // longest-first, so `/margin/doc` asks for `margin/doc` FIRST -- a miss -- and the miss path
    // re-walks the roots, leaving the shelf already fresh by the time `margin` is tried. A
    // two-segment request therefore passes under miss-only invalidation, which is exactly the
    // implementation this gate exists to fail. `/margin/` consults the shelf ONCE, on a hit, and
    // nothing refreshes it on the way.
    //
    // 404 IS THE PASS HERE, and it is a 404 with a body: no static dir is mounted in this fixture,
    // so a resolved name with no record route left to answer it says `no route for GET /`. That is
    // what distinguishes it from `no document named ...`, which is what a name that did NOT
    // resolve would say -- without checking the body, the before-leg would pass on a broken shelf.
    const before = await fetch(`${base}/margin/`);
    assert.equal(before.status, 404, "unique, so it resolves -- and then finds no route");
    assert.match(JSON.stringify(await before.json()), /no route for/u, "resolved, not unknown");
    roots = [first, second];
    // Miss-only invalidation passes every other gate here and fails this one: `margin` still HITS
    // the stale shelf, and would be served as though it named one document.
    assert.equal((await fetch(`${base}/margin/`)).status, 409, "ambiguity refuses, never guesses");
  } finally { await stop(); }
});

test("GATE 5: an unreadable roots.json holds the LAST GOOD roots -- never an empty shelf", async () => {
  const root = bootRoot("live-h-", "margin");
  let read: RootsRead = { kind: "ok", roots: [root] };
  const { base, stop } = await serving(() => read);
  try {
    assert.deepEqual(await names(base), ["margin"]);
    read = { kind: "unreadable", reason: "roots.json is not valid JSON: Unexpected end of input" };
    assert.deepEqual(await names(base), ["margin"], "a half-saved config must not empty the shelf");
    assert.equal((await fetch(`${base}/margin/doc`)).status, 200, "and documents keep resolving");
    read = { kind: "ok", roots: [root] };
    assert.deepEqual(await names(base), ["margin"], "and it recovers when the file is whole again");
  } finally { await stop(); }
});

test("construction is STRICT -- there is no last good yet, so an unreadable config refuses to bind", () => {
  assert.throws(
    () => serveRoots(() => ({ kind: "unreadable", reason: "roots.json is not valid JSON" })),
    /roots\.json/u,
    "an empty shelf at boot is the silent degradation this whole change exists to prevent",
  );
});

test("GATE 9: a throw from the roots reader answers 503 and leaves the process alive", async () => {
  const root = bootRoot("live-i-", "margin");
  let calls = 0;
  // Succeeds for CONSTRUCTION, throws for every request after -- an injected fault, not a
  // reproduction. A backstop proven by "we could not make it fire" is decoration.
  const { base, stop } = await serving(() => {
    if (calls++ > 0) throw new Error("injected: the shelf could not be read");
    return { kind: "ok", roots: [root] };
  });
  try {
    const first = await fetch(`${base}/`);
    assert.equal(first.status, 503, "a shelf that cannot be read is unavailable, not fatal");
    assert.match(JSON.stringify(await first.json()), /injected/u, "and it says why");
    const second = await fetch(`${base}/`);
    assert.equal(second.status, 503, "the process is still here to answer a second time");
  } finally { await stop(); }
});

test("GATE 6+7: an unreachable root is NAMED by the handshake while the others keep serving", async () => {
  const good = bootRoot("live-j-", "margin");
  const gone = join(realpathSync(mkdtempSync(join(tmpdir(), "live-k-"))), "vanished");
  mkdirSync(gone, { recursive: true });
  record(join(gone, "ghost.zettel"));
  const roots = [good, gone];
  const { base, stop } = await serving(() => ({ kind: "ok", roots }));
  try {
    assert.deepEqual((await names(base)).sort(), ["ghost", "margin"], "both, while both are there");
    rmSync(gone, { recursive: true, force: true });          // the volume goes away

    // THE FIRST REQUEST AFTER THE CHANGE, and it must be the handshake. `names()` is a GET /,
    // which calls refreshed() itself -- asking it first would hand the handshake an already-fresh
    // `built.unreachable` and the gate would pass even if helloJson never refreshed. Same trap
    // GATE 1b exists for, one field over.
    const facts = (await (await fetch(`${base}/.well-known/zettel`)).json()) as {
      documents: string[];
      unreachableRoots: { root: string; reason: string }[];
      rootsProblem: string | null;
    };
    assert.deepEqual(facts.documents, ["margin"], "the reachable root keeps serving");
    assert.equal(facts.unreachableRoots.length, 1, "an absence must never be unexplained");
    assert.equal(facts.unreachableRoots[0]!.root, gone);
    assert.match(facts.unreachableRoots[0]!.reason, /ENOENT|does not exist/u);
    assert.equal(facts.rootsProblem, null, "the CONFIG is fine; a FOLDER is not -- different lines");
  } finally { await stop(); }
});

test("an unreadable roots.json is reported as rootsProblem, distinct from an unreachable root", async () => {
  const root = bootRoot("live-l-", "margin");
  let read: RootsRead = { kind: "ok", roots: [root] };
  const { base, stop } = await serving(() => read);
  try {
    read = { kind: "unreadable", reason: "roots.json is not valid JSON: Unexpected end of input" };
    const facts = (await (await fetch(`${base}/.well-known/zettel`)).json()) as {
      unreachableRoots: unknown[]; rootsProblem: string | null; documents: string[];
    };
    assert.deepEqual(facts.documents, ["margin"], "still serving from last good");
    assert.equal(facts.unreachableRoots.length, 0, "no FOLDER is unreachable");
    assert.match(facts.rootsProblem ?? "", /not valid JSON/u, "the CONFIG is what is wrong");
  } finally { await stop(); }
});

test("the per-record cache rebinds when a NAME starts naming a different directory", async () => {
  // The cache used to be keyed by NAME. Two roots that never coexist, each holding a "margin"
  // whose base.json differs -- swapping which root is configured swaps which directory "margin"
  // means, and `GET /margin/doc` must follow that, not keep answering from whichever directory
  // happened to be cached first under that name.
  const rootA = realpathSync(mkdtempSync(join(tmpdir(), "live-rebind-a-")));
  mkdirSync(join(rootA, "margin.zettel", "txns"), { recursive: true });
  writeFileSync(join(rootA, "margin.zettel", "base.json"), JSON.stringify({ blocks: ["from-A"] }));

  const rootB = realpathSync(mkdtempSync(join(tmpdir(), "live-rebind-b-")));
  mkdirSync(join(rootB, "margin.zettel", "txns"), { recursive: true });
  writeFileSync(join(rootB, "margin.zettel", "base.json"), JSON.stringify({ blocks: ["from-B"] }));

  let roots = [rootA];
  const { base, stop } = await serving(() => ({ kind: "ok", roots }));
  try {
    const first = await (await fetch(`${base}/margin/doc`)).json() as { base: { blocks: string[] } };
    assert.deepEqual(first.base.blocks, ["from-A"], "warms the per-record cache against rootA's directory");

    roots = [rootB];                                // <- rootA drops out, rootB takes its place
    const second = await (await fetch(`${base}/margin/doc`)).json() as { base: { blocks: string[] } };
    assert.deepEqual(second.base.blocks, ["from-B"],
      "the SAME name now means a different directory -- the cache must follow the path, not the name");
  } finally { await stop(); }
});

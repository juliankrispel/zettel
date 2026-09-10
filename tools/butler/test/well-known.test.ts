import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { serveRoots } from "../src/serve.ts";
import { PROTOCOL_VERSION } from "../src/protocol.ts";

// THE HANDSHAKE, SERVER SIDE.
//
// A discovery file says where a server is. It is a HINT: the process it names may be dead, may be
// somebody else's, may be a build that predates a wire change. This route is what turns the hint
// into a fact — one request that says "this is a zettel server, it speaks protocol N, and here is
// what is on its shelf". Every caller's staleness branch hangs off it.

// REALPATHED, because `shelfFor` is: on macOS mkdtemp hands back /var/... for /private/var/...,
// so a fixture comparing the two strings fails on the shelf being right. Same helper, same reason,
// as `many-documents.test.ts`.
const bootRoot = (...names: readonly string[]): string => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "well-known-")));
  for (const name of names) record(join(root, `${name}.zettel`));
  return root;
};

const record = (dir: string): string => {
  mkdirSync(join(dir, "txns"), { recursive: true });
  writeFileSync(join(dir, "base.json"), JSON.stringify({ blocks: [] }));
  return dir;
};

const serving = async (
  root: string,
  opts: Parameters<typeof serveRoots>[1] = {},
): Promise<{ base: string; stop: () => Promise<void> }> => {
  const server: Server = serveRoots(() => ({ kind: "ok", roots: [root] }), opts);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const { port } = server.address() as AddressInfo;
  return {
    base: `http://127.0.0.1:${port}`,
    stop: () => new Promise<void>((r) => server.close(() => r())),
  };
};

interface WellKnown {
  protocol: number;
  epoch: string;
  pid: number;
  roots: string[];
  documents: string[];
  unreachableRoots: { root: string; reason: string }[];
  rootsProblem: string | null;
}

test("GET /.well-known/zettel names the protocol this build speaks and the documents on the shelf", async () => {
  const root = bootRoot("margin", "roadmap");
  const { base, stop } = await serving(root);
  try {
    const res = await fetch(`${base}/.well-known/zettel`);
    assert.equal(res.status, 200, "the handshake route must answer");
    assert.match(res.headers.get("content-type") ?? "", /application\/json/);
    const facts = (await res.json()) as WellKnown;
    assert.equal(facts.protocol, PROTOCOL_VERSION, "the number a client compares against is THIS build's");
    // The epoch names this process's memory; the pid names the process to act on when a client
    // has to refuse it. Both are the difference between "something is there" and "THAT is there".
    assert.ok(typeof facts.epoch === "string" && facts.epoch.length > 0, "an epoch, or a park cannot be judged");
    assert.equal(facts.pid, process.pid, "the pid is the serving process's own");
    assert.deepEqual(facts.roots, [root]);
    assert.deepEqual([...facts.documents].sort(), ["margin", "roadmap"], "the shelf, by NAME");
  } finally { await stop(); }
});

test("a document cannot shadow the well-known route, and the route shadows no document", async () => {
  // WHY THIS PATH AND NOT `/hello`. A document could legitimately be called `hello`, and then the
  // handshake route eats a real document — a whitelist that grows a hole the moment somebody names
  // a file badly. `shelf.ts`'s `scan` prunes every directory whose name starts with `.`, so no
  // document name's first segment can begin with a dot: `/.well-known/...` is UNCONSTRUCTIBLE as a
  // document path rather than merely reserved.
  //
  // The fixture builds both halves of the trap: a document actually named `hello`, and a real,
  // well-formed record sitting exactly where a document would have to live to be addressed at
  // `/.well-known/zettel`.
  const root = bootRoot("hello");
  record(join(root, ".well-known", "zettel.zettel"));

  const { base, stop } = await serving(root);
  try {
    const shelf = (await (await fetch(`${base}/`)).json()) as { name: string; path: string }[];
    assert.deepEqual(shelf.map((d) => d.name), ["hello"], "the dot-directory's record is not on the shelf at all");

    const facts = (await (await fetch(`${base}/.well-known/zettel`)).json()) as WellKnown;
    assert.equal(facts.protocol, PROTOCOL_VERSION, "the route answers, not the record hiding under the dot");
    assert.deepEqual(facts.documents, ["hello"]);

    // ...and the name that WOULD have collided under the rejected `/hello` design still reaches
    // its own document. The route costs no name.
    assert.equal((await fetch(`${base}/hello/doc`)).status, 200, "a document named `hello` is untouched");
  } finally { await stop(); }
});

test("the well-known route answers even when the server is also serving the editor chrome", async () => {
  // ORDERING, stated as a property rather than left to reading order: the chrome serves
  // `index.html` for any name-with-a-trailing-slash and falls back to static files for anything a
  // record does not claim. A handshake matched after either of those answers a page to a client
  // that asked a protocol question.
  const root = bootRoot("margin");
  const staticDir = realpathSync(mkdtempSync(join(tmpdir(), "well-known-chrome-")));
  writeFileSync(join(staticDir, "index.html"), "<!doctype html><title>editor</title>");
  mkdirSync(join(staticDir, ".shell"));
  writeFileSync(join(staticDir, ".shell", "index.html"), "<!doctype html><title>editor</title>");
  const { base, stop } = await serving(root, { staticDir });
  try {
    const res = await fetch(`${base}/.well-known/zettel`);
    assert.equal(res.status, 200);
    const facts = (await res.json()) as WellKnown;
    assert.equal(facts.protocol, PROTOCOL_VERSION, "a protocol answer, not a page");
    // Prove the fixture: the chrome really is mounted, so the assertion above is about ordering
    // and not about a server that has no page to shadow it with.
    assert.match(await (await fetch(`${base}/margin/`)).text(), /<title>editor<\/title>/);
  } finally { await stop(); }
});


test("identity reports the running version and re-reads the global seat", async () => {
  let seat: string | null = "julian";
  const { base, stop } = await serving(bootRoot(), { version: "0.86.2", seatFor: () => seat });
  try {
    const read = async () => (await (await fetch(`${base}/.well-known/zettel`)).json()) as { version: string; seat: string | null; protocol: number };
    assert.equal((await read()).version, "0.86.2");
    assert.equal((await read()).seat, "julian");
    seat = null;
    assert.equal((await read()).seat, null);
    assert.equal((await read()).protocol, 6);
  } finally { await stop(); }
});

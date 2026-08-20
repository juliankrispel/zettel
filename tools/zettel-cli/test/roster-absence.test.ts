import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:http";
import * as net from "node:net";
import { fetchRoster } from "../src/watch/dispatch.ts";
import { routeOf, docName } from "./stub-routes.ts";

const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(CLI_DIR, "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));
const seat = (s: string) => ({ ...process.env, ZETTEL_AGENT: s, ZETTEL_NO_BROWSER: "1" });

// ASYNC spawn, never spawnSync, when an in-process stub server has to answer the child while it
// runs. `spawnSync` blocks the calling process's event loop for the child's ENTIRE lifetime --
// including any in-process `http.Server` the same test created -- so a stub server can never
// service a request from a synchronously-spawned child no matter how fast it would otherwise
// respond. Measured while building the test below: with `spawnSync`, `fetchRoster`'s 100ms budget
// failed 3/3 with "did not answer within 100ms" and the stub's own request handler never even
// fired, because the parent's loop was parked for the whole ~220-260ms child lifetime. This is
// the mechanism `docs/cli-roster-flake-finding.md` names as a hypothesis ("a synchronous child
// spawn parks the event loop hosting the stub") -- confirmed here, not by that file's tests.
const spawnCli = (args: readonly string[], env: NodeJS.ProcessEnv): Promise<{ status: number | null; stdout: string; stderr: string }> =>
  new Promise((resolve) => {
    const proc = spawn("node", [...args], { env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    proc.stdout.on("data", (b) => { stdout += String(b); });
    proc.stderr.on("data", (b) => { stderr += String(b); });
    proc.on("exit", (code) => resolve({ status: code, stdout, stderr }));
  });

const closedPort = (): Promise<number> =>
  new Promise((res) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address() as net.AddressInfo;
      srv.close(() => res(port)); // free it again: nothing is listening there now
    });
  });

// WHY THE CAUSE MATTERS. Under idle-exit, "no butler at that address" stops being unusual, and
// an agent reading "unavailable within 100ms" reasonably concludes "slow, maybe retry" when the
// truth is "nothing is listening, and here is how to get one back". A wrong diagnosis that
// arrives promptly is still a wrong diagnosis.

test("a refused connection is reported as refused, not as slow", async () => {
  const port = await closedPort();
  const read = await fetchRoster(`http://127.0.0.1:${port}`, 100);
  assert.equal(read.reachable, false);
  assert.equal(read.failure, "refused");
});

test("a butler that accepts but never answers is reported as a timeout", async () => {
  const srv = net.createServer(() => { /* accept, never respond */ });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
  const { port } = srv.address() as net.AddressInfo;
  try {
    const read = await fetchRoster(`http://127.0.0.1:${port}`, 100);
    assert.equal(read.reachable, false);
    assert.equal(read.failure, "timeout");
  } finally {
    srv.close();
  }
});

test("a butler that answers with something unusable is neither refused nor slow", async () => {
  // The first two cases return early inside the `try` (`!res.ok`, `!Array.isArray`) -- neither
  // ever reaches the `catch` block's own `failed("unusable")` fallthrough at dispatch.ts:71. That
  // line was unguarded: mutating it to `failed("no-butler")` left 24/24 green, because nothing in
  // this file's first two cases routes there. "malformed json body" does: a non-JSON body makes
  // `res.json()` THROW inside the try, which is caught, and which is neither a TimeoutError nor an
  // ECONNREFUSED cause -- the one route to the catch's own default branch other than a network-
  // level refusal or timeout.
  // ASKED-FOR PATHS ARE RECORDED, NOT MERELY ANSWERED. These stubs answer every path identically,
  // which makes them structurally unable to notice a route change: under one-window-many-documents
  // `/roster` becomes `/<name>/roster`, and a stub that ignores `req` would keep classifying the
  // failure correctly while the CLI asked for the wrong document -- or, in the query-before-path
  // shape, for no path at all. 404-ing the unexpected path would NOT fix it, because a 404 is
  // itself "unusable" and the assertion below would still hold. Only asserting what was asked can
  // tell the two apart.
  for (const [label, handler] of [
    ["500", (_: unknown, res: any) => { res.writeHead(500); res.end("no"); }],
    ["not an array", (_: unknown, res: any) => { res.writeHead(200, { "content-type": "application/json" }); res.end('{"seats":[]}'); }],
    ["malformed json body", (_: unknown, res: any) => { res.writeHead(200, { "content-type": "application/json" }); res.end("not json at all {"); }],
  ] as const) {
    const asked: string[] = [];
    const srv = createServer(((req: any, res: any) => { asked.push(routeOf(req.url)); handler(req, res); }) as never);
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
    const { port } = srv.address() as net.AddressInfo;
    try {
      const read = await fetchRoster(`http://127.0.0.1:${port}`, 500);
      assert.equal(read.reachable, false, label);
      assert.equal(read.failure, "unusable", label);
      assert.deepEqual(asked, ["/roster"], `${label}: the roster was asked for at the wrong path`);
    } finally {
      srv.close();
    }
  }
});

test("a connection torn down mid-request is reported as vanished, not as unusable", async () => {
  // MEASURED (whole-branch review, 30 trials aimed at the idle-exit deadline ±8ms): ECONNREFUSED
  // 15, ECONNRESET 12, UND_ERR_SOCKET 1, live 2. A connection already in the kernel's accept queue
  // at the moment the butler exits gets torn down AFTER accept, which is a different error shape
  // from a refusal at connect time (dispatch.ts's ECONNREFUSED branch) -- but the same user-facing
  // fact: nothing is there any more. Two server shapes cover both measured codes: destroying the
  // socket immediately after accept (ECONNRESET), and destroying it mid-response after headers are
  // already sent (UND_ERR_SOCKET, undici's "other side closed").
  for (const [label, mkServer] of [
    [
      "ECONNRESET (destroyed immediately after accept)",
      () => net.createServer((sock) => { sock.destroy(); }),
    ],
    [
      "UND_ERR_SOCKET (destroyed mid-response)",
      () =>
        createServer((_req: unknown, res: any) => {
          res.writeHead(200, { "content-type": "application/json", "content-length": "100" });
          res.write('{"partial":');
          setTimeout(() => res.destroy(), 20);
        }),
    ],
  ] as const) {
    const srv = mkServer();
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
    const { port } = srv.address() as net.AddressInfo;
    try {
      const read = await fetchRoster(`http://127.0.0.1:${port}`, 1500);
      assert.equal(read.reachable, false, label);
      assert.equal(read.failure, "vanished", label);
    } finally {
      srv.close();
    }
  }
});

test("a refused connection at a dual-stack localhost is still reported as refused", async () => {
  // localhost resolves to BOTH ::1 and 127.0.0.1, so a refusal there arrives wrapped in an
  // AggregateError rather than a plain Error -- measured: the AggregateError's own `.code` is
  // still ECONNREFUSED, which is why fetchRoster's check does not need to unwrap it. This is the
  // one code path the header comment's dual-stack claim describes but no test, until now, ran.
  const port = await closedPort();
  const read = await fetchRoster(`http://localhost:${port}`, 100);
  assert.equal(read.reachable, false);
  assert.equal(read.failure, "refused");
});

test("no butler configured is its own answer, not a failed read", async () => {
  const read = await fetchRoster(null, 100);
  assert.equal(read.reachable, false);
  assert.equal(read.failure, "no-butler");
});

test("a reply against an idle-exited butler is still written, and says what was not minted", async () => {
  const home = mkdtempSync(join(tmpdir(), "roster-absence-"));
  const rec = join(home, "r.zettel");
  const port = await closedPort();
  try {
    execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "init", rec], { env: seat("julian") });
    // `init` alone leaves one EMPTY paragraph block, and `comment` refuses those ("cannot comment
    // an empty block") -- so the fixture needs real content on disk before it has anything
    // commentable. `append` is the door that gives us both text and, on its own stdout, a
    // `block=<handle>` line to grab.
    const appended = execFileSync(
      "node",
      ["--import", TSX_LOADER, CLI_ENTRY, "append", rec, "Hello world"],
      { env: seat("julian"), encoding: "utf8" },
    );
    const before = readdirSync(join(rec, "txns")).length;
    const handle = appended.match(/block=(\S+)/)?.[1];
    assert.ok(handle, "the fixture must actually produce a block handle before it is used");

    // Options are legal only BEFORE a free-text verb's prose (args.ts's `TEXT_AFTER`: `comment`
    // stops option-scanning once verb+dir+handle are seen), so `--server` has to sit ahead of
    // "comment", not trail after the text -- trailing there makes it literal prose, not a flag,
    // and the roster read silently never happens. Same class the CLI's own parser calls out by
    // name: "a silently-dropped --servr http://... is a command that did something other than
    // what was asked while reporting success."
    const run = spawnSync(
      "node",
      ["--import", TSX_LOADER, CLI_ENTRY, "--agent", "cc/writer", "--server", `http://127.0.0.1:${port}`,
       "comment", rec, handle, "hello @cc/never-written"],
      { env: seat("cc/writer"), encoding: "utf8" },
    );

    assert.equal(run.status, 0, "a dead butler costs a mention, never the write");
    assert.ok(readdirSync(join(rec, "txns")).length > before, "the comment must be on disk");

    assert.match(run.stderr, /connection refused/, "name the cause");
    assert.match(run.stderr, /zettel edit/, "name the escape");
    assert.match(run.stderr, /NOT be minted/, "state what was lost, rather than leaving an absence to infer");
    assert.doesNotMatch(run.stderr, /within 1500ms/, "a refused connection never approached the budget");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

// The "unreadable roster" wording (index.ts's rosterAbsenceLines, `failure === "unusable"`) was
// only ever pinned at fetchRoster's own classification level (the "answers with something
// unusable" test above) -- never through the CLI, the way `refused` is pinned end-to-end just
// above and `timeout` is in reply-mentions.test.ts. This closes that gap: a real butler process
// that answers 200 with a body that parses as JSON but is not an array of seats.
test("a butler that answers with an unreadable roster still writes, and says so end-to-end", async () => {
  const home = mkdtempSync(join(tmpdir(), "roster-absence-"));
  const rec = join(home, "r.zettel");
  const asked: string[] = [];
  const srv = createServer((req, res) => {
    asked.push(routeOf(req.url ?? ""));
    res.writeHead(200, { "content-type": "application/json" });
    res.end('{"seats":[]}'); // 200 and valid JSON, but not itself an array -- fetchRoster's
    // own "unusable" fallthrough (dispatch.ts's `!Array.isArray(seats)` check), the same shape
    // exercised at the unit level by "a butler that answers with something unusable" above.
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
  const { port } = srv.address() as net.AddressInfo;
  try {
    execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "init", rec], { env: seat("julian") });
    const appended = execFileSync(
      "node",
      ["--import", TSX_LOADER, CLI_ENTRY, "append", rec, "Hello world"],
      { env: seat("julian"), encoding: "utf8" },
    );
    const before = readdirSync(join(rec, "txns")).length;
    const handle = appended.match(/block=(\S+)/)?.[1];
    assert.ok(handle, "the fixture must actually produce a block handle before it is used");

    // spawnCli, not spawnSync: this test's own `srv` is an in-process http.Server on THIS event
    // loop, and only an async spawn leaves that loop free to service it while the child waits on
    // the minting path's bounded roster budget -- see spawnCli's own comment for what spawnSync did here.
    // The flag names the ORIGIN ONLY; the CLI derives the document half of the base from `rec`,
    // the dir it was already given (src/server-address.ts). Which is precisely what the recorded
    // path below is here to prove -- the request still lands on `/<name>/roster`, and that name
    // came from the directory rather than from anything the caller typed twice.
    const run = await spawnCli(
      ["--import", TSX_LOADER, CLI_ENTRY, "--agent", "cc/writer", "--server", `http://127.0.0.1:${port}`,
       "comment", rec, handle, "hello @cc/never-written"],
      seat("cc/writer"),
    );

    assert.equal(run.status, 0, "an unreadable roster costs a mention, never the write");
    assert.ok(readdirSync(join(rec, "txns")).length > before, "the comment must be on disk");

    assert.match(run.stderr, /answered, but its roster was unreadable/, "name the cause end-to-end");
    assert.match(run.stderr, /zettel edit/, "name the escape");
    assert.match(run.stderr, /NOT be minted/, "state what was lost, rather than leaving an absence to infer");
    // The end-to-end path asked for the roster where it claims to. Without this the test passes
    // while the CLI asks for a route that does not exist: an unreachable roster and a MISADDRESSED
    // one produce identical stderr, and only one of them is the behaviour under test.
    assert.deepEqual(asked, [`/${docName(rec)}/roster`], "the roster was asked for at the wrong path");
  } finally {
    srv.close();
    rmSync(home, { recursive: true, force: true });
  }
});

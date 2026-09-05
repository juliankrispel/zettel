import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { docName, routeOf } from "./stub-routes.ts";

// Review finding on Task 10 (reply-branches slice, 2026-08-21): `branchRootFor` and the CLI's
// branch-carrying `POST /working` had zero coverage that drove the REAL resolution path -- every
// existing gate (butler broadcast, agent-work derivation, pane DOM) started from a hand-built
// `branch` value. `branch-root.test.ts` (same PR) now unit-tests `branchRootFor` itself directly;
// this file is the one integration-shaped test the finding also asked for -- it drives the actual
// CLI verb (`watch --next --json`, which is `printWake`'s own door) against a REAL record built
// with real reply txns, and inspects the literal bytes `markWorking` posts to a stub butler.
//
// The wake is FABRICATED at the SSE layer only (a hand-written `event: mention` frame naming a
// real txn file already on disk) -- this file does not need the butler's own mention/audience
// routing to be correct (that is `tools/butler/test/branch-routing.test.ts`'s job); it only needs
// `wakeContextFromFile` to read a real reply marker off a real file, which is exactly what
// `printWake` does for any wake, fabricated or not.

const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(CLI_DIR, "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));

const txnNames = (dir: string): Set<string> =>
  new Set((readdirSync(join(dir, "txns"), { recursive: true }) as string[]).filter((n) => String(n).endsWith(".json")).map(String));

// The one new file a command minted, by set difference -- filenames are seat+counter-range
// tokens and do not sort chronologically once a range hits two digits, so this is the only
// reliable way to name "the file that write just produced" (same recipe as
// reply-branches.test.ts's `newFiles` and handles.test.ts's wake-file test).
const oneNewFile = (dir: string, before: Set<string>, why: string): string => {
  const added = [...txnNames(dir)].filter((f) => !before.has(f));
  assert.equal(added.length, 1, `${why}: expected exactly one new txn file, got ${JSON.stringify(added)}`);
  return added[0]!;
};

const eventFrame = (event: string, payload: unknown): string => `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;

/**
 * Builds a real record with a real 3-turn branch (root + two nested replies) and returns the
 * thread handle, the root's own reply handle, and the DEEPEST turn's txn filename -- the file a
 * wake naming that turn would reference on disk.
 */
const buildBranchRecord = (root: string): { dir: string; thread: string; r0: string; r2: string; deepFile: string } => {
  const dir = join(root, "record.zettel");
  const env = { ...process.env, XDG_CONFIG_HOME: join(root, "config") };
  const run = (args: string[], agent: string): string => execFileSync(
    "node", ["--import", TSX_LOADER, CLI_ENTRY, "--agent", agent, ...args],
    { cwd: root, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
  run(["init", dir], "julian");
  run(["append", dir, "A paragraph worth discussing."], "julian");
  const block = run(["find", dir, "worth discussing"], "julian").trim().split("\t")[0]!;
  run(["comment", dir, block, "Root turn."], "julian"); // thread H + root reply r0, referenceless
  const thread = /thread=(\S+)/.exec(run(["read", dir, "--comments"], "julian"))![1]!;
  const r0 = /reply=(\S+)/.exec(run(["read", dir, "--thread", thread], "julian"))![1]!;

  run(["reply", dir, `reply=${r0}`, "First follow-up."], "nik");
  // Two live replies exist on the thread now; the branch turn nik just minted is whichever one
  // is not r0 -- `read --thread` prints one `reply=` per row, in record order.
  const r1 = readReplyHandles(run(["read", dir, "--thread", thread], "julian")).find((h) => h !== r0)!;

  const beforeDeep = txnNames(dir);
  run(["reply", dir, `reply=${r1}`, "Second follow-up (deep)."], "scribe");
  const deepFile = oneNewFile(dir, beforeDeep, "scribe's deep branch turn");

  const r2 = readReplyHandles(run(["read", dir, "--thread", thread], "julian")).find((h) => h !== r0 && h !== r1)!;
  return { dir, thread, r0, r2, deepFile };
};

// `read --thread` prints one `reply=<handle>` per turn row (reply-branches-render.test.ts already
// depends on the same shape for its own handle extraction); this collects every one, in the
// order printed, rather than just the first match.
const readReplyHandles = (rendered: string): string[] =>
  [...rendered.matchAll(/reply=(\S+)/g)].map((m) => m[1]!);

/** A stub butler: serves one hand-written `event: mention` frame naming `wakeFile`, an empty
 * roster, and captures every `POST /working` body it receives. */
const startStub = async (dir: string, wakeFile: string): Promise<{
  origin: string; requests: Record<string, unknown>[]; close: () => Promise<void>;
}> => {
  const name = docName(dir);
  const requests: Record<string, unknown>[] = [];
  const server = createServer((req, res) => {
    const route = routeOf(req.url ?? "");
    if (req.method === "GET" && route === `/${name}/events`) {
      res.writeHead(200, { "content-type": "text/event-stream" });
      // `anchor: "butler"` is load-bearing, not decoration: every txn this test builds is already
      // on disk by the time `watch` connects (the record is built with plain `execFileSync` calls
      // BEFORE the stub even starts), so an UNANCHORED hello would make the watcher's own disk-seed
      // guard (watch/index.ts's `seen`) treat the mention below as "stale mention replay ...
      // already on disk at start" and silently drop it -- this is a REAL production path (a
      // resumed/anchored connection), not a workaround invented for this stub, and it is what lets
      // the mention through to `onMention` without this file also having to hold the events stream
      // open and inject the branch's txns live.
      res.write(eventFrame("hello", { event: "hello", seq: 0, epoch: "branch-root-claim-stub", anchor: "butler" }));
      res.write(eventFrame("mention", { event: "mention", seq: 1, file: wakeFile, to: "cc/next", mintingSeat: "scribe" }));
      return;
    }
    if (req.method === "GET" && route === `/${name}/roster`) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end("[]");
      return;
    }
    if (req.method === "POST" && route === `/${name}/working`) {
      let raw = "";
      req.on("data", (chunk: Buffer) => { raw += chunk.toString(); });
      req.on("end", () => {
        requests.push(JSON.parse(raw) as Record<string, unknown>);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
      });
      return;
    }
    res.writeHead(404);
    res.end("not found");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { origin, requests, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
};

// ASYNC spawn, not spawnSync/execFileSync: the stub butler runs IN THIS PROCESS, so a blocking
// spawn would park the event loop the stub's http server needs to answer the child's request
// (measured elsewhere in this repo: docs/... "sync spawn starves an in-process stub server").
const runWatchNextJson = (dir: string, origin: string): Promise<{ out: string; err: string; code: number | null }> =>
  new Promise((resolvePromise, reject) => {
    const child = spawn("node", [
      "--import", TSX_LOADER, CLI_ENTRY, "--agent", "cc/next", "watch", dir, "--server", origin, "--next", "--json",
    ], { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (d: Buffer) => { out += d.toString(); });
    child.stderr.on("data", (d: Buffer) => { err += d.toString(); });
    const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new Error(`timed out; stdout=${out} stderr=${err}`)); }, 10_000);
    child.on("close", (code) => { clearTimeout(timer); resolvePromise({ out, err, code }); });
  });

test("watch --next posts the branch ROOT to /working for a wake naming a deep branch turn", async () => {
  const root = mkdtempSync(join(tmpdir(), "zettel-branch-root-claim-"));
  const { dir, r0, r2, deepFile } = buildBranchRecord(root);
  const stub = await startStub(dir, deepFile);
  try {
    const { code, out, err } = await runWatchNextJson(dir, stub.origin);
    assert.equal(code, 0, `stdout=${out}\nstderr=${err}`);

    const claim = stub.requests.find((r) => typeof r["file"] === "string");
    assert.ok(claim, `no /working POST observed; requests=${JSON.stringify(stub.requests)}`);
    assert.equal(claim!["seat"], "cc/next");
    assert.equal(claim!["branch"], r0, "the branch field names the ROOT, not the deep turn that carried the wake");
    assert.equal(claim!["reply"], r2, "the reply field names the exact deep turn being answered");
  } finally {
    await stub.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("watch --next omits branch entirely (absent, not null or \"\") when the wake carries no reply marker", async () => {
  const root = mkdtempSync(join(tmpdir(), "zettel-branch-root-claim-absent-"));
  const dir = join(root, "record.zettel");
  const env = { ...process.env, XDG_CONFIG_HOME: join(root, "config") };
  const run = (args: string[]): string => execFileSync(
    "node", ["--import", TSX_LOADER, CLI_ENTRY, "--agent", "julian", ...args],
    { cwd: root, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
  run(["init", dir]);
  run(["append", dir, "A paragraph worth discussing."]);
  const block = run(["find", dir, "worth discussing"]).trim().split("\t")[0]!;
  run(["comment", dir, block, "Root turn."]);
  const thread = /thread=(\S+)/.exec(run(["read", dir, "--comments"]))![1]!;
  const r0 = /reply=(\S+)/.exec(run(["read", dir, "--thread", thread]))![1]!;

  const before = txnNames(dir);
  // `retract` is the one real write shape that isolates "no reply" from "no thread": its op keeps
  // the reply-insert's `path: [{islandId, slotId: "body"}]` (so `wakeContextFromFile`'s
  // thread-detection loop still finds it -- `ctx.thread !== null`), but it is a pure delete
  // (`deleteIds`, no `insert` key at all -- confirmed by inspecting the raw txn), so it carries no
  // "marker" content run -- `ctx.reply` stays null. A bare `comment` with no text, or `resolve`,
  // both ALSO leave `ctx.reply` null, but both leave `ctx.thread` null too (their ops carry no
  // `path` at all), so neither isolates this half of the compat shape the way `retract` does.
  run(["retract", dir, `reply=${r0}`]);
  const retractFile = oneNewFile(dir, before, "retract (touches the thread, mints no reply marker)");

  const stub = await startStub(dir, retractFile);
  try {
    const { code, out, err } = await runWatchNextJson(dir, stub.origin);
    assert.equal(code, 0, `stdout=${out}\nstderr=${err}`);

    const claim = stub.requests.find((r) => typeof r["file"] === "string");
    assert.ok(claim, `no /working POST observed; requests=${JSON.stringify(stub.requests)}`);
    assert.equal(claim!["seat"], "cc/next");
    assert.equal("branch" in claim!, false, "no branch to resolve -- the key must be ABSENT, not null or \"\"");
  } finally {
    await stub.close();
    rmSync(root, { recursive: true, force: true });
  }
});

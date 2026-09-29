import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import assert from "node:assert/strict";
import { docName } from "./stub-routes.ts";

const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(CLI_DIR, "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));

const txnNames = (dir: string): string[] =>
  (readdirSync(join(dir, "txns"), { recursive: true }) as string[])
    .filter((name) => String(name).endsWith(".json"))
    .map(String);

test("answer acknowledges pickup, but only settle clears the working claim", async () => {
  const root = mkdtempSync(join(tmpdir(), "zettel-presence-lease-answer-"));
  const dir = join(root, "record.zettel");
  const env = { ...process.env, XDG_CONFIG_HOME: join(root, "config") };
  const run = (args: string[]): string => execFileSync(
    "node", ["--import", TSX_LOADER, CLI_ENTRY, ...args],
    { cwd: root, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
  run(["--agent", "julian", "init", dir]);
  run(["--agent", "julian", "append", dir, "A paragraph worth discussing."]);
  const block = run(["find", dir, "worth discussing"]).trim().split("\t")[0];
  assert.ok(block);
  const thread = run(["--agent", "julian", "comment", dir, block, ""]).match(/thread (\S+)/)?.[1];
  assert.ok(thread);
  const before = new Set(txnNames(dir));
  run(["--agent", "julian", "reply", dir, thread, "Could you answer this?"]);
  const wakeFile = txnNames(dir).find((name) => !before.has(name));
  assert.ok(wakeFile, "the reply must leave one wake-shaped transaction file");

  const requests: { route: string; body: Record<string, unknown> }[] = [];
  const documentPrefix = `/${docName(dir)}`;
  const server = createServer((req, res) => {
    const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
    const route = pathname.startsWith(documentPrefix) ? pathname.slice(documentPrefix.length) : pathname;
    if (req.method === "GET" && route === "/roster") {
      requests.push({ route, body: {} });
      res.writeHead(200, { "content-type": "application/json" });
      res.end("[]");
      return;
    }
    if (req.method === "POST" && (route === "/seat/ack" || route === "/working/clear")) {
      let raw = "";
      req.on("data", (chunk: Buffer) => { raw += chunk.toString(); });
      req.on("end", () => {
        requests.push({ route, body: JSON.parse(raw) as Record<string, unknown> });
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
      });
      return;
    }
    res.writeHead(404);
    res.end("not found");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const serverOrigin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const child = spawn("node", [
      "--import", TSX_LOADER, CLI_ENTRY,
      "--agent", "agent/attendee", "answer", "--server", serverOrigin, dir, wakeFile, "Acknowledged.",
    ], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => { stdout += chunk.toString(); });
    child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
    const code = await new Promise<number | null>((resolve) => child.on("close", resolve));
    assert.equal(code, 0, `stdout=${stdout}\nstderr=${stderr}`);
    const ack = requests.find((request) => request.route === "/seat/ack");
    assert.deepEqual(ack?.body, { seat: "agent/attendee", file: wakeFile });
    assert.equal(
      requests.filter((request) => request.route === "/working/clear").length,
      0,
      "one answer proves pickup, not that the collaboration is settled",
    );
    assert.match(run(["read", dir, "--comments"]), /Acknowledged\./);

    const settled = spawn("node", [
      "--import", TSX_LOADER, CLI_ENTRY,
      "--agent", "agent/attendee", "settle", "--server", serverOrigin, dir,
    ], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
    let settleOut = "";
    let settleErr = "";
    settled.stdout.on("data", (chunk: Buffer) => { settleOut += chunk.toString(); });
    settled.stderr.on("data", (chunk: Buffer) => { settleErr += chunk.toString(); });
    const settleCode = await new Promise<number | null>((resolve) => settled.on("close", resolve));
    assert.equal(settleCode, 0, `stdout=${settleOut}\nstderr=${settleErr}`);
    assert.match(settleOut, /conversation settled/i);
    // The affordance that returns a session to listening belongs AFTER explicit settlement, not
    // after one reply. `watch` is retired (board row 180), so what the line names now is the
    // doorbell that replaced it.
    assert.match(settleOut, /listening again: zettel_wait/, "the way back to listening belongs after explicit settlement");
    assert.deepEqual(
      requests.find((request) => request.route === "/working/clear")?.body,
      { seat: "agent/attendee" },
      "settle is the explicit end of the working claim",
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(root, { recursive: true, force: true });
  }
});

test("settle does not report success when the live working claim cannot be cleared", async () => {
  const root = mkdtempSync(join(tmpdir(), "zettel-settle-clear-failure-"));
  const dir = join(root, "record.zettel");
  const env = { ...process.env, XDG_CONFIG_HOME: join(root, "config") };
  execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "--agent", "julian", "init", dir], {
    cwd: root,
    env,
    stdio: "ignore",
  });

  const server = createServer((_req, res) => {
    res.writeHead(503, { "content-type": "text/plain" });
    res.end("unavailable");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const serverOrigin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const child = spawn("node", [
      "--import", TSX_LOADER, CLI_ENTRY,
      "--agent", "agent/attendee", "settle", "--server", serverOrigin, dir,
    ], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => { stdout += chunk.toString(); });
    child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
    const code = await new Promise<number | null>((resolve) => child.on("close", resolve));

    assert.equal(code, 1, `stdout=${stdout}\nstderr=${stderr}`);
    assert.equal(stdout, "", "a failed clear must not emit a success receipt");
    assert.match(stderr, /could not clear the live working claim/i);
    assert.match(stderr, /HTTP 503/);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(root, { recursive: true, force: true });
  }
});

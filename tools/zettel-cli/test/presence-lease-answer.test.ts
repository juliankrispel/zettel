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

test("answer --server acknowledges the wake file before filing the durable reply", async () => {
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
    assert.ok(
      requests.findIndex((request) => request.route === "/seat/ack")
        < requests.findIndex((request) => request.route === "/working/clear"),
      "acknowledgement is the start of the turn; the working claim clears after the reply lands",
    );
    assert.match(run(["read", dir, "--comments"]), /Acknowledged\./);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(root, { recursive: true, force: true });
  }
});

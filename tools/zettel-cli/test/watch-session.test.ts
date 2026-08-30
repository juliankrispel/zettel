import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { routeOf, docName } from "./stub-routes.ts";
import { sessionsPath } from "../src/sessions-state.ts";

// `zettel watch --session <url>` (renudge design, docs/superpowers/specs/
// 2026-08-30-renudge-design.md §2/§5) registers the seat's own address at claim time and on every
// re-arm. The refusal is CLI-arg-parsing behaviour (index.ts), and the claim itself only happens
// once a real hello has landed over a real socket -- neither is reachable through `runWatch`
// called in-process the way most of watch-verb.test.ts does, so both tests here spawn the actual
// CLI binary, same shape as that file's own `runNextJson` helper.

const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(CLI_DIR, "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));

const seedRecord = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "watch-session-"));
  mkdirSync(join(dir, "txns"), { recursive: true });
  writeFileSync(join(dir, "base.json"), '{"markOps":[],"runs":[],"v":1}');
  return dir;
};

const until = async (
  cond: () => boolean | Promise<boolean>,
  ms = 8000,
  why = "condition not met in time",
): Promise<void> => {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await cond()) return;
    await delay(50);
  }
  assert.fail(why);
};

// Reaps by process group, same reasoning as help-examples.test.ts's `reap`: a spawned resident
// `watch` never exits on its own, so a test that forgets this leaves a live doorbell running past
// its own file.
const reap = (child: ChildProcess | undefined): void => {
  if (!child?.pid) return;
  try { process.kill(-child.pid, "SIGKILL"); } catch { /* already gone */ }
};

// ---- refusal, no server needed ----------------------------------------------

// The refusal must fire BEFORE any connection is attempted, so this needs no live butler at all --
// only a syntactically well-formed `--server` origin (the earlier, unrelated "requires --server"
// refusal must not fire first and mask this one) that this process never actually reaches.
test("--session refuses a non-http(s) URL before connecting, naming the value verbatim", () => {
  const dir = seedRecord();
  try {
    const r = spawnSync("node", [
      "--import", TSX_LOADER, CLI_ENTRY, "--agent", "cc/session-refusal", "watch", dir,
      "--server", "http://127.0.0.1:1", "--session", "ftp://example.com/foo",
    ], { encoding: "utf8", timeout: 10_000 });
    assert.notEqual(r.status, 0, `expected a refusal, got exit ${r.status}. stdout=${r.stdout} stderr=${r.stderr}`);
    assert.match(
      r.stderr,
      /--session must be an http\(s\) URL, not ftp:\/\/example\.com\/foo — the address other people open to reach this session\./,
      `stderr did not carry the exact refusal. stdout=${r.stdout} stderr=${r.stderr}`,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// A bare host with no scheme at all -- the other shape `new URL` rejects outright, distinct from
// the wrong-scheme case above (ftp:) which parses fine and fails only the protocol check.
test("--session refuses a schemeless value the same way", () => {
  const dir = seedRecord();
  try {
    const r = spawnSync("node", [
      "--import", TSX_LOADER, CLI_ENTRY, "--agent", "cc/session-refusal-2", "watch", dir,
      "--server", "http://127.0.0.1:1", "--session", "not-a-url-at-all",
    ], { encoding: "utf8", timeout: 10_000 });
    assert.notEqual(r.status, 0);
    assert.match(
      r.stderr,
      /--session must be an http\(s\) URL, not not-a-url-at-all — the address other people open to reach this session\./,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// Without the flag at all, behaviour must be byte-identical to before this task -- in particular,
// a bare `watch --server <origin>` with no `--session` must never touch the session registry.
// Proven here by pointing XDG_STATE_HOME at a fresh sandbox and asserting the file never appears,
// across the same short-lived connect-refuse cycle the refusal tests above use (an unreachable
// `--server` origin still reaches the "no --session" code path before it ever fails to connect).
test("without --session, watch never creates the session registry file", async () => {
  const dir = seedRecord();
  const stateHome = mkdtempSync(join(tmpdir(), "watch-session-noflag-state-"));
  let child: ChildProcess | undefined;
  try {
    child = spawn("node", [
      "--import", TSX_LOADER, CLI_ENTRY, "--agent", "cc/session-absent", "watch", dir,
      "--server", "http://127.0.0.1:1",
    ], {
      env: { ...process.env, XDG_STATE_HOME: stateHome },
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    // Give the doorbell a moment to start and retry its unreachable connection at least once --
    // there is nothing to WAIT for here (that is the point of this test), so this is a fixed
    // pause rather than a polled condition.
    await delay(1500);
    assert.equal(existsSync(sessionsPath({ XDG_STATE_HOME: stateHome } as NodeJS.ProcessEnv)), false);
  } finally {
    reap(child);
    rmSync(dir, { recursive: true, force: true });
    rmSync(stateHome, { recursive: true, force: true });
  }
});

// ---- claim time, and every re-arm -------------------------------------------

// A REAL http server, because `registerSession` runs inside the spawned CLI process, which cannot
// see this test's own fetch (same reasoning as watch-verb.test.ts's `runNextJson`). Every request
// to `/events` answers with one hello frame and then ends the response, which is a closed stream
// from the client's point of view -- `connectButlerEvents`'s reconnect-after-1s applies to a
// closed stream exactly as it does to an error, so this server manufactures a re-arm on its own
// without needing to simulate a 409 or any other failure.
test("a successful claim lands the row, and a re-arm re-registers with a newer 'at'", async () => {
  const dir = seedRecord();
  const stateHome = mkdtempSync(join(tmpdir(), "watch-session-state-"));
  const name = docName(dir);
  let helloCount = 0;

  const server = createServer((req, res) => {
    const route = routeOf(req.url ?? "");
    if (req.method === "GET" && route === `/${name}/events`) {
      helloCount += 1;
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(
        `event: hello\ndata: ${JSON.stringify({ event: "hello", seq: helloCount, epoch: `epoch-${helloCount}` })}\n\n`,
      );
      res.end(); // closed stream -> the client reconnects ~1s later, a fresh claim each time
      return;
    }
    if (req.method === "GET" && route === `/${name}/roster`) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end("[]");
      return;
    }
    res.writeHead(404);
    res.end("not found");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const sessionUrl = "https://claude.ai/code/session_watch-session-claim";
  const seat = "cc/session-claim";

  let child: ChildProcess | undefined;
  try {
    child = spawn("node", [
      "--import", TSX_LOADER, CLI_ENTRY, "--agent", seat, "watch", dir,
      "--server", origin, "--session", sessionUrl,
    ], {
      env: { ...process.env, XDG_STATE_HOME: stateHome },
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });

    const env = { XDG_STATE_HOME: stateHome } as NodeJS.ProcessEnv;
    const readRow = (): { seat: string; url: string; at: number } | null => {
      try {
        const rows = JSON.parse(readFileSync(sessionsPath(env), "utf8")) as { seat: string; url: string; at: number }[];
        return rows.find((r) => r.seat === seat) ?? null;
      } catch {
        return null;
      }
    };

    await until(() => readRow() !== null, 8000, "the first claim never landed a row in sessions.json");
    const first = readRow()!;
    assert.equal(first.seat, seat);
    assert.equal(first.url, sessionUrl, "the exact URL passed to --session must be what is registered");
    assert.ok(Number.isFinite(first.at), "at must be a timestamp");

    // Wait for a SECOND hello (the server's own counter proves a genuine reconnect happened, not
    // just a slow filesystem read of the same write), then for that reconnect's registration to
    // overwrite the row with a strictly newer `at` -- the re-arm heartbeat sessions-state.ts's
    // header describes.
    await until(() => helloCount >= 2, 8000, "no reconnect/re-arm was observed on the stub server");
    await until(() => (readRow()?.at ?? -Infinity) > first.at, 8000, "the re-arm never re-registered with a newer 'at'");
    const second = readRow()!;
    assert.equal(second.seat, seat);
    assert.equal(second.url, sessionUrl);
    assert.ok(second.at > first.at, `re-arm's 'at' (${second.at}) must be newer than the first claim's (${first.at})`);
  } finally {
    reap(child);
    server.close();
    rmSync(dir, { recursive: true, force: true });
    rmSync(stateHome, { recursive: true, force: true });
  }
});

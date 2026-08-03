import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import * as net from "node:net";
import { butlerLockPath } from "../src/lock.ts";

// The two-butlers incident, gated end to end through the real CLI process (not `createButler`
// in-process) -- the guard lives in index.ts's startup sequence, so a test that only calls
// createButler directly (as butler.test.ts does throughout) would never exercise it.

const HERE = dirname(fileURLToPath(import.meta.url));
const BUTLER_ENTRY = join(HERE, "..", "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));

const bootDoc = (dir: string): void => {
  mkdirSync(join(dir, "txns"), { recursive: true });
  writeFileSync(join(dir, "base.json"), '{"markOps":[],"runs":[],"v":1}');
};

const waitUntil = async (pred: () => boolean | Promise<boolean>, timeoutMs: number): Promise<boolean> => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await pred()) return true;
    if (Date.now() >= deadline) return false;
    await delay(50);
  }
};

const isListening = (port: number): Promise<boolean> =>
  new Promise((res) => {
    const sock = net.connect({ port, host: "127.0.0.1" });
    sock.once("connect", () => { sock.destroy(); res(true); });
    sock.once("error", () => res(false));
  });

const killAndWait = async (proc: ReturnType<typeof spawn>): Promise<void> => {
  if (proc.exitCode !== null || proc.signalCode !== null) return;
  proc.kill("SIGINT");
  await delay(300);
  if (proc.exitCode === null && proc.signalCode === null) proc.kill("SIGKILL");
};

test(
  "a second butler on the same record refuses loudly, naming the pid and port already serving it",
  { timeout: 30_000 },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "butler-singleton-"));
    bootDoc(dir);
    let first: ReturnType<typeof spawn> | undefined;
    try {
      first = spawn("node", ["--import", TSX_LOADER, BUTLER_ENTRY, dir, "0"], { stdio: "pipe" });
      let firstOut = "";
      first.stdout?.on("data", (d: Buffer) => { firstOut += d.toString(); });
      first.stderr?.on("data", (d: Buffer) => { firstOut += d.toString(); });
      const up = await waitUntil(() => /serving .* on http/.test(firstOut), 20_000);
      assert.ok(up, `first butler never came up:\n${firstOut}`);
      const boundPort = Number(/on http:\/\/127\.0\.0\.1:(\d+)/.exec(firstOut)![1]);

      const second = spawnSync("node", ["--import", TSX_LOADER, BUTLER_ENTRY, dir, "0"], {
        encoding: "utf8",
        timeout: 15_000,
      });
      const both = `${second.stdout}${second.stderr}`;

      assert.notStrictEqual(second.status, 0, `a second butler on the same record must refuse, not exit 0:\n${both}`);
      assert.match(both, /already serving/);
      assert.match(both, new RegExp(String(first.pid)), `refusal must name the live pid:\n${both}`);
      assert.match(both, new RegExp(String(boundPort)), `refusal must name the port already in use:\n${both}`);
      assert.match(both, /zettel edit/, "the refusal should point at the reuse path, not just say no");

      // The first butler is unharmed by the refused second one.
      assert.strictEqual(await isListening(boundPort), true, "the first butler must keep serving after a refused second start");
    } finally {
      if (first) await killAndWait(first);
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test(
  "a lock naming a dead pid (crash, kill -9) is reclaimed rather than blocking forever",
  { timeout: 20_000 },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "butler-stale-lock-"));
    bootDoc(dir);
    // A pid the OS assigned to a now-exited process -- indistinguishable on disk from a lock
    // left behind by a butler that was `kill -9`'d or lost with its machine's power.
    const deadPid = spawnSync(process.execPath, ["-e", "process.exit(0)"]).pid!;
    writeFileSync(butlerLockPath(dir), JSON.stringify({ pid: deadPid, port: 55555, startedAt: 1 }));

    let proc: ReturnType<typeof spawn> | undefined;
    try {
      proc = spawn("node", ["--import", TSX_LOADER, BUTLER_ENTRY, dir, "0"], { stdio: "pipe" });
      let out = "";
      proc.stdout?.on("data", (d: Buffer) => { out += d.toString(); });
      proc.stderr?.on("data", (d: Buffer) => { out += d.toString(); });
      const up = await waitUntil(() => /serving .* on http/.test(out), 15_000);
      assert.ok(up, `a stale lock must not block a fresh butler from starting:\n${out}`);
    } finally {
      if (proc) await killAndWait(proc);
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test(
  "a clean SIGINT shutdown releases the lock, so the next butler starts without waiting",
  { timeout: 20_000 },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "butler-lock-release-"));
    bootDoc(dir);
    let proc: ReturnType<typeof spawn> | undefined;
    try {
      proc = spawn("node", ["--import", TSX_LOADER, BUTLER_ENTRY, dir, "0"], { stdio: "pipe" });
      let out = "";
      proc.stdout?.on("data", (d: Buffer) => { out += d.toString(); });
      const up = await waitUntil(() => /serving .* on http/.test(out), 15_000);
      assert.ok(up, `butler never came up:\n${out}`);
      assert.ok(existsSync(butlerLockPath(dir)), "a running butler must hold a lock file");

      proc.kill("SIGINT");
      const gone = await waitUntil(() => !existsSync(butlerLockPath(dir)), 5_000);
      assert.ok(gone, "the lock file must be removed after a clean SIGINT shutdown");
    } finally {
      if (proc) await killAndWait(proc);
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

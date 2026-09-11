import { test, expect } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CLI_ENTRY, TSX_LOADER, waitFor, zettel } from "./harness.ts";

// GATE 5 (stable-origin spec § 10): reader-local state survives a server restart — the
// motivating claim of the whole slice. localStorage lives in the browser PER ORIGIN, so this
// only holds if the origin is byte-identical across restarts; before the stable port, every
// restart was a fresh origin and a browser that had forgotten everything.

const probePort = (): Promise<number> => new Promise((resolve, reject) => {
  const s = createServer();
  s.once("error", reject);
  s.listen(0, "127.0.0.1", () => {
    const port = (s.address() as AddressInfo).port;
    s.close(() => resolve(port));
  });
});

const spawnServe = (home: string): { child: ChildProcess; output: () => string } => {
  const child = spawn("node", ["--import", TSX_LOADER, CLI_ENTRY, "serve", "--no-browser"], {
    cwd: home, detached: true, stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env, ZETTEL_AGENT: "",
      XDG_CONFIG_HOME: join(home, "xdg"), XDG_STATE_HOME: join(home, "state"),
      XDG_DATA_HOME: join(home, "data"), ZETTEL_NO_BROWSER: "1",
    },
  });
  let buf = "";
  child.stdout?.on("data", (d: Buffer) => { buf += d.toString(); });
  child.stderr?.on("data", (d: Buffer) => { buf += d.toString(); });
  return { child, output: () => buf };
};

const reap = (child: ChildProcess | undefined): void => {
  if (!child?.pid) return;
  try { process.kill(-child.pid, "SIGKILL"); } catch { /* already gone */ }
};

test("reader-local state survives a server restart at the stable origin", async ({ page }) => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "stable-origin-e2e-")));
  // The port is FIXED for this test — that is its subject — via the session's own serve.json,
  // so the restart needs no flag and exercises the configured path end to end.
  const port = await probePort();
  mkdirSync(join(home, "xdg", "zettel"), { recursive: true });
  writeFileSync(join(home, "xdg", "zettel", "serve.json"), JSON.stringify({ port }));
  mkdirSync(join(home, "docs"), { recursive: true });
  expect(zettel(["roots", "add", join(home, "docs")], home).status).toBe(0);

  const origin = `http://127.0.0.1:${port}`;
  let run = spawnServe(home);
  try {
    await waitFor(`${origin}/.well-known/zettel`);
    await page.goto(`${origin}/`);
    await page.evaluate(() => localStorage.setItem("stable-origin-gate", "survived"));

    const stop = zettel(["serve", "--stop"], home);
    expect(stop.stdout + stop.stderr).toContain("stopped the zettel server");
    reap(run.child);

    run = spawnServe(home);
    await waitFor(`${origin}/.well-known/zettel`);
    await page.goto(`${origin}/`);
    expect(await page.evaluate(() => localStorage.getItem("stable-origin-gate")))
      .toBe("survived"); // same origin, same browser memory — the debt rung zero repays
  } finally {
    reap(run.child);
    rmSync(home, { recursive: true, force: true });
  }
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import * as net from "node:net";

// node:test, not vitest -- vitest imports won't collect here (Tasks 9-17's pattern).
//
// G-E4 (reload-and-continue for the allocator across a session that spawns `edit`) is NOT
// re-implemented in this file. `zettel edit` adds no new allocator logic of its own -- it
// only spawns butler + newsprint, both of which reuse the SAME Client/doc-dir load path
// exercised end-to-end by Task 11's G-B5 and Task 17's G-G5. Duplicating that coverage here
// would pin the same fact twice under a different name.

// Absolute paths to the entry script and the tsx loader (same pattern as init-cli.test.ts /
// append.test.ts), so both resolve correctly regardless of the invoking process's cwd --
// `pnpm test` runs from tools/zettel-cli/, `node --test` from the repo root runs from the
// repo root, and a relative "tools/zettel-cli/src/index.ts" only resolves from ONE of those.
const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(CLI_DIR, "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));

// ZETTEL_NO_BROWSER is set on every spawn in this file, not just the `edit` ones: `edit.ts`
// only acts on it when the verb is `edit`, so it's harmless noise for `init` calls, and
// setting it unconditionally means no call site here can be the one that forgets it. A test
// spawning `zettel edit` without this would pop a real browser tab on whatever machine runs
// the suite -- caught only after it already happened against Julian's live Chrome from an
// unattended run.
const seat = (s: string) => ({ ...process.env, ZETTEL_AGENT: s, ZETTEL_NO_BROWSER: "1" });

// Non-default ports so this test never collides with a real `zettel edit` (or anything else)
// already bound to 4321/5174 on the machine running the suite.
const BPORT = 14321;
const SPORT = 15174;

// Detect "is something listening on this port" by CONNECTING, not by trying to bind. A
// bind-attempt check (create a server, try to listen, see if it errors) is the more obvious
// approach but is unreliable on this platform: butler/newsprint call `.listen(port)` with no
// host, which binds the IPv6 wildcard (`::`); macOS's dual-stack default then lets a SECOND,
// separate server bind explicitly to `127.0.0.1:port` on top of that without erroring, so a
// bind-based check reports "free" for a port that lsof shows very much in LISTEN. Connecting
// instead asks the question from the client's actual perspective and has no such blind spot.
const isListening = (port: number): Promise<boolean> =>
  new Promise((resolveP) => {
    const sock = net.connect({ port, host: "127.0.0.1" });
    sock.once("connect", () => { sock.destroy(); resolveP(true); });
    sock.once("error", () => resolveP(false));
  });

// Belt-and-braces port reclaim, used in `finally` regardless of pass/fail. `child` (the
// `zettel edit` process) is spawned WITHOUT `detached`, so it shares this test process's
// process group rather than heading its own -- killing `child` alone does not reach its
// grandchildren (butler, newsprint) if `child` dies before it gets to propagate SIGINT to
// them itself (e.g. this test's own bound-wait timing out and SIGKILLing `child` first).
// Measured: exactly that sequence once left butler+newsprint orphaned and bound to
// BPORT/SPORT for minutes, which would otherwise wedge every later run of this test.
const freePort = (port: number): void => {
  try {
    const out = execFileSync("lsof", [`-tiTCP:${port}`, "-sTCP:LISTEN"], {
      stdio: ["ignore", "pipe", "ignore"],
    }).toString();
    for (const pid of out.split(/\s+/).filter(Boolean)) {
      try { process.kill(Number(pid), "SIGKILL"); } catch { /* already gone */ }
    }
  } catch {
    // lsof exits non-zero when nothing is listening on the port -- nothing to free.
  }
};

// Poll until `pred()` is true or the deadline passes, rather than a single fixed sleep --
// ports binding/releasing is inherently timing-sensitive (spawn + tsx transpile + node
// http listen, or a SIGINT propagating through the process tree), so a bounded poll is more
// reliable than a single guessed delay while still being bounded overall by the test's own
// per-test timeout.
const waitUntil = async (pred: () => Promise<boolean>, timeoutMs: number): Promise<boolean> => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await pred()) return true;
    if (Date.now() >= deadline) return false;
    await delay(100);
  }
};

test(
  "G-E1 + G-E2: zettel edit binds butler+surface on the given ports, and SIGINT frees both",
  async () => {
    const dir = join(mkdtempSync(join(tmpdir(), "zettel-edit-g1g2-")), "record");
    let child: ReturnType<typeof spawn> | undefined;
    try {
      execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "init", dir], {
        env: seat("julian"),
        stdio: "pipe",
      });

      child = spawn(
        "node",
        [
          "--import", TSX_LOADER, CLI_ENTRY,
          "--port", String(SPORT),
          "--butler-port", String(BPORT),
          "edit", dir,
        ],
        { env: seat("julian"), stdio: "pipe" },
      );

      // 20s bound-wait, not the ~200ms measured on a warm cache: the FIRST tsx invocation of
      // a session cold-compiles the CLI's full import graph (model/projection/islands) plus
      // esbuild-bundles newsprint's web bundle, and that one-time cost can run into many
      // seconds. A tight timeout here doesn't make the suite faster -- it just turns a slow
      // machine's first run into a false failure, so it's set generously and left to the
      // overall 30s test timeout to catch a genuine hang.
      const bound = await waitUntil(async () => (await isListening(BPORT)) && (await isListening(SPORT)), 20_000);
      assert.strictEqual(bound, true, "butler + surface should both bind within 20s");

      child.kill("SIGINT");

      // Freeing is fast once both children are actually up (measured ~100ms: SIGINT with no
      // handler registered in butler/newsprint is Node's default immediate-terminate path,
      // and both are spawned directly as `node --import tsx ...` with no wrapper process in
      // between -- see edit.ts's header comment). 8s leaves ample margin without masking a
      // real "SIGINT didn't propagate" regression.
      const freed = await waitUntil(async () => !(await isListening(BPORT)) && !(await isListening(SPORT)), 8_000);
      assert.strictEqual(freed, true, "butler + surface should both release their ports after SIGINT");
    } finally {
      // SIGKILL fallback so a wedged child can never leak past this test and wedge a later
      // one reusing the same fixed ports.
      if (child && child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      // Reclaim the ports directly too (see freePort's comment) -- covers the case where
      // `child` died (or was just SIGKILLed above) before it could reach butler/newsprint.
      freePort(BPORT);
      freePort(SPORT);
      rmSync(dir, { recursive: true, force: true });
    }
  },
  { timeout: 30_000 },
);

test("G-E3: --port and --butler-port are consumed from argv (do not leak into dispatch)", () => {
  const dir = join(mkdtempSync(join(tmpdir(), "zettel-edit-g3-")), "record");
  try {
    // `zettel init <dir>` takes no positional after <dir>. If `--port 12345` leaked past
    // readOption into argv instead of being consumed, it would land ahead of the verb/dir
    // pair and either get misread as a flag or (worse) shift `dir` -- init would then fail
    // or create the wrong directory. Succeeding here, with base.json landing exactly at
    // `dir`, is the proxy for "readOption consumed it".
    execFileSync(
      "node",
      ["--import", TSX_LOADER, CLI_ENTRY, "--port", "12345", "--butler-port", "12346", "init", dir],
      { env: seat("julian"), stdio: "pipe" },
    );
    assert.strictEqual(existsSync(join(dir, "base.json")), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// A MALFORMED PORT IS FATAL BEFORE ANYTHING IS SPAWNED.
//
// Measured on the shipped code: `zettel edit <rec> --port abc` → `Number("abc")` is NaN, `??`
// passes NaN through as a provided port, the CLI prints `surface : http://127.0.0.1:NaN`, butler
// comes up, newsprint dies on a raw Node `ERR_SOCKET_BAD_PORT` stack with no `zettel:` line in
// it — and because cmdEdit awaits BOTH children, the parent then hangs forever waiting on the
// one that already died. Three failures from one unvalidated string: a wrong URL printed as
// fact, an error message that names nothing the caller typed, and a wedge with no exit.
//
// The value cases are parameterised because each is a different way the old code was wrong:
// `abc` is NaN, `-1` and `70000` are numbers Node rejects downstream, `""` is Number("") === 0
// (a "valid" port nobody asked for), and `80.5`/`8 0` parse partially.
const BAD_PORTS = ["abc", "-1", "70000", "", "80.5", "8 0"];

test("a malformed --port/--butler-port refuses in one line, starts nothing, and exits", () => {
  const root = mkdtempSync(join(tmpdir(), "zettel-edit-badport-"));
  const dir = join(root, "record");
  try {
    // XDG_CONFIG_HOME inside the fixture: no test may read or write the developer's real
    // ~/.config/zettel/seats.json.
    const env = { ...seat("julian"), XDG_CONFIG_HOME: join(root, "xdg") };
    execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "init", dir], { env, stdio: "pipe" });

    for (const flag of ["--port", "--butler-port"]) {
      for (const bad of BAD_PORTS) {
        const r = spawnSync(
          "node",
          ["--import", TSX_LOADER, CLI_ENTRY, "edit", dir, flag, bad, "--no-browser"],
          { env, encoding: "utf8", timeout: 30_000 },
        );
        const both = `${r.stdout}${r.stderr}`;
        assert.strictEqual(r.status, 1, `${flag} ${JSON.stringify(bad)} should exit 1, got ${r.status}:\n${both}`);
        assert.ok(
          r.stderr.includes(`zettel: ${flag} must be a port number`),
          `${flag} ${JSON.stringify(bad)} must fail with the CLI's own one-line error naming the option:\n${both}`,
        );
        assert.doesNotMatch(both, /NaN/, `${flag} ${JSON.stringify(bad)} printed a NaN URL as fact:\n${both}`);
        assert.doesNotMatch(both, /ERR_SOCKET_BAD_PORT/, `${flag} ${JSON.stringify(bad)} reached Node's socket layer:\n${both}`);
        assert.doesNotMatch(both, /serving .* on http/, `${flag} ${JSON.stringify(bad)} started a server before refusing:\n${both}`);
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// The other direction, so the guard above cannot pass by rejecting everything: `--port 0` means
// "any free port", and both the help gate and the tarball smoke test rely on it.
test("--port 0 is a valid port (any free one), not a malformed one", () => {
  const root = mkdtempSync(join(tmpdir(), "zettel-edit-port0-"));
  const dir = join(root, "record");
  try {
    const env = { ...seat("julian"), XDG_CONFIG_HOME: join(root, "xdg") };
    execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "init", dir], { env, stdio: "pipe" });
    const child = spawn(
      "node",
      ["--import", TSX_LOADER, CLI_ENTRY, "edit", dir, "--port", "0", "--butler-port", "0", "--no-browser"],
      { env, stdio: "pipe" },
    );
    let buf = "";
    child.stdout?.on("data", (d: Buffer) => { buf += d.toString(); });
    child.stderr?.on("data", (d: Buffer) => { buf += d.toString(); });
    return (async () => {
      try {
        const up = await waitUntil(
          async () => /on http:\/\/127\.0\.0\.1:\d+/.test(buf) && !/must be a port number/.test(buf),
          30_000,
        );
        assert.strictEqual(up, true, `--port 0 should be accepted and bind an ephemeral port:\n${buf}`);
      } finally {
        child.kill("SIGINT");
        await delay(500);
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
        for (const m of buf.matchAll(/on http:\/\/127\.0\.0\.1:(\d+)/g)) freePort(Number(m[1]));
        child.stdout?.destroy();
        child.stderr?.destroy();
        rmSync(root, { recursive: true, force: true });
      }
    })();
  } catch (err) {
    rmSync(root, { recursive: true, force: true });
    throw err;
  }
});

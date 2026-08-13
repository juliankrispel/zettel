import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import * as net from "node:net";
// http, not net: the stand-in for the stale process must be able to SERVE a page, so that
// "a browser was opened onto a stranger's server" is a thing this fixture could actually observe.
// `request` (aliased httpRequest) is G-3's positive-control probe -- a raw held SSE connection.
import { createServer, request as httpRequest } from "node:http";
import { butlerSpawnArgs, BUTLER_IDLE_EXIT_SECS } from "../src/edit.ts";
import { docName } from "./stub-routes.ts";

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
const BUTLER_ENTRY = join(CLI_DIR, "..", "butler", "src", "index.ts");

// ZETTEL_NO_BROWSER is set on every spawn in this file, not just the `edit` ones: `edit.ts`
// only acts on it when the verb is `edit`, so it's harmless noise for `init` calls, and
// setting it unconditionally means no call site here can be the one that forgets it. A test
// spawning `zettel edit` without this would pop a real browser tab on whatever machine runs
// the suite -- caught only after it already happened against Julian's live Chrome from an
// unattended run.
const seat = (s: string) => ({ ...process.env, ZETTEL_AGENT: s, ZETTEL_NO_BROWSER: "1" });

// (There used to be two non-default fixed ports here, 14321/15174, chosen so this file would
// not collide with a real `zettel edit` on 4321/5174. Ephemeral ports make the question moot:
// nothing can collide with a port the OS hands out one run at a time.)

// Detect "is something listening on this port" by CONNECTING, not by trying to bind. A
// bind-attempt check (create a server, try to listen, see if it errors) is the more obvious
// approach but was unreliable here: butler/newsprint used to call `.listen(port)` with no host,
// binding the IPv6 wildcard (`::`), and macOS's dual-stack default then lets a SECOND, separate
// server bind explicitly to `127.0.0.1:port` on top of that without erroring — so a bind-based
// check reported "free" for a port lsof showed very much in LISTEN. Connecting instead asks the
// question from the client's actual perspective and has no such blind spot.
//
// Both servers now bind `127.0.0.1` explicitly, which is what makes that dual-stack overlap
// impossible in the first place (see butler/src/index.ts and src/newsprint-server.ts: the URL
// they print is the address they bind, so the OS enforces the claim). This check is kept as it
// is anyway — it asks the same question the browser asks.
const isListening = (port: number): Promise<boolean> =>
  new Promise((resolveP) => {
    const sock = net.connect({ port, host: "127.0.0.1" });
    sock.once("connect", () => { sock.destroy(); resolveP(true); });
    sock.once("error", () => resolveP(false));
  });

// A raw held SSE connection, used as G-3's positive control. `fetch` would work too, but its
// response body has to be actively consumed to stay open, and an unconsumed one is a subtle way
// for a control to stop controlling anything.
const httpGet = (url: string) => {
  const req = httpRequest(url, { headers: { accept: "text/event-stream" } });
  req.on("error", () => { /* the test destroys this in its finally block */ });
  req.on("response", (res) => { res.resume(); });
  req.end();
  return req;
};

// ---- A TEST OWNS ONLY THE SERVERS IT SPAWNED ----------------------------------------------
//
// The problem this replaces is real and stays real: killing `child` (the `zettel edit`
// process) does not reach its grandchildren. `edit` spawns butler and newsprint itself, and a
// SIGKILLed `edit` never runs the cleanup closure that would relay SIGINT to them. MEASURED
// 2026-08-13, spawning `edit` on ephemeral ports and SIGKILLing it: both children were still
// listening 1.5s later. That is an orphan, every time, not a rare race.
//
// What changed is HOW they are reclaimed. The old fixture asked the OS who was holding a fixed
// port (`lsof -tiTCP:<port>`) and SIGKILLed them. That works only while the port is nobody
// else's; once one long-lived server owns the default port, the same line kills the person's
// live editing session. It is the most dangerous line in the harness and it cannot be made
// safe, because a port does not tell you whose process it is.
//
// So the seam is a rule rather than a fix: **a test owns only the servers it spawned, and the
// harness never signals a pid it did not spawn.** Every server-bearing child here is spawned
// `detached`, which makes it a process-group leader; signalling the NEGATIVE pid reaches the
// whole tree that child fathered and, by construction, nothing else. Identity, not address.
//
// Measured the same day, same fixture: group-reaped, both children were gone and no process
// leaked. `detached` does not change what `child.kill(sig)` means -- that still signals the one
// pid -- so the gates below that assert SIGINT PROPAGATION from `edit` down to its children
// still assert it. Reaping the group is only ever the `finally` path.
const reap = (child: { pid?: number | undefined } | undefined): void => {
  if (!child?.pid) return;
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    // ESRCH: the group is already gone, which is the outcome this wanted.
  }
};

// Every server in this file announces the port it actually BOUND, which is the only way to
// learn an ephemeral one -- `--port 0` asks the OS to choose (butler/src/index.ts prints
// `bound` from server.address(), and writes that same number into its lock file, which is what
// `zettel edit`'s reuse path reads). Fixed ports are gone from this file: a fixed port is a
// shared global resource, and reclaiming one is what the deleted sweep above was for.
const ANNOUNCED = /on http:\/\/127\.0\.0\.1:(\d+)/g;
const announcedPorts = (out: string): number[] =>
  [...new Set([...out.matchAll(ANNOUNCED)].map((m) => Number(m[1])))];

// The same two lines read by WHO said them, for the tests that need one server specifically
// rather than "both of them". `edit` relays its children's output verbatim, so both sentences
// arrive in its own buffer. Deliberately anchored on each server's own announcement rather than
// on `edit`'s banner: the banner is the CLI's claim about its children, and a test that wants
// the surface's real port should ask the surface. (What the banner claims is gated separately,
// by "the URL zettel edit opens is the one its own child is serving".)
const butlerPortIn = (out: string): number | undefined => {
  const m = /butler serving .* on http:\/\/127\.0\.0\.1:(\d+)/.exec(out);
  return m ? Number(m[1]) : undefined;
};
const surfacePortIn = (out: string): number | undefined => {
  const m = /newsprint surface on http:\/\/127\.0\.0\.1:(\d+)/.exec(out);
  return m ? Number(m[1]) : undefined;
};

// A butler this test spawns and therefore owns, on an ephemeral port, with `bound` resolving to
// the port it announces. Rejects rather than hanging if it dies or never says -- a fixture that
// waits forever for a port turns a crashed server into a suite that hangs instead of failing.
const spawnButler = (
  rec: string,
  extra: string[] = [],
  timeoutMs = 20_000,
): { proc: ReturnType<typeof spawn>; bound: Promise<number>; out: () => string } => {
  const proc = spawn(
    "node",
    ["--import", TSX_LOADER, BUTLER_ENTRY, rec, "0", ...extra],
    { stdio: ["ignore", "pipe", "pipe"], detached: true },
  );
  let buf = "";
  const bound = new Promise<number>((res, rej) => {
    const timer = setTimeout(
      () => rej(new Error(`butler never announced a bound port within ${timeoutMs}ms:\n${buf}`)),
      timeoutMs,
    );
    timer.unref();
    const onData = (d: Buffer): void => {
      buf += d.toString();
      const [port] = announcedPorts(buf);
      if (port !== undefined) { clearTimeout(timer); res(port); }
    };
    proc.stdout?.on("data", onData);
    proc.stderr?.on("data", onData);
    proc.on("exit", (code) => {
      clearTimeout(timer);
      rej(new Error(`butler exited (${code}) before announcing a port:\n${buf}`));
    });
  });
  // Same no-op handler, and the same reason, as edit.ts's `serving.catch(() => {})`: several
  // gates below deliberately kill this butler once they have its port, and a rejection nobody
  // is awaiting by then would take the test process down instead of the gate reporting.
  bound.catch(() => {});
  return { proc, bound, out: () => buf };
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
  "G-E1 + G-E2: zettel edit binds butler+surface on the ports it announces, and SIGINT frees both",
  { timeout: 30_000 },
  async () => {
    const dir = join(mkdtempSync(join(tmpdir(), "zettel-edit-g1g2-")), "record");
    let child: ReturnType<typeof spawn> | undefined;
    let buf = "";
    let bport: number | undefined;
    let sport: number | undefined;
    try {
      execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "init", dir], {
        env: seat("julian"),
        stdio: "pipe",
      });
      mkdirSync(join(dir, "assets"));
      writeFileSync(join(dir, "assets", "probe.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));

      child = spawn(
        "node",
        [
          "--import", TSX_LOADER, CLI_ENTRY,
          "--port", "0",
          "--butler-port", "0",
          "edit", dir,
        ],
        { env: seat("julian"), stdio: "pipe", detached: true },
      );
      child.stdout?.on("data", (d: Buffer) => { buf += d.toString(); });
      child.stderr?.on("data", (d: Buffer) => { buf += d.toString(); });

      // 20s bound-wait, not the ~200ms measured on a warm cache: the FIRST tsx invocation of
      // a session cold-compiles the CLI's full import graph (model/projection/islands) plus
      // esbuild-bundles newsprint's web bundle, and that one-time cost can run into many
      // seconds. A tight timeout here doesn't make the suite faster -- it just turns a slow
      // machine's first run into a false failure, so it's set generously and left to the
      // overall 30s test timeout to catch a genuine hang.
      //
      // Waiting on the ANNOUNCEMENTS, not on two known numbers: with `--port 0` the ports are
      // the OS's to choose, so the test learns them the same way `edit` itself does -- by
      // reading what each child says it bound.
      const announced = await waitUntil(
        async () => butlerPortIn(buf) !== undefined && surfacePortIn(buf) !== undefined, 20_000,
      );
      assert.strictEqual(announced, true, `butler + surface should both announce a bound port within 20s:\n${buf}`);
      bport = butlerPortIn(buf)!;
      sport = surfacePortIn(buf)!;

      // The announcement is a claim; this is the claim checked against the world. (It also
      // keeps the ORIGINAL subject of this gate intact -- that both servers are really up --
      // which a pair of parsed numbers on their own would not assert.)
      const bound = await waitUntil(async () => (await isListening(bport!)) && (await isListening(sport!)), 20_000);
      assert.strictEqual(bound, true, `butler + surface should both be listening on ${bport}/${sport}:\n${buf}`);

      // Regression: source-mode serve.mjs used to ignore ZETTEL_ASSET_DIR. Upload succeeded,
      // the figure rendered an <img>, and that image's request landed here as a 404.
      const asset = await fetch(`http://127.0.0.1:${sport}/assets/probe.png`);
      assert.equal(asset.status, 200, "the source-mode surface must serve this record's uploaded assets");
      assert.match(asset.headers.get("content-type") ?? "", /image\/png/);

      // SIGINT to the ONE pid, not to the group `detached` created: this gate's whole subject
      // is that `edit` relays the signal down to children it spawned. Signalling the group
      // would deliver it to those children directly and pass no matter what `edit` did.
      child.kill("SIGINT");

      // Freeing is fast once both children are actually up (measured ~100ms: newsprint still
      // has no SIGINT handler, so it hits Node's default immediate-terminate path; butler now
      // installs one to release its single-instance lock file before exiting, which is one
      // JS turnaround, not a meaningfully different order of magnitude. Both are spawned
      // directly as `node --import tsx ...` with no wrapper process in between -- see edit.ts's
      // header comment). 8s leaves ample margin without masking a real "SIGINT didn't propagate"
      // regression.
      const freed = await waitUntil(async () => !(await isListening(bport!)) && !(await isListening(sport!)), 8_000);
      assert.strictEqual(freed, true, `butler + surface should both release ${bport}/${sport} after SIGINT:\n${buf}`);
    } finally {
      // The whole tree `edit` fathered, in one signal -- covering the case where `child` died
      // (or the bound-wait above timed out and it is about to be killed) before it could reach
      // butler and newsprint itself. See `reap`'s comment: identity, never address.
      reap(child);
      child?.stdout?.destroy();
      child?.stderr?.destroy();
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

// ---- THE PORT IT OPENS MUST BE THE PORT IT SERVES --------------------------
//
// Lived-walk finding: port 5174 was held by a stale process, and `zettel edit` opened the
// owner's browser onto THAT SERVER'S PAGE. It built the URL from the port it ASKED for and
// spawned the opener immediately, never confirming its own child had bound anything. A stranger
// with anything at all on 5174 gets the same misdirection — pointed at someone else's software
// by a tool reporting success.
//
// The gate is driven off what the CLI DOES, not off what it prints: `ZETTEL_OPENER` names the
// program the CLI hands the URL to, and here it is a recorder that writes its argv to a file.
// A log line saying "surface : ..." proves the string was composed; only the recorder proves
// what was opened. It doubles as the safety belt that makes this the ONE test in the suite that
// may run without `ZETTEL_NO_BROWSER`: even a total regression cannot reach a real browser,
// because the opener it would reach is the recorder.
const OPENER_RECORDER = (log: string): string =>
  `import { appendFileSync } from "node:fs";\n` +
  `appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)) + "\\n");\n`;

// A server on the port `zettel edit` will ask for, standing in for the stale process the owner
// actually had. It counts what reaches it, so "no browser was opened onto a foreign server" is
// asserted against the foreign server too, not only against the opener.
const foreignServer = (): Promise<{ port: number; hits: () => number; close: () => void }> =>
  new Promise((res) => {
    let hits = 0;
    const s = createServer((_req, resp) => { hits++; resp.writeHead(200); resp.end("someone else's page"); });
    s.listen(0, "127.0.0.1", () => {
      res({ port: (s.address() as { port: number }).port, hits: () => hits, close: () => s.close() });
    });
  });

test("an occupied surface port refuses and opens nothing — never a stranger's server", async () => {
  const root = mkdtempSync(join(tmpdir(), "zettel-edit-occupied-"));
  const dir = join(root, "record");
  const log = join(root, "opened.log");
  const opener = join(root, "opener.mjs");
  const foreign = await foreignServer();
  try {
    writeFileSync(opener, OPENER_RECORDER(log));
    const env = {
      ...process.env,
      ZETTEL_AGENT: "julian",
      XDG_CONFIG_HOME: join(root, "xdg"),
      // Deliberately NO ZETTEL_NO_BROWSER: suppressing the opener would make this gate assert
      // nothing at all. ZETTEL_OPENER is what keeps it safe.
      ZETTEL_OPENER: `${process.execPath} ${opener}`,
    };
    delete (env as Record<string, unknown>)["ZETTEL_NO_BROWSER"];
    execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "init", dir], { env, stdio: "pipe" });

    const r = spawnSync(
      "node",
      ["--import", TSX_LOADER, CLI_ENTRY, "edit", dir, "--port", String(foreign.port), "--butler-port", "0"],
      { env, encoding: "utf8", timeout: 60_000 },
    );
    const both = `${r.stdout}${r.stderr}`;

    assert.notStrictEqual(r.status, 0, `an occupied port must refuse, not exit 0:\n${both}`);
    assert.strictEqual(
      existsSync(log), false,
      `zettel edit opened ${existsSync(log) ? readFileSync(log, "utf8") : ""} — the surface port was held by another server`,
    );
    assert.strictEqual(foreign.hits(), 0, "something was pointed at the foreign server");
    assert.match(
      both, new RegExp(String(foreign.port)),
      `the refusal must name the port that is taken, so the human can pick another:\n${both}`,
    );
  } finally {
    foreign.close();
    rmSync(root, { recursive: true, force: true });
  }
});

// The mirror image, and the fix for `--port 0` echoing `http://127.0.0.1:0`: the URL handed to
// the opener must be the one a client can actually reach. Asserted by FETCHING it — the opener's
// own argv is the CLI's claim, and the surface answering on that exact URL is the proof.
// (name, options, fn) -- node:test's real signature. The `(name, fn, options)` form used
// above at G-E1 type-errors and silently drops the options object.
test("the URL zettel edit opens is the one its own child is serving", { timeout: 60_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "zettel-edit-opens-"));
  const dir = join(root, "record");
  const log = join(root, "opened.log");
  const opener = join(root, "opener.mjs");
  writeFileSync(opener, OPENER_RECORDER(log));
  const env = {
    ...process.env,
    ZETTEL_AGENT: "julian",
    XDG_CONFIG_HOME: join(root, "xdg"),
    ZETTEL_OPENER: `${process.execPath} ${opener}`,
  };
  delete (env as Record<string, unknown>)["ZETTEL_NO_BROWSER"];
  execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "init", dir], { env, stdio: "pipe" });

  const child = spawn(
    "node",
    ["--import", TSX_LOADER, CLI_ENTRY, "edit", dir, "--port", "0", "--butler-port", "0"],
    { env, stdio: "pipe", detached: true },
  );
  let buf = "";
  child.stdout?.on("data", (d: Buffer) => { buf += d.toString(); });
  child.stderr?.on("data", (d: Buffer) => { buf += d.toString(); });
  try {
    const opened = await waitUntil(async () => existsSync(log), 40_000);
    assert.strictEqual(opened, true, `zettel edit never opened anything:\n${buf}`);

    const argv = JSON.parse(readFileSync(log, "utf8").trim().split("\n")[0]!) as string[];
    assert.strictEqual(argv.length, 1, `the opener takes exactly one argument, the URL: ${JSON.stringify(argv)}`);
    const url = new URL(argv[0]!);
    assert.notStrictEqual(url.port, "0", `--port 0 opened the literal port 0: ${url.href}`);
    assert.strictEqual(url.searchParams.get("doc"), dir, `opened URL must carry the record path: ${url.href}`);

    // The claim, checked against the world: that URL serves the newsprint page.
    const res = await fetch(url);
    assert.strictEqual(res.status, 200, `${url.href} answered ${res.status}`);
    assert.match(await res.text(), /id="editor"/, `${url.href} is not the newsprint surface`);

    // ...and the printed line says the same thing, so a human reading the terminal and the
    // browser that opened are looking at one port.
    assert.ok(
      buf.includes(`surface : ${argv[0]!}`),
      `the printed surface URL and the opened URL differ:\nprinted:\n${buf}\nopened: ${argv[0]!}`,
    );
    // The butler it baked into the query string must be live too — a surface pointed at a dead
    // record server is the same defect one layer down.
    const butlerBase = url.searchParams.get("butler")!;
    const butler = new URL(butlerBase);
    assert.notStrictEqual(butler.port, "0");
    // `${base}/doc`, NOT `new URL("/doc", base)`. The base now carries the document's name
    // (`http://host:port/<name>`) and an absolute-path join throws that segment away -- the
    // request lands on `/doc`, which the named router does not serve. Appending is what makes
    // the base opaque, which is the property that let every other caller stay unchanged; this
    // is the same one-character-class fix newsprint's own `ATTENTION_RECORD` needed.
    assert.strictEqual((await fetch(`${butlerBase}/doc`)).status, 200);
  } finally {
    child.kill("SIGINT");
    await delay(500);
    // The group, not the parent and then a guess at its children's ports: SIGINT above is the
    // graceful path (it lets `edit` relay to its own children), and this is what makes the
    // cleanup total even when that path did not run.
    reap(child);
    child.stdout?.destroy();
    child.stderr?.destroy();
    rmSync(root, { recursive: true, force: true });
  }
});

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
      { env, stdio: "pipe", detached: true },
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
        // The group, not the parent and then a guess at its children's ports: SIGINT above is the
        // graceful path (it lets `edit` relay to its own children), and this is what makes the
        // cleanup total even when that path did not run.
        reap(child);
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

// ---- THE TWO-BUTLERS INCIDENT: REUSE, NOT A SECOND SERVER ------------------
//
// A second `zettel edit` against the same record used to spawn a second butler on its own free
// port — nothing collided, so nothing refused, and two processes quietly relayed the same
// directory to two different browser tabs. butler's own single-instance guard (tools/butler/src
// /lock.ts) now refuses that outright; this is `zettel edit`'s half — it checks BEFORE spawning
// and joins the live one instead.
test(
  "zettel edit reuses a running butler already serving the same record, instead of starting a second one",
  { timeout: 40_000 },
  async () => {
    const root = mkdtempSync(join(tmpdir(), "zettel-edit-reuse-"));
    const dir = join(root, "record");
    const env = { ...seat("julian"), XDG_CONFIG_HOME: join(root, "xdg") };
    let first: ReturnType<typeof spawn> | undefined;
    let second: ReturnType<typeof spawn> | undefined;
    let firstBuf = "";
    let secondBuf = "";
    try {
      execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "init", dir], { env, stdio: "pipe" });

      first = spawn(
        "node",
        ["--import", TSX_LOADER, CLI_ENTRY, "edit", dir, "--port", "0", "--butler-port", "0", "--no-browser"],
        { env, stdio: "pipe", detached: true },
      );
      first.stdout?.on("data", (d: Buffer) => { firstBuf += d.toString(); });
      first.stderr?.on("data", (d: Buffer) => { firstBuf += d.toString(); });
      const firstUp = await waitUntil(async () => /server {2}: http/.test(firstBuf), 30_000);
      assert.strictEqual(firstUp, true, `first zettel edit never reported its butler:\n${firstBuf}`);
      const firstButlerPort = Number(/server {2}: http:\/\/127\.0\.0\.1:(\d+)/.exec(firstBuf)?.[1]);
      assert.ok(
        Number.isInteger(firstButlerPort) && firstButlerPort > 0,
        `could not read a butler port from:\n${firstBuf}`,
      );

      second = spawn(
        "node",
        ["--import", TSX_LOADER, CLI_ENTRY, "edit", dir, "--port", "0", "--butler-port", "0", "--no-browser"],
        { env, stdio: "pipe", detached: true },
      );
      second.stdout?.on("data", (d: Buffer) => { secondBuf += d.toString(); });
      second.stderr?.on("data", (d: Buffer) => { secondBuf += d.toString(); });
      const secondUp = await waitUntil(async () => /server {2}: http/.test(secondBuf), 30_000);
      assert.strictEqual(secondUp, true, `second zettel edit never reported its butler:\n${secondBuf}`);

      assert.match(
        secondBuf, /reusing running butler/,
        `the second invocation must say it reused the running butler, not silently share a port:\n${secondBuf}`,
      );
      const secondButlerPort = Number(/server {2}: http:\/\/127\.0\.0\.1:(\d+)/.exec(secondBuf)?.[1]);
      assert.strictEqual(
        secondButlerPort, firstButlerPort,
        "the reused butler URL must name the SAME butler the first invocation started, not a second server",
      );

      // Killing the reuser must not take the shared butler down with it -- it never spawned
      // that process and has no claim to stop it.
      second.kill("SIGINT");
      await delay(500);
      assert.strictEqual(
        await isListening(firstButlerPort), true,
        "a reused butler must survive the reusing invocation's own shutdown",
      );
    } finally {
      reap(second);
      if (first) {
        first.kill("SIGINT");
        await delay(500);
      }
      reap(first);
      rmSync(root, { recursive: true, force: true });
    }
  },
);

// The spawn ARGUMENTS are the testable seam. Whether a butler `zettel edit` started actually
// dies N seconds later is butler's own gate (idle-exit.test.ts); what belongs here is that this
// spawn site is the one that decides the lifetime, and never forgets to.
test("zettel edit spawns its butler with an idle-exit budget", () => {
  const args = butlerSpawnArgs("/tmp/some.zettel", 4321);
  assert.ok(args.includes("--idle-exit"), "a spawned butler must own its own lifetime");
  const value = args[args.indexOf("--idle-exit") + 1];
  assert.equal(value, String(BUTLER_IDLE_EXIT_SECS));
  assert.ok(Number(value) > 0);
  // The positional grammar butler still parses, in order, after the entry args.
  assert.deepEqual(args.slice(-4, -2), ["/tmp/some.zettel", "4321"]);
});

// ACCEPTANCE WALK ITEM 4, with the real client rather than a stand-in. The doorbell dying
// silently is the worst thing idle-exit could do, so the gate uses `zettel watch` itself --
// the spec's Pin 1 verified that watch holds a real SSE connection, and this is that
// verification made executable.
test("a resident `zettel watch --server` keeps a butler alive past its idle window", { timeout: 60_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "watch-keeps-alive-"));
  const rec = join(dir, "r.zettel");
  execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "init", rec], { env: seat("julian") });
  const { proc: butler, bound } = spawnButler(rec, ["--idle-exit", "2"]);
  let watcher: ReturnType<typeof spawn> | undefined;
  try {
    // The watcher can only be pointed at the butler once the butler has said where it is --
    // which is also a stronger precondition than the old fixed port, where "the butler is up"
    // was assumed rather than observed before the client was aimed at it.
    const port = await bound;
    watcher = spawn(
      "node",
      ["--import", TSX_LOADER, CLI_ENTRY, "--agent", "cc/resident", "watch", rec, "--server", `http://127.0.0.1:${port}`, "--next", "--json"],
      { stdio: "ignore", env: seat("cc/resident"), detached: true },
    );
    await delay(1500);            // let the watcher connect
    await delay(6000);            // 3x the idle window
    assert.equal(butler.exitCode, null, "the butler must not have exited under a live watcher");
    const roster = await (await fetch(`http://127.0.0.1:${port}/${docName(rec)}/roster`)).json();
    assert.ok(
      (roster as { agent: string }[]).some((s) => s.agent === "cc/resident"),
      "and the watcher must still be holding its seat",
    );
  } finally {
    reap(watcher);
    reap(butler);
    rmSync(dir, { recursive: true, force: true });
  }
});

// G-1 -- THE ROW'S OWN REPRO. `liveButlerLock` is a PID-only check, and under row 38 a live pid
// can be part-way through an idle countdown. Reuse decided at t, port dead at t+Δ, `edit`
// printing a URL for a butler that is gone. The hold removes the window: the reuse decision IS
// the connection. Mirrors the watch-keeps-alive gate above -- same mechanism, other client.
// Timeout corrected THREE times from the brief's 60_000 -- the brief's original, G-1's first
// pass, and review round 1's Finding 5 all under-summed the body's own legitimate ceiling by
// hand. Round 2's Finding 6 named that pattern: hand-summing bounded waits into an outer
// `{ timeout: N }` has now been wrong three times in this one task, so the sum is no longer
// hand-written -- each wait gets its own named constant, used BOTH in the body and in the sum
// below, so the two cannot drift apart the way they did three times already.
//
// G1_REUSE_STRING_MS's own value is mechanism-derived, not eyeballed: `edit` only emits
// "reusing running butler" after `Promise.all([butler.serving, surface.serving])` resolves, and
// that await's own tolerance is `BIND_TIMEOUT_MS` (45_000, edit.ts), reachable on a cold
// esbuild/tsx cache; ahead of it, the reuse hold can legitimately spend up to `HOLD_TIMEOUT_MS`
// (5_000, butler-hold.ts) before succeeding. 45s + 5s = 50s, and 55_000 leaves margin above it.
const G1_BUTLER_BIND_MS = 20_000; // waitUntil(isListening) for the butler to bind
const G1_REUSE_STRING_MS = 55_000; // waitUntil(/reusing/) -- see derivation above
const G1_SURVIVAL_DELAY_MS = 6_000; // fixed delay before checking the butler is still alive
const G1_BODY_CEILING_MS = G1_BUTLER_BIND_MS + G1_REUSE_STRING_MS + G1_SURVIVAL_DELAY_MS;
test(
  "G-1: edit's hold keeps a reused butler alive past its idle window",
  // 1.4x, not a hand-picked margin: covers the spawn/exec overhead the named waits above don't
  // themselves account for, applied uniformly so raising any one constant raises this with it.
  { timeout: Math.ceil(G1_BODY_CEILING_MS * 1.4) },
  async () => {
    const root = mkdtempSync(join(tmpdir(), "zettel-edit-hold-"));
    const rec = join(root, "r.zettel");
    const env = { ...seat("julian"), XDG_CONFIG_HOME: join(root, "xdg") };
    execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "init", rec], { env, stdio: "pipe" });

    // --idle-exit 2, not the shipped 120: the gate has to be able to observe the failure mode it
    // guards, and a 120s window cannot be watched inside a test's lifetime.
    const { proc: butler, bound } = spawnButler(rec, ["--idle-exit", "2"], G1_BUTLER_BIND_MS);
    let edit: ReturnType<typeof spawn> | undefined;
    let buf = "";
    try {
      // The butler's own announcement, rather than a number this test picked and then polled
      // for. `edit` learns the port the same way -- from the lock file the butler writes with
      // its BOUND port -- so nothing about the reuse path under test changes.
      const bport = await bound;
      assert.equal(await isListening(bport), true, `butler announced ${bport} but nothing is listening there`);

      edit = spawn(
        "node",
        ["--import", TSX_LOADER, CLI_ENTRY, "edit", rec, "--port", "0", "--butler-port", "0", "--no-browser"],
        { env, stdio: "pipe", detached: true },
      );
      edit.stdout?.on("data", (d: Buffer) => { buf += d.toString(); });
      edit.stderr?.on("data", (d: Buffer) => { buf += d.toString(); });

      assert.equal(
        await waitUntil(async () => /reusing running butler/.test(buf), G1_REUSE_STRING_MS), true,
        `edit never reported reusing the running butler:\n${buf}`,
      );
      // Nothing else is connected -- --no-browser means no page. If the hold is not real, this
      // butler has 2 seconds to live.
      await delay(G1_SURVIVAL_DELAY_MS);
      assert.equal(
        butler.exitCode, null,
        `the reused butler idle-exited under a live 'zettel edit' (3x its window):\n${buf}`,
      );
      assert.equal(await isListening(bport), true, "and its port must still answer");
    } finally {
      reap(edit);
      reap(butler);
      rmSync(root, { recursive: true, force: true });
    }
  },
);

// ---- G-6: THE TEMPORAL LAW (review round 1, Finding 1) ------------------------------------
//
// G-1 proves a reused butler survives a live `zettel edit`. This proves the mirror case Finding
// 1 found: a reused butler that dies IN FLIGHT, between the hold succeeding and the banner
// printing. `onLost` replays a loss landed before registration (Task 1), and nothing async
// happens between registering it and printing the banner (edit.ts) -- so a loss landing in that
// gap can only ever reach the callback SYNCHRONOUSLY, during registration, while `opened` is
// still false. Before this fix that produced: stderr said "the butler is gone ... Ctrl+C and
// rerun", and the code then printed the success banner and opened a browser onto a surface
// wired to the butler it had just declared dead -- the terminal's last words a URL it had
// already declared dead. Spec: docs/superpowers/specs/2026-08-11-edit-holds-its-butler-design.md,
// "The temporal law".
//
// MAKING THE WINDOW DRIVABLE, HONESTLY (per review round 1, Finding 2's instruction to assess
// this and say so plainly): `holdButler`'s injectable `timeoutMs` (Task 1/G-5) does NOT give a
// deterministic seam for THIS gate. It only bounds how long `holdButler` itself waits for a
// hello frame; it has no connection to when `cmdEdit` registers `onLost` or prints its banner,
// which is gated behind an entirely separate child process (newsprint) finishing its own
// esbuild bundle. Measured directly with temporary instrumentation (not shipped) before writing
// this: on this machine, warm cache, the reused hold lands ~190-200ms after `edit` is spawned,
// and the banner does not appear for another ~330-900ms after that. Both numbers are real but
// machine- and cache-dependent -- a sleep tuned to either one is exactly "a sleep pretending to
// be a seam."
//
// So this does not race the clock at all: it freezes the actual child process the banner is
// waiting on. `edit`'s reused-butler hold has already succeeded before it ever spawns newsprint
// (edit.ts), so newsprint's own OS pid becoming visible (`pgrep -P <editPid>`) is real,
// OBSERVABLE proof the hold-succeeded step has already happened -- no wall-clock threshold
// required to establish it. SIGSTOP-ing that pid the instant it is found freezes newsprint
// before it can do any of its own work (tsx transpile, esbuild bundle, bind, print -- which
// independently measures at ~150ms+), so a poll fast enough to observe a freshly-forked pid
// (single-digit ms) has a wide, close-to-unconditional margin to land first. With newsprint
// frozen, `Promise.all([butler.serving, surface.serving])` cannot resolve, so `onLost` cannot
// yet be registered and the banner cannot yet print: the window is held open for as long as
// this test wants, with no clock racing it. ONLY THEN is an idle-exit survival check safe to
// use as proof the hold landed (the owner's suggestion) -- with newsprint frozen there is no
// banner-deadline left for it to lose a race against.
//
// FAILURE MODE, stated plainly: if `pgrep` cannot find newsprint's pid before it exits on its
// own -- a machine so fast, or so contended, that node+tsx+esbuild completes inside the polling
// interval -- the test fails LOUD on "newsprint's pid was never found to freeze" rather than
// silently passing or asserting the wrong behaviour. Not observed in any run while writing this
// gate, and structurally implausible given the ~150ms+ floor above, but it is the honest
// boundary of what this technique guarantees. The two `doesNotMatch` assertions taken just
// before killing the butler are the test checking ITS OWN precondition, not just the code under
// test: if the race window ever did close early, those fire first and name exactly what broke,
// instead of the test silently validating the wrong thing.
// Timeout: named per-wait, summed in code, same treatment as G-1 above and for the same reason
// (Finding 6, round 2) -- this exact test's own outer bound was hand-summed once already and the
// hand-sum omitted the butler-bind wait, which is the third time in this task hand-summing a
// hang-catcher has been wrong. No literal timeouts appear in the body below; every wait uses one
// of these constants, so lengthening a wait moves the outer bound with it automatically.
const G6_BUTLER_BIND_MS = 20_000; // waitUntil(isListening) for the victim butler to bind
const G6_FIND_NEWSPRINT_MS = 20_000; // the pgrep poll loop for newsprint's pid
const G6_SURVIVAL_DELAY_MS = 2_500; // fixed delay before checking idle-exit survival
const G6_PORT_CLOSE_MS = 5_000; // waitUntil(!isListening) after killing the victim butler
const G6_SOCKET_SETTLE_MS = 200; // fixed delay for the close/error event to reach holdButler
const G6_EDIT_EXIT_MS = 30_000; // waitUntil edit actually exits
const G6_BODY_CEILING_MS =
  G6_BUTLER_BIND_MS + G6_FIND_NEWSPRINT_MS + G6_SURVIVAL_DELAY_MS +
  G6_PORT_CLOSE_MS + G6_SOCKET_SETTLE_MS + G6_EDIT_EXIT_MS;
test(
  "G-6: a reused butler that dies before the banner refuses, opens nothing, and says why",
  // Same 1.4x as G-1, for the same reason: real margin over the named sum for spawn/exec
  // overhead the individual waits don't account for, applied uniformly rather than picked.
  { timeout: Math.ceil(G6_BODY_CEILING_MS * 1.4) },
  async () => {
    const root = mkdtempSync(join(tmpdir(), "zettel-edit-templaw-"));
    const rec = join(root, "r.zettel");
    const log = join(root, "opened.log");
    const opener = join(root, "opener.mjs");
    writeFileSync(opener, OPENER_RECORDER(log));
    // Deliberately NO ZETTEL_NO_BROWSER, matching the precedent set above ("an occupied surface
    // port refuses...", "the URL zettel edit opens..."): ZETTEL_NO_BROWSER suppresses the opener
    // entirely, which would make "no browser was opened" vacuously true. ZETTEL_OPENER is the
    // real safety net here -- it can never reach an actual browser, so this may run without it.
    // The delete matters even though this object is built from `...process.env`, not just for
    // documentation: a CI wrapper or this file's own convention (every other spawn here sets
    // ZETTEL_NO_BROWSER) can export it into the ambient environment this test inherits, which
    // would suppress the opener for a reason unrelated to the code under test and make the
    // `existsSync(log) === false` assertion below trivially true no matter what `edit` does.
    const env = {
      ...process.env,
      ZETTEL_AGENT: "julian",
      XDG_CONFIG_HOME: join(root, "xdg"),
      ZETTEL_OPENER: `${process.execPath} ${opener}`,
    };
    delete (env as Record<string, unknown>)["ZETTEL_NO_BROWSER"];
    execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "init", rec], { env, stdio: "pipe" });

    // --idle-exit 2: long enough for the hold to land (G-1 already proves it reliably does,
    // well under 2s), short enough for the survival check below to observe within this test's
    // own budget.
    const { proc: butler, bound } = spawnButler(rec, ["--idle-exit", "2"], G6_BUTLER_BIND_MS);
    let edit: ReturnType<typeof spawn> | undefined;
    let newsprintPid: number | null = null;
    let buf = "";
    try {
      const bport = await bound;
      assert.equal(await isListening(bport), true, `butler announced ${bport} but nothing is listening there`);

      edit = spawn(
        "node",
        ["--import", TSX_LOADER, CLI_ENTRY, "edit", rec, "--port", "0", "--butler-port", "0"],
        { env, stdio: "pipe", detached: true },
      );
      edit.stdout?.on("data", (d: Buffer) => { buf += d.toString(); });
      edit.stderr?.on("data", (d: Buffer) => { buf += d.toString(); });

      // FREEZE THE RACE (see header comment). `pgrep -P` lists direct children only; on the
      // reuse path `edit` spawns exactly one (newsprint -- the butler is reused, not spawned).
      const editPid = edit.pid;
      assert.ok(editPid, "edit process has no pid");
      const findChild = (): number | null => {
        try {
          const out = execFileSync("pgrep", ["-P", String(editPid)], { stdio: ["ignore", "pipe", "ignore"] })
            .toString().trim();
          const pid = Number(out.split("\n")[0]);
          return Number.isInteger(pid) && pid > 0 ? pid : null;
        } catch {
          return null; // pgrep exits 1 when nothing matches yet -- not an error here.
        }
      };
      const findDeadline = Date.now() + G6_FIND_NEWSPRINT_MS;
      while (newsprintPid === null && Date.now() < findDeadline) {
        newsprintPid = findChild();
        if (newsprintPid === null) await delay(2);
      }
      assert.ok(newsprintPid !== null, `newsprint's pid was never found to freeze:\n${buf}`);
      process.kill(newsprintPid!, "SIGSTOP");

      // Now safe: newsprint is frozen, so `Promise.all` cannot resolve, `onLost` cannot yet be
      // registered, and the banner cannot yet print -- there is no deadline left to race. Prove
      // the hold landed (not guess it), the owner's suggested technique: the victim's
      // --idle-exit is 2s, and it surviving well past that is only possible because a client
      // (the hold) connected and disarmed the countdown.
      await delay(G6_SURVIVAL_DELAY_MS);
      assert.equal(butler.exitCode, null, "the butler must still be alive -- the hold must have landed");
      // Self-check, not an assumption: confirm the freeze actually held the banner back before
      // proceeding to inject the loss. See header comment's FAILURE MODE paragraph.
      assert.doesNotMatch(
        buf, /reusing running butler/,
        `the banner printed before the freeze could hold it back -- the race window closed early:\n${buf}`,
      );

      // Inject the loss now: hold landed (proven above), banner cannot have printed (proven
      // above). This is exactly Finding 1's precondition -- a loss remembered before `onLost`
      // is ever registered.
      butler.kill("SIGKILL");
      await waitUntil(async () => !(await isListening(bport)), G6_PORT_CLOSE_MS);
      await delay(G6_SOCKET_SETTLE_MS); // let the close/error event reach holdButler's socket handlers

      // Release the freeze. `edit` can now finish spawning newsprint, `Promise.all` resolves,
      // and `onLost` registers -- replaying the already-remembered loss SYNCHRONOUSLY, before
      // `opened` ever flips true.
      process.kill(newsprintPid!, "SIGCONT");

      const exited = await waitUntil(
        async () => edit!.exitCode !== null || edit!.signalCode !== null, G6_EDIT_EXIT_MS,
      );
      assert.equal(exited, true, `edit never exited after its held butler died before the banner:\n${buf}`);
      assert.notEqual(edit.exitCode, 0, `edit must exit non-zero when it refuses before opening anything:\n${buf}`);
      assert.doesNotMatch(buf, /surface :/, `no success banner may print once the loss is known:\n${buf}`);
      assert.match(
        buf, /is gone.*before anything was opened/,
        `stderr must name the loss and say nothing was opened:\n${buf}`,
      );
      assert.match(
        buf, new RegExp(rec.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
        `the refusal must name the record so a human knows what's safe:\n${buf}`,
      );
      assert.match(buf, /run 'zettel edit/, `the refusal must offer the remedy:\n${buf}`);
      assert.equal(
        existsSync(log), false,
        `no opener may run once the loss is known: ${existsSync(log) ? readFileSync(log, "utf8") : ""}`,
      );
    } finally {
      // SIGKILL, not SIGCONT: on a failure between the SIGSTOP above and the SIGCONT in the try
      // block (i.e. one of the two self-check assertions), the old finally resumed newsprint and
      // THEN SIGKILLed `edit` -- which bypasses edit's own SIGINT relay to its children, so a
      // resumed newsprint became a parentless orphan. SIGKILL is deliverable to a stopped process
      // and terminates it without requiring it be resumed first, so it subsumes the SIGCONT
      // outright: killing it while still stopped is strictly tighter than resuming it and then
      // racing to kill it before it does anything (bind a port, print a line). Safe to call even
      // when the try block already resumed and the production code's own cleanup already sent it
      // SIGINT -- a dead pid just throws ESRCH, caught below same as the pre-existing SIGCONT
      // case was.
      //
      // `reap(edit)` below would now reach this process too -- a process group is inherited
      // across fork and survives the leader's death, so the orphan the old note worried about is
      // covered by identity where it used to be hunted by port. This stays because it is
      // narrower: this test froze this exact pid by hand, and unfreezing is its business.
      if (newsprintPid !== null) {
        try { process.kill(newsprintPid, "SIGKILL"); } catch { /* already gone */ }
      }
      reap(edit);
      reap(butler);
      rmSync(root, { recursive: true, force: true });
    }
  },
);

// G-2 -- THE FIX MUST NOT BE A LEAK, AND THE BUTLER MUST DIE FOR THE RIGHT REASON.
//
// Row 38 exists because 38 butlers were alive and 35 served directories that no longer existed.
// A hold that outlived its holder would rebuild exactly that. The unref'd socket is what makes
// this true by construction -- SIGKILL cannot be caught, but the OS closes the fd regardless.
//
// The second assertion is the one that matters: without a LOWER bound this gate goes green if
// killing `edit` somehow crashes the butler instantly, which is a different defect wearing this
// gate's colour. Note the asymmetry -- the lower bound is the load-safe direction (a timer can
// fire late, never early), and the upper bound is a generous poll.
//
// Timeout: same convention as G-1/G-6 (hand-summing an outer bound has been wrong three times in
// this task already) -- every bounded wait below is a named constant, summed in code, and the
// outer bound is 1.4x that sum for spawn/exec overhead the individual waits don't account for.
const G2_BUTLER_BIND_MS = 20_000; // waitUntil(isListening) for the butler to bind
const G2_REUSE_STRING_MS = 40_000; // waitUntil(/reusing/) for edit to report reuse
const G2_EXIT_WAIT_MS = 30_000; // waitUntil the butler exits after edit is SIGKILLed
const G2_BODY_CEILING_MS = G2_BUTLER_BIND_MS + G2_REUSE_STRING_MS + G2_EXIT_WAIT_MS;
test(
  "G-2: killing zettel edit hands the butler back its countdown — a resumed window, not a propagated death",
  { timeout: Math.ceil(G2_BODY_CEILING_MS * 1.4) },
  async () => {
    const root = mkdtempSync(join(tmpdir(), "zettel-edit-hold-leak-"));
    const rec = join(root, "r.zettel");
    const env = { ...seat("julian"), XDG_CONFIG_HOME: join(root, "xdg") };
    const idleSecs = 3;
    execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "init", rec], { env, stdio: "pipe" });

    const { proc: butler, bound } = spawnButler(rec, ["--idle-exit", String(idleSecs)], G2_BUTLER_BIND_MS);
    let exitedAt: number | null = null;
    butler.on("exit", () => { exitedAt = Date.now(); });

    let edit: ReturnType<typeof spawn> | undefined;
    let buf = "";
    try {
      const bport = await bound;
      assert.equal(await isListening(bport), true, `butler announced ${bport} but nothing is listening there`);
      edit = spawn(
        "node",
        ["--import", TSX_LOADER, CLI_ENTRY, "edit", rec, "--port", "0", "--butler-port", "0", "--no-browser"],
        { env, stdio: "pipe", detached: true },
      );
      edit.stdout?.on("data", (d: Buffer) => { buf += d.toString(); });
      edit.stderr?.on("data", (d: Buffer) => { buf += d.toString(); });
      assert.equal(
        await waitUntil(async () => /reusing running butler/.test(buf), G2_REUSE_STRING_MS), true,
        `edit never reported reusing the running butler:\n${buf}`,
      );
      assert.equal(butler.exitCode, null, "precondition: the butler is alive and held");

      const t0 = Date.now();
      edit.kill("SIGKILL"); // uncatchable: no handler of ours runs, the OS closes the socket

      assert.equal(
        await waitUntil(async () => exitedAt !== null, G2_EXIT_WAIT_MS), true,
        "the butler must idle-exit once edit's hold drops — a hold that outlives its holder is row 38 again",
      );
      const elapsed = exitedAt! - t0;
      assert.ok(
        elapsed >= 1_500,
        `the butler died ${elapsed}ms after the kill — that is a death propagating, not a ${idleSecs}s countdown resuming`,
      );
      assert.equal(butler.exitCode, 0, "and it must exit cleanly, the way idle-exit does");
    } finally {
      reap(edit);
      reap(butler);
      rmSync(root, { recursive: true, force: true });
    }
  },
);

// G-3 -- THE HOLD IS ANONYMOUS.
//
// Holding a seat means accepting delivery: `zettel watch`'s dispatch routes on the presence
// roster, so a seat held by something that will never read makes the watcher stand down and
// spawn nobody. `edit`'s hold must never become a presence.
//
// THE POSITIVE CONTROL IS THE POINT. An empty roster is also what a broken roster endpoint
// returns, so "the roster is empty" alone asserts nothing about the hold -- it is the
// structurally-blind shape. A seated probe in the same fixture, read from the same endpoint,
// is what makes the emptiness mean something.
//
// Timeout: same convention as above.
const G3_BUTLER_BIND_MS = 20_000; // waitUntil(isListening) for the butler to bind
const G3_REUSE_STRING_MS = 40_000; // waitUntil(/reusing/) for edit to report reuse
const G3_CONTROL_APPEAR_MS = 15_000; // waitUntil the control probe's seat appears on the roster
const G3_BODY_CEILING_MS = G3_BUTLER_BIND_MS + G3_REUSE_STRING_MS + G3_CONTROL_APPEAR_MS;
test(
  "G-3: edit's hold takes no seat — and the roster can still see one",
  { timeout: Math.ceil(G3_BODY_CEILING_MS * 1.4) },
  async () => {
    const root = mkdtempSync(join(tmpdir(), "zettel-edit-hold-seat-"));
    const rec = join(root, "r.zettel");
    const env = { ...seat("julian"), XDG_CONFIG_HOME: join(root, "xdg") };
    execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "init", rec], { env, stdio: "pipe" });

    // No --idle-exit: this gate is about the roster, and a countdown would add a second reason
    // for it to go red. One gate, one subject.
    //
    // (This test used to pick 14326 to avoid colliding with G-6's 14325 -- a distinction that
    // mattered only because both were fixed. Ephemeral ports remove the class: two butlers in
    // this file can no longer be handed the same number to begin with.)
    const { proc: butler, bound } = spawnButler(rec, [], G3_BUTLER_BIND_MS);
    let bport: number;
    const roster = async (): Promise<{ agent: string }[]> =>
      (await (await fetch(`http://127.0.0.1:${bport}/${docName(rec)}/roster`)).json()) as { agent: string }[];

    let edit: ReturnType<typeof spawn> | undefined;
    let probe: ReturnType<typeof httpGet> | undefined;
    let buf = "";
    try {
      bport = await bound;
      assert.equal(await isListening(bport), true, `butler announced ${bport} but nothing is listening there`);
      edit = spawn(
        "node",
        ["--import", TSX_LOADER, CLI_ENTRY, "edit", rec, "--port", "0", "--butler-port", "0", "--no-browser"],
        { env, stdio: "pipe", detached: true },
      );
      edit.stdout?.on("data", (d: Buffer) => { buf += d.toString(); });
      edit.stderr?.on("data", (d: Buffer) => { buf += d.toString(); });
      assert.equal(
        await waitUntil(async () => /reusing running butler/.test(buf), G3_REUSE_STRING_MS), true,
        `edit never reported reusing the running butler:\n${buf}`,
      );

      assert.deepEqual(await roster(), [], "edit's hold must not appear in the presence roster");

      // The control. `sameDoc` requires the SAME path string edit passed, or the seat is ignored
      // and this control would silently prove nothing.
      probe = httpGet(
        `http://127.0.0.1:${bport}/${docName(rec)}/events?as=${encodeURIComponent("probe/g3")}&doc=${encodeURIComponent(rec)}`,
      );
      assert.equal(
        await waitUntil(async () => (await roster()).length > 0, G3_CONTROL_APPEAR_MS), true,
        "the control never appeared — this roster read cannot see a seat at all, so its emptiness above proved nothing",
      );
      const seats = await roster();
      assert.equal(seats.length, 1, `exactly one seat, the control's: ${JSON.stringify(seats)}`);
      assert.equal(seats[0]?.agent, "probe/g3");
    } finally {
      probe?.destroy();
      reap(edit);
      reap(butler);
      rmSync(root, { recursive: true, force: true });
    }
  },
);

// ---- G-7: A SIGINT DURING STARTUP MUST NOT ORPHAN THE CHILDREN (final review, Finding A) --
//
// `edit.ts` used to register its SIGINT/SIGTERM handler only after the banner printed. This
// task's own hold inserted an `await holdButler(...)` between `Promise.all([butler.serving,
// surface.serving])` and that registration -- on the merge-base there was NO await at all in
// that stretch, so a zero-turn gap became a real one. A SIGINT landing inside it hits Node's
// default disposition: `edit` dies without ever running its cleanup closure, and butler and
// newsprint -- plain `spawn()`ed children with no signal handler of their own -- survive,
// holding their ports. Newsprint has no idle-exit, so it survives indefinitely.
//
// This also turned out to be the root cause of `help-examples.test.ts`'s pre-existing SIGINT
// flake (Task 5's open risk): that example's `waitFor` polls every 100ms off edit's own output,
// so its SIGINT lands 0-100ms after the port lines -- straddling this same window. A ~10ms
// window against uniform 0-100ms jitter predicts ~10%, matching both that test's branch (2/7)
// and merge-base (0/6) rates. Do NOT touch `help-examples.test.ts` for this -- the fix belongs
// here, at the source, not at widening an unrelated test's window.
//
// Fires SIGINT on the EVENT of the second child's bound-port line appearing in edit's own
// stdout/stderr relay -- not on a poll. The window this closes measures ~5-15ms, and a poll
// (100ms granularity, same as the flake above) would straddle it non-deterministically instead
// of reliably landing inside it -- the opposite of what a gate for a race needs. Firing inside
// the SAME synchronous turn the port line arrived in is what makes this deterministic: no event
// loop turn passes between "the second port is now known" and "SIGINT is sent," so there is no
// window here for the assertion's own trigger to be spoofed by timing.
//
// Timeout: same convention as G-1/G-2/G-6 -- every bounded wait is a named constant, summed in
// code, outer bound is 1.4x that sum.
const G7_FIRE_TIMEOUT_MS = 45_000; // mirrors edit.ts's own BIND_TIMEOUT_MS: the mechanism-derived
// ceiling for a child to report its bound port, generous for a cold tsx/esbuild cache. Not
// doubled for two children -- both are spawned back-to-back with no serialization between them.
const G7_SETTLE_MS = 2_500; // the reviewer's own probe: ports were checked 2.5s after both port lines
const G7_BODY_CEILING_MS = G7_FIRE_TIMEOUT_MS + G7_SETTLE_MS;
test(
  "G-7: a SIGINT landing during startup kills both spawned children, not just the parent",
  { timeout: Math.ceil(G7_BODY_CEILING_MS * 1.4) },
  async () => {
    const root = mkdtempSync(join(tmpdir(), "zettel-edit-sigint-startup-"));
    const rec = join(root, "r.zettel");
    const env = { ...seat("julian"), XDG_CONFIG_HOME: join(root, "xdg") };
    execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "init", rec], { env, stdio: "pipe" });

    // Spawned path, deliberately: no existing butler for this record, so `edit` spawns BOTH
    // children itself, each with its own "on http://..." announcement relayed through edit's
    // own stdout/stderr -- the two lines this test fires on. (The reused path's residual window
    // -- the ~5-15ms reused-butler hold round trip -- is the one the finding traces the flake to,
    // but it has no child left to orphan at that exact point: the reused butler was never
    // spawned by this invocation, and newsprint has not been spawned yet either. Testing the
    // spawned path exercises the case where an orphan is actually possible.)
    const edit = spawn(
      "node",
      ["--import", TSX_LOADER, CLI_ENTRY, "edit", rec, "--port", "0", "--butler-port", "0", "--no-browser"],
      { env, stdio: "pipe", detached: true },
    );
    let buf = "";
    const ports: number[] = [];
    let armed = false;
    let resolveFired: () => void = () => {};
    const fired = new Promise<void>((res) => { resolveFired = res; });
    const onData = (d: Buffer): void => {
      buf += d.toString();
      if (armed) return;
      const distinct = [...new Set(
        [...buf.matchAll(/on http:\/\/127\.0\.0\.1:(\d+)/g)].map((m) => Number(m[1])),
      )];
      if (distinct.length >= 2) {
        armed = true;
        ports.push(...distinct);
        // THE EVENT, not a poll: sent inside the same synchronous turn the second bound-port
        // line arrived in -- matching the reviewer's own 0ms-delay repro, which reds 12/12.
        edit.kill("SIGINT");
        resolveFired();
      }
    };
    edit.stdout?.on("data", onData);
    edit.stderr?.on("data", onData);

    try {
      await Promise.race([
        fired,
        delay(G7_FIRE_TIMEOUT_MS).then(() => {
          throw new Error(`never observed two distinct bound-port lines to fire SIGINT on:\n${buf}`);
        }),
      ]);
      assert.equal(
        ports.length, 2,
        `expected exactly two distinct child ports, got ${JSON.stringify(ports)}:\n${buf}`,
      );

      // The reviewer's own probe checked 2.5s after both port lines -- long enough for a
      // genuine orphan (newsprint has no idle-exit) to still be reliably listening if this
      // regresses, short enough to keep the gate fast when it doesn't.
      await delay(G7_SETTLE_MS);

      for (const port of ports) {
        assert.equal(
          await isListening(port), false,
          `SIGINT during startup must free every spawned child's port -- ${port} was left ` +
          `listening (orphaned):\n${buf}`,
        );
      }
    } finally {
      reap(edit);
      rmSync(root, { recursive: true, force: true });
    }
  },
);

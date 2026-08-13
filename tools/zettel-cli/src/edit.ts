import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { butlerEntry, newsprintServerEntry, newsprintStaticDir, spawnArgsFor, BUNDLED } from "./paths.ts";
import { liveButlerLock } from "../../butler/src/lock.ts";
import { holdButler, decideAfterFailedHold, type Held } from "./butler-hold.ts";
import { candidatesFor } from "./shelf.ts";

// `zettel edit <dir>` — the dev-server verb. Spawns butler (record server) and newsprint
// (editor surface) as child processes, opens a browser pointed at the surface with the
// butler + seat baked into the query string, and propagates Ctrl+C to both children.
//
// Butler is the one child this reuses instead of spawning: `liveButlerLock` reads the same
// lock file butler's own single-instance guard writes (tools/butler/src/lock.ts). A running
// butler already serving this exact record is joined, not duplicated — spawning a second one
// would just hit that guard's refusal a moment later, but only after cold-starting a process,
// printing an error under the "zettel edit" banner, and leaving newsprint pointed at a butler
// that never came up.

const DEFAULT_BUTLER_PORT = 4321;
const DEFAULT_SURFACE_PORT = 5174;

// N, chosen in the butler idle-exit slice against a measured page-reload reconnect gap -- see
// docs/superpowers/specs/2026-08-11-butler-idle-exit-design.md Pin 4 for the reading and the
// ratio. It is deliberately enormous relative to any honest reconnect: the cost of being too
// large is one stale butler for a few minutes, and the cost of being too small is a butler
// dying under a reader who never left.
export const BUTLER_IDLE_EXIT_SECS = 120;

// A SPAWNED butler owns its own lifetime, because the process that spawned it can die by
// SIGKILL and no signal handler can catch that. A butler someone starts BY HAND gets no flag
// and runs until they stop it -- its owner is a human who knows it exists.
export const butlerSpawnArgs = (docDir: string, port: number): string[] =>
  [...spawnArgsFor(butlerEntry()), docDir, String(port), "--idle-exit", String(BUTLER_IDLE_EXIT_SECS)];

// How long to wait for a child to say it is serving before giving up on it. Generous: in SOURCE
// mode the first spawn cold-compiles the CLI's import graph through tsx AND esbuild-bundles the
// browser surface, which can run into many seconds on a cold cache.
const BIND_TIMEOUT_MS = 45_000;

// Both servers announce themselves with their BOUND port, from server.address() — see
// butler/src/index.ts and src/newsprint-server.ts. This is the parent's half of that contract:
// the number it opens a browser at comes from the child, never from what was requested.
const SERVING = /on (http:\/\/127\.0\.0\.1:(\d+))/;

interface Child {
  readonly proc: ChildProcess;
  /** Resolves with the child's own bound port; rejects if it dies or never says. */
  readonly serving: Promise<number>;
}

// A REUSED butler is not a `Child`: this invocation never spawned it, so there is no process
// handle to hold, kill, or wait on — only the port it already told the lock file it bound.
interface ReusedButler {
  readonly proc: null;
  readonly serving: Promise<number>;
}

// Spawn one child and watch it come up.
//
// stdio is PIPED rather than inherited, and the difference is the whole finding: the parent has
// to READ what the child says to learn which port it actually bound. Every byte is relayed
// through verbatim, so the terminal looks exactly as it did under "inherit" — this is a tap on
// the stream, not a filter.
const spawnChild = (
  label: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  cwd?: string,
): Child => {
  const proc = spawn("node", args, { env, stdio: ["ignore", "pipe", "pipe"], cwd });

  let settle: (port: number) => void = () => {};
  let fail: (err: Error) => void = () => {};
  const serving = new Promise<number>((res, rej) => { settle = res; fail = rej; });
  // The rejection is handled at the await site below, but the two children are awaited through
  // Promise.all — which delivers only the FIRST rejection. Without this no-op handler the
  // second one is an unhandled rejection that takes the process down mid-refusal.
  serving.catch(() => {});

  const timer = setTimeout(
    () => fail(new Error(`${label} did not report a bound port within ${BIND_TIMEOUT_MS / 1000}s`)),
    BIND_TIMEOUT_MS,
  );
  timer.unref();
  void serving.finally(() => clearTimeout(timer));

  let seen = "";
  const relay = (src: NodeJS.ReadableStream | null, dst: NodeJS.WritableStream): void => {
    src?.on("data", (d: Buffer) => {
      dst.write(d);
      seen += d.toString();
      const m = SERVING.exec(seen);
      if (m) settle(Number(m[2]));
    });
  };
  relay(proc.stdout, process.stdout);
  relay(proc.stderr, process.stderr);

  proc.on("error", (err) => {
    console.error(`zettel edit: ${label} failed to start: ${err.message}`);
    fail(new Error(`${label} failed to start: ${err.message}`));
  });
  proc.on("exit", (code, sig) => {
    if (code !== 0 && code !== null) console.error(`zettel edit: ${label} exited ${code} (${sig ?? ""})`);
    fail(new Error(`${label} exited ${code ?? sig} before it was serving`));
  });
  return { proc, serving };
};

// The program handed the URL. `ZETTEL_OPENER` overrides the platform default — an escape hatch
// for a machine whose browser is not reachable through `xdg-open`, and the seam the port gate in
// test/edit.test.ts drives so it can assert on WHAT WAS OPENED rather than on a printed line.
const openerFor = (): string[] => {
  const override = process.env["ZETTEL_OPENER"];
  if (override) return override.split(" ").filter(Boolean);
  return [process.platform === "darwin" ? "open" : process.platform === "win32" ? "start" : "xdg-open"];
};

export const cmdEdit = async (
  dir: string,
  seat: string,
  opts: { port?: number; butlerPort?: number; noBrowser?: boolean } = {},
): Promise<void> => {
  const docDir = resolve(dir);
  if (!existsSync(join(docDir, "base.json"))) {
    throw new Error(`zettel edit: no base.json in ${docDir}. Run 'zettel init ${docDir}' first.`);
  }
  const bport = opts.butlerPort ?? DEFAULT_BUTLER_PORT;
  const sport = opts.port ?? DEFAULT_SURFACE_PORT;

  const surfaceEnv = { ...process.env, PORT: String(sport), ZETTEL_ASSET_DIR: join(docDir, "assets") };

  // Reuse before spawn: a live lock means some process — a previous `zettel edit`, a bare
  // `node butler/src/index.ts` — is already relaying this exact directory. `resolve(dir)` is
  // the same normalization butler's own claim uses (see index.ts), so the two agree on
  // "the same record" without string-comparing raw, possibly-relative paths.
  const reused = liveButlerLock(docDir);

  const spawnButler = (): Child =>
    spawnChild("butler", butlerSpawnArgs(docDir, bport), { ...process.env, PORT: String(bport) });

  // REUSE IS NOT A DECISION FOLLOWED BY A CONNECTION -- IT IS THE CONNECTION.
  //
  // `liveButlerLock` only proves a pid is running. Since row 38 that pid may be part-way through
  // an idle countdown, and the seconds this invocation spends next (surface spawn, esbuild
  // bundle, browser launch) are seconds in which it can reach zero: `edit` printed a URL, the
  // page never connected, and the only recovery was Ctrl+C. Holding a client HERE means there is
  // no window between choosing this butler and giving it a reason to exist -- not a narrower one,
  // none. A narrowed race is a race you stop being able to reproduce, which is worse than one
  // you can.
  //
  // The note is written from the HOLD, not from the lock: it now means "we are connected to it",
  // not "a file said it was there".
  // ONE NAME, COMPUTED ONCE. Both hold sites and the banner build their URL from this, because
  // the alternative -- deriving it at each site -- is what went wrong the first time: the spawned
  // path was given the name and the REUSE path below was not, so `holdButler` appended `/events`
  // to a bare origin, got the router's 404, classified it `unusable`, and made `zettel edit`
  // refuse to reuse a butler that was serving perfectly well.
  const docName = candidatesFor(resolve(docDir))[0]!;
  let held: Held | null = null;
  let butlerNote = "";
  let butler: Child | ReusedButler;
  if (reused === null) {
    butler = spawnButler();
  } else {
    const hold = await holdButler(`http://127.0.0.1:${reused.port}/${docName}`);
    if (hold.ok) {
      held = hold.held;
      butler = { proc: null, serving: Promise.resolve(reused.port) };
      butlerNote = `reusing running butler, pid ${reused.pid}, started ${new Date(reused.startedAt).toISOString()}`;
      // Moved here from before the hold attempt: on the fall-through-to-spawn arm below, this
      // notice would have told a human "ignoring --butler-port 9999" and then the banner would
      // go on to report `butler : http://127.0.0.1:9999` -- the very port it just said it was
      // ignoring. It belongs only to the branch where reuse actually happened.
      if (opts.butlerPort !== undefined && opts.butlerPort !== 0 && opts.butlerPort !== reused.port) {
        console.log(
          `  butler  : ignoring --butler-port ${opts.butlerPort} — a butler is already serving ` +
          `${docDir} on port ${reused.port}; reusing it rather than starting a second one`,
        );
      }
    } else {
      const outcome = decideAfterFailedHold(docDir, reused, liveButlerLock(docDir), hold.reason);
      if (outcome.kind === "refuse") throw new Error(outcome.message);
      console.error(outcome.note);
      butler = spawnButler();
    }
  }
  // In SOURCE mode newsprint's serve.mjs resolves its static files as join("web", p) relative
  // to its own cwd, so cwd is set to the newsprint package (it is normally launched by
  // `pnpm dev` from there). In BUNDLE mode the server resolves its static dir from
  // import.meta.url and needs no cwd at all -- passing one would be a lie about what it reads.
  const surface = spawnChild(
    "newsprint",
    spawnArgsFor(newsprintServerEntry()),
    surfaceEnv,
    BUNDLED ? undefined : dirname(newsprintStaticDir()),
  );

  // Propagate SIGINT/SIGTERM to every child THIS invocation spawned -- registered HERE, the
  // instant both `butler` and `surface` exist, not after the banner. Everything below this line
  // up to the banner is `await`s (the reused-butler hold above may still be settling on a very
  // fast SIGINT; the spawned-path hold and `Promise.all` on both children's bind lines are
  // definitely still ahead) -- turns the event loop can deliver a signal inside. Every earlier
  // version of this function installed no handler until after the banner printed, which left a
  // gap (originally the whole esbuild bundle; narrowed by this task's own hold to ~5-15ms around
  // the reused-butler round trip, but never to zero) in which a SIGINT hits Node's default
  // disposition -- immediate termination, no handler runs -- leaving butler and newsprint, plain
  // `spawn()`ed children with no signal of their own, alive and holding their ports. Newsprint
  // has no idle-exit, so it survives indefinitely. Gated by G-7.
  //
  // `held?.release()`, not `heldButler.release()`: at this point in a REUSED run the hold at the
  // top of the function has already succeeded and `held` is non-null; on the SPAWNED path it is
  // still null here and only becomes non-null once the second `holdButler` call below resolves.
  // The optional form is correct at both stages -- it never tries to release a hold that does
  // not exist yet, and once one does exist this same closure (over the `let` above, not a
  // snapshot) sees it.
  //
  // A SIGINT landing during startup now takes the `catch` path below (or the temporal-law
  // `catch` further down): `Promise.all` rejects once its children die, which is the EXISTING
  // "Nothing was opened" refusal with a non-zero exit -- strictly better than dying silently
  // with two orphans, and it costs nothing because before the banner the ledger is empty.
  //
  // A reused butler is deliberately excluded from the kill: it outlives this `zettel edit`, the
  // same way a second terminal's `tail -f` does not get to kill the server it's reading from.
  const kill = (): void => {
    held?.release();
    butler.proc?.kill("SIGINT");
    surface.proc.kill("SIGINT");
  };
  process.on("SIGINT", kill);
  process.on("SIGTERM", kill);

  // NOTHING IS OPENED UNTIL BOTH CHILDREN SAY WHERE THEY ARE.
  //
  // This function used to compose the URL from the REQUESTED port and spawn the opener in the
  // next statement, having confirmed nothing. Measured in a lived walk: port 5174 was held by a
  // stale process and `zettel edit` opened the owner's browser onto that other server's page —
  // a tool pointing a human at software it did not start, and reporting success. It is also why
  // `--port 0` echoed `http://127.0.0.1:0`, an address nothing can reach.
  //
  // The ports below therefore come from the children's own `server.address()` lines, read off
  // their stdout — or, when reused, from the lock file butler already wrote once it bound.
  // If either never arrives — a port already taken, a crash, a hang — this throws, every
  // process THIS INVOCATION spawned is stopped, and no browser is opened at an address we
  // cannot vouch for. A reused butler is never touched by that cleanup: this invocation did
  // not start it and has no claim to stop it.
  let boundButler: number;
  let boundSurface: number;
  try {
    [boundButler, boundSurface] = await Promise.all([butler.serving, surface.serving]);
  } catch (err) {
    held?.release();
    butler.proc?.kill("SIGINT");
    surface.proc.kill("SIGINT");
    throw new Error(
      `zettel edit: ${err instanceof Error ? err.message : String(err)}. ` +
      `Nothing was opened. Requested ports: surface ${sport}, butler ${bport} — ` +
      `if one is in use, pass --port/--butler-port (or 0 for any free port).`,
    );
  }

  // THE DOCUMENT'S NAME IS IN THE BASE URL, which is what keeps every caller unchanged: the page
  // and the CLI both treat `butler` as an opaque base and append `/doc`, `/events`, `/roster` to
  // it, so moving every route under `/<name>` costs one join here rather than one at each of the
  // dozen append sites. Derived through `shelf.ts`, the same module the server names itself
  // through -- the two agreeing is a property of sharing one rule, not of matching strings.
  const butlerUrl = `http://127.0.0.1:${boundButler}/${docName}`;
  // The spawned path holds too. ONE RULE: the butler `zettel edit` is using stays alive for the
  // life of the invocation -- no second case for a reader to work out. This is the earliest it
  // can happen; the child has just told us the port it bound.
  if (held === null) {
    const hold = await holdButler(butlerUrl);
    if (!hold.ok) {
      butler.proc?.kill("SIGINT");
      surface.proc.kill("SIGINT");
      throw new Error(
        `zettel edit: the butler this invocation started for ${docDir} on ${butlerUrl} did not ` +
        `accept a client (${hold.reason}). Nothing was opened — try 'zettel edit ${docDir}' again.`,
      );
    }
    held = hold.held;
  }
  // Narrowed once, here, so the shutdown closures below read a constant rather than re-deriving
  // "is there a hold?" at every use — from this line on there is always exactly one.
  const heldButler: Held = held;

  // THE TEMPORAL LAW (docs/superpowers/specs/2026-08-11-edit-holds-its-butler-design.md, "The
  // temporal law"): before anything is opened, absence refuses; after, it says so loudly and
  // takes the smaller act. `opened` is the one flag the flip is keyed on -- the same fact the
  // "Nothing was opened" cleanup above already uses.
  //
  // `onLost` REPLAYS a loss that landed before registration (Task 1), and nothing async happens
  // between registering it below and printing the banner -- so a loss that arrives in that gap
  // can only ever reach this callback SYNCHRONOUSLY, during the `onLost(...)` call itself, while
  // `opened` is still false. That is exactly the bug this section closes: a butler killed while
  // newsprint was still esbuild-bundling used to have its loss remembered, then replayed the
  // instant `onLost` was registered -- stderr said "the butler is gone ... Ctrl+C and rerun",
  // and the code went on to print the success banner and open a browser onto a surface wired to
  // a butler it had just declared dead. Throwing here, before `opened` flips true, is what
  // keeps the banner from being the terminal's next line after its own obituary.
  let opened = false;
  let url = "";
  try {
    heldButler.onLost((reason) => {
      if (opened) {
        // AFTER the banner: something may already be open in front of a human. Tearing it down
        // over a provocation that costs nothing to announce instead is the wrong trade -- say
        // it loudly and keep running, unchanged from before.
        console.error(
          `zettel edit: the butler on ${butlerUrl} is gone (${reason}). The surface is still up ` +
          `but cannot reach the record. Nothing was lost — the record is on disk at ${docDir}. ` +
          `Ctrl+C and run 'zettel edit ${docDir}' again.`,
        );
        return;
      }
      // BEFORE the banner: the ledger is empty, so refusing costs nothing. Thrown rather than
      // logged -- this call is still inside the synchronous `onLost(...)` registration below, so
      // throwing here propagates out of that statement into the try/catch that wraps it.
      throw new Error(
        `zettel edit: the butler on ${butlerUrl} is gone (${reason}) before anything was opened. ` +
        `Nothing was opened. The record is safe on disk at ${docDir} — run 'zettel edit ${docDir}' again.`,
      );
    });
    url =
      `http://127.0.0.1:${boundSurface}/?butler=${encodeURIComponent(butlerUrl)}` +
      `&agent=${encodeURIComponent(seat)}&doc=${encodeURIComponent(docDir)}`;
    console.log(`zettel edit ${docDir}`);
    console.log(`  seat    : ${seat}`);
    // NAME HOW IT WAS FOUND, not just where it is. `(spawned)` versus `(reused)` is the difference
  // between five minutes and an afternoon the first time someone is talking to a server they did
  // not expect to be talking to. `(discovered)` and `(--server)` join this list when the
  // discovery file lands.
  console.log(`  server  : ${new URL(butlerUrl).origin} (${butlerNote === "" ? "spawned" : butlerNote})`);
  console.log(`  document: ${butlerUrl}`);
    console.log(`  surface : ${url}`);
    opened = true;
  } catch (err) {
    heldButler.release();
    // Both, not just the surface: on the SPAWNED path a butler this invocation started can be
    // the one that died before the banner too, and `butler.proc` is only null on the reused
    // path -- where there is nothing here to kill and no claim to kill it anyway.
    butler.proc?.kill("SIGINT");
    surface.proc.kill("SIGINT");
    throw err instanceof Error ? err : new Error(String(err));
  }

  // Open the browser -- macOS 'open', Windows 'start', else 'xdg-open' (Linux and friends).
  // Best-effort: detached + unref so a slow/failed opener never holds the CLI's event loop
  // open, and a failure here (no GUI, e.g. CI or a headless smoke test) is not fatal.
  //
  // Suppressed by `--no-browser` or `ZETTEL_NO_BROWSER` (any non-empty value): every automated
  // spawn of `zettel edit` -- test or smoke -- MUST set one of these. Without it, a test run
  // pops a real browser tab on whatever machine runs the suite; this was caught only after it
  // had already opened tabs in Julian's live Chrome from an unattended test/smoke run. A real
  // browser opening is Task 24's acceptance step alone, driven by Julian, never a side effect
  // of CI or an agent's own verification pass.
  const noBrowser = opts.noBrowser === true || !!process.env["ZETTEL_NO_BROWSER"];
  if (noBrowser) {
    console.log("  browser : suppressed (--no-browser / ZETTEL_NO_BROWSER)");
  } else {
    const [opener, ...openerArgs] = openerFor();
    // spawn() reports a missing binary via an ASYNC 'error' event on the returned
    // ChildProcess, not a synchronous throw -- a try/catch around the spawn() call alone
    // catches nothing here. An EventEmitter's 'error' event with no listener throws inside
    // Node, which crashes THIS process (taking butler+newsprint down with it) a tick after
    // the spawn call returns. Concretely: `start` is a cmd.exe builtin, not a PATH
    // executable, so `spawn("start", [url])` without `shell:true` ENOENTs on Windows; a
    // minimal Linux box without `xdg-open` installed hits the same path. The listener below
    // is what actually delivers "best-effort, URLs already printed" -- the opener's failure
    // is swallowed instead of taking the CLI down with it.
    const openerChild = spawn(opener!, [...openerArgs, url], { stdio: "ignore", detached: true });
    openerChild.on("error", () => {
      // No opener available (headless environment, or a missing platform opener) -- the
      // URLs are already printed above.
    });
    openerChild.unref();
  }

  // Await every spawned child exiting before returning -- this is what keeps `zettel edit`
  // running in the foreground until Ctrl+C (or a child dies on its own). A reused butler has
  // no exit to wait for here: its lifetime belongs to whoever started it.
  const exits = [new Promise<void>((r) => surface.proc.on("exit", () => r()))];
  if (butler.proc !== null) exits.push(new Promise<void>((r) => butler.proc!.on("exit", () => r())));
  await Promise.all(exits);
  // Every spawned child is gone; stop being a reason for a butler we did not spawn to stay up.
  heldButler.release();
};

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { decideWake, type Wake } from "./decide.ts";
import { listTxnFiles, startFeed, type Feed } from "./seen.ts";
import { createQueue } from "./queue.ts";
import { CLI, buildPointer, fetchRoster, routeWake, type RosterRead } from "./dispatch.ts";
import { confine, ConfinementUnavailable } from "./confine.ts";

export interface WatchOpts {
  readonly butler?: string | null;
  readonly dryRun?: boolean;
  /**
   * Actually start `claude -p` on the roster-absent branch. **Still defaults to false**, and that
   * default is a security decision, not a convenience: a mention is remote code execution (anyone
   * who can write a txn into the directory, including a `git pull`, can trigger it).
   *
   * Row 21 landed the confinement — the session now runs inside a seatbelt profile this repo owns
   * (`confine.ts`), proven by an automated bite-proof rather than assumed. The default did NOT
   * flip with it, deliberately: what is proven is that the MECHANISM confines (an unguessable
   * secret outside the granted subpaths is unreadable, $HOME is unreadable, the repo is read-only,
   * the CLI's whole job still works, and `claude` still starts). What is NOT yet proven is a live
   * `claude -p` session inside the box failing to reach that secret. Until someone runs that arm,
   * the honest state is "confined by construction, not yet observed under load", and the standing
   * rule — never ship an unverified RCE path — points at opt-in.
   */
  readonly allowSpawn?: boolean;
  readonly debounceMs?: number;
  readonly sweepMs?: number;
  readonly log?: (line: string) => void;
  /** Injected so no test ever launches a process. */
  readonly spawn?: (prompt: string, recordDir: string) => Promise<void>;
  /** Injected so no test ever needs a butler. */
  readonly rosterOf?: (butler: string | null) => Promise<RosterRead>;
}

export interface Watcher {
  stop(): void;
}

// The doorbell: notice → decide → debounce → route → spawn. Each step lives in its own module;
// this only wires them, which is deliberate — the wiring is the part no headless test can fully
// cover, so there should be as little of it as possible (the row-9 lesson: a pin can guard an
// extracted function while the call site quietly reintroduces the bug).
export const runWatch = (dir: string, self: string, opts?: WatchOpts): Watcher => {
  const txnsDir = join(dir, "txns");
  // An unusable record dir is the ONE fatal condition (spec, Part A). Without this the verb
  // cheerfully watches a path that does not exist — `listTxnFiles` swallows the readdir error and
  // returns [] — and sits there forever looking healthy. A doorbell wired to no door is exactly
  // the failure this whole slice exists to abolish, so it must be loud and immediate.
  if (!existsSync(join(dir, "base.json"))) throw new Error(`no base.json in ${dir} — not a record directory`);
  if (!existsSync(txnsDir)) throw new Error(`no txns/ in ${dir} — not a record directory`);
  const log = opts?.log ?? ((l: string) => console.log(`zettel watch: ${l}`));
  const butler = opts?.butler ?? null;
  const rosterOf = opts?.rosterOf ?? fetchRoster;
  const spawn = opts?.spawn ?? defaultSpawn;

  const dispatch = async (wakes: readonly Wake[]): Promise<void> => {
    const roster = await rosterOf(butler);
    const route = routeWake(self, roster, wakes);
    log(route.line);
    // The holder owns the pickup. Starting a second session on an occupied seat is exactly the
    // state this rule makes unreachable, so there is nothing else to do on this branch.
    if (route.kind === "await") return;
    const pointer = buildPointer(dir, self, wakes);
    // Spawning is OPT-IN. Default and `--dry-run` both stop here, having done every part of the
    // job that is verified: notice, decide, route, and hand the operator a pointer they can run
    // themselves. Only `--spawn` crosses into starting a session.
    if (opts?.dryRun || opts?.allowSpawn !== true) {
      log(`${opts?.dryRun ? "dry-run" : "spawn not enabled (pass --spawn)"} — would spawn with:\n${pointer}`);
      return;
    }
    // A host without `sandbox-exec` cannot confine, so it does not spawn. Logged and swallowed
    // rather than thrown: this runs inside a watcher callback, and a doorbell that dies on the
    // first unconfined-host wake is worse than one that keeps listening and says why each time.
    try {
      await spawn(pointer, dir);
    } catch (err) {
      if (!(err instanceof ConfinementUnavailable)) throw err;
      log(`refusing to spawn — ${err.message}`);
    }
  };

  const queue = createQueue(dispatch, { debounceMs: opts?.debounceMs ?? 250 });

  // SEEDED from what is already on disk: the doorbell answers what arrives, never the archive.
  const seen = new Set(listTxnFiles(txnsDir));
  log(`watching ${txnsDir} as ${self} (${seen.size} txns already present, none will be answered)`);

  const feed: Feed = startFeed(
    txnsDir,
    seen,
    (file) => {
      // Guarded per file. `watch` is the CLI's first long-running verb, and index.ts's single
      // synchronous try/catch cannot catch anything thrown from a watcher callback — a doorbell
      // that dies silently is worse than no doorbell. A read failure here is ordinary traffic
      // too: fs.watch fires on files that are still being written.
      try {
        const json = readFileSync(join(txnsDir, file), "utf8");
        const wake = decideWake(file, json, self);
        if (wake) queue.add(wake);
      } catch (err) {
        log(`skipped ${file}: ${(err as Error).message}`);
      }
    },
    { sweepMs: opts?.sweepMs ?? 2000 },
  );

  return { stop: () => feed.stop() };
};

// The spawn: `claude -p` with a NARROW allowlist — the `zettel` CLI and nothing else. A mention
// becomes "may write a reply", never "may run anything".
//
// This matters more than it looks: anyone who can write a txn into the directory — including a
// `git pull` — can cause this to run (spec, Security note). Widening the allowlist is a
// deliberate act with a blast radius, not a convenience.
//
// The exact flag spelling is the one thing here that cannot be unit-tested, because it is another
// CLI's argument grammar. Plan Task 7 step 6 confirms it against the installed `claude` AND
// proves the narrowing actually bites, before the first real spawn — a misparsed allowlist fails
// OPEN, which watching a successful spawn would never reveal.
// Row 21. The session is launched INSIDE a seatbelt profile this repo controls, and the wrapping
// is not optional: `confine()` throws rather than returning an unwrapped command, so there is no
// argument order and no error path that produces a bare `claude -p`. That matters more than the
// profile's contents — every previous version of this feature failed by *appearing* to confine.
//
// `--allowedTools` is kept, and is now honestly labelled: it is defence in depth with a MEASURED
// hole (spec § Row 21 findings — it never bit in three probes), not the confinement. The profile
// is the confinement.
const defaultSpawn = async (prompt: string, recordDir: string): Promise<void> => {
  const { spawn: spawnProcess } = await import("node:child_process");
  const box = confine(recordDir);
  await new Promise<void>((resolve) => {
    const child = spawnProcess(
      box.argv[0]!,
      [...box.argv.slice(1), "claude", "-p", prompt, "--allowedTools", `Bash(${CLI}:*)`],
      // `cwd` is the RECORD, not the repo: the harness's own working-directory rule then points at
      // the one place the session is supposed to be working, and the profile denies the rest.
      { stdio: "inherit", cwd: recordDir, env: { ...process.env, ...box.env } },
    );
    child.on("error", (err) => {
      console.error("zettel watch: spawn failed:", err);
      resolve();
    });
    child.on("exit", () => resolve());
  });
};

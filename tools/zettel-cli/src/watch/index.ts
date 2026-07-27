import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { decideWake, type Wake } from "./decide.ts";
import { listTxnFiles, startFeed, type Feed } from "./seen.ts";
import { createQueue } from "./queue.ts";
import { CLI, buildPointer, fetchRoster, routeWake, type RosterRead } from "./dispatch.ts";

export interface WatchOpts {
  readonly butler?: string | null;
  readonly dryRun?: boolean;
  /**
   * Actually start `claude -p` on the roster-absent branch. **Defaults to false**, and that
   * default is a security decision, not a convenience: a mention is remote code execution
   * (anyone who can write a txn into the directory, including a `git pull`, can trigger it), and
   * the confinement this design assumed does not hold — see `defaultSpawn`. Until it does, the
   * dangerous path must be one nobody can take by accident.
   */
  readonly allowSpawn?: boolean;
  readonly debounceMs?: number;
  readonly sweepMs?: number;
  readonly log?: (line: string) => void;
  /** Injected so no test ever launches a process. */
  readonly spawn?: (prompt: string) => Promise<void>;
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
    await spawn(pointer);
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
const defaultSpawn = async (prompt: string): Promise<void> => {
  const { spawn: spawnProcess } = await import("node:child_process");
  await new Promise<void>((resolve) => {
    // Narrow by PREFIX to this CLI's exact invocation. `Bash(node:*)` would be no allowlist at
    // all — `node -e "…"` runs anything — so the pattern pins the script path too.
    const child = spawnProcess("claude", ["-p", prompt, "--allowedTools", `Bash(${CLI}:*)`], {
      stdio: "inherit",
    });
    child.on("error", (err) => {
      console.error("zettel watch: spawn failed:", err);
      resolve();
    });
    child.on("exit", () => resolve());
  });
};

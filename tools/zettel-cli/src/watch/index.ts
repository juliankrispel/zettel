import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { decideWake, type Wake } from "./decide.ts";
import { listTxnFiles, startFeed, type Feed } from "./seen.ts";
import { createQueue } from "./queue.ts";
import { fetchRoster, routeWake, type RosterRead } from "./dispatch.ts";

// DESCOPED 2026-07-28, Julian's merge ruling for `claude/gate-practice`, superseding "spawn behind
// an opt-in flag": the spawn path is gone — `defaultSpawn`, the tool allowlist, the seatbelt
// profile that confined it, and all of their gates. `watch` notices, decides, debounces and routes;
// the roster-absent branch says so and stops. Nothing this verb does now starts a process.
//
// The reasoning, recorded because a later reader will otherwise try to add it back: a spawn turns a
// mention into remote code execution — anyone who can write a txn into the directory, including a
// `git pull`, could trigger it — and every mechanism tried for containing that was either measured
// not to bite (`--allowedTools`) or bought the containment at a price that kept growing (the
// seatbelt profile ended up needing the keychain to let a session authenticate at all). Deleting
// the surface is the only version of this with nothing left to verify. Scope ruling:
// `docs/agent-presence.md` § 8.
export interface WatchOpts {
  readonly butler?: string | null;
  readonly dryRun?: boolean;
  readonly debounceMs?: number;
  readonly sweepMs?: number;
  readonly log?: (line: string) => void;
  /** Injected so no test ever needs a butler. */
  readonly rosterOf?: (butler: string | null) => Promise<RosterRead>;
  /** Injected so tests can assert presence without opening a real SSE stream. */
  readonly presenceOf?: (butler: string | null, self: string, log: (line: string) => void) => Watcher;
}

export interface Watcher {
  stop(): void;
}

const connectPresence = (butler: string | null, self: string, log: (line: string) => void): Watcher => {
  if (butler === null) return { stop: () => {} };
  const ac = new AbortController();
  void (async () => {
    try {
      const res = await fetch(`${butler.replace(/\/$/, "")}/events?as=${encodeURIComponent(self)}`, {
        signal: ac.signal,
      });
      if (!res.ok || !res.body) return;
      const reader = res.body.getReader();
      for (;;) {
        const { done } = await reader.read();
        if (done) return;
      }
    } catch (err) {
      if (!ac.signal.aborted) log(`presence unavailable at ${butler}: ${(err as Error).message}`);
    }
  })();
  return { stop: () => ac.abort() };
};

// The doorbell: notice → decide → debounce → route. Each step lives in its own module; this only
// wires them, which is deliberate — the wiring is the part no headless test can fully cover, so
// there should be as little of it as possible (the row-9 lesson: a pin can guard an extracted
// function while the call site quietly reintroduces the bug).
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
  const presence = (opts?.presenceOf ?? connectPresence)(butler, self, log);

  // Both branches now end the same way: a line, and nothing else. The verb's whole output is what
  // it noticed and who it believes should answer — the acting is a human's.
  const dispatch = async (wakes: readonly Wake[]): Promise<void> => {
    const roster = await rosterOf(butler);
    log(routeWake(self, roster, wakes).line);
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

  return {
    stop: () => {
      feed.stop();
      presence.stop();
    },
  };
};
